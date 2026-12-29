-- ============================================================================
-- GENORA DIGITAL — Migration 014: SITUS PUBLIK (Pesan Otomatis + Lacak Pesanan)
-- ----------------------------------------------------------------------------
-- Sprint 1 pengembangan "benar-benar otomatis, nyata, dan bisa diakses publik":
-- orang luar (tanpa akun) kini bisa MEMESAN langsung dari halaman publik.html
-- dan MELACAK kemajuan pesanannya sendiri — dari pemesanan sampai file
-- serah terima bisa diunduh.
--
-- Alur lengkap (end-to-end):
--   Pengunjung publik isi form di publik.html
--     -> rpc_public_order_create()  : validasi + anti-spam (maks 3 pesanan per
--        email per 24 jam) + pesanan masuk sebagai sales_orders (source=
--        'website') + klien otomatis terdaftar di tabel clients
--     -> trigger pesanan baru membuat 9 tahap pipeline + notifikasi Owner
--        (perilaku existing migration 006, pesan diperkaya untuk sumber web)
--     -> autopilot mengerjakan tahap 1-5 -> persetujuan CEO (tahap 6)
--     -> publikasi + pemasaran + serah terima (tahap 7-9)
--     -> paket file dibuat di bucket product-deliveries
--     -> pelanggan membuka publik.html -> Lacak Pesanan -> rpc_track_order()
--        menampilkan timeline 9 tahap + daftar file
--     -> unduh file lewat Edge Function 'public-download' (signed URL 7 hari;
--        hanya bisa untuk email + nomor pesanan yang cocok)
--
-- Komponen:
--   1. Kolom customer_phone pada sales_orders (untuk kontak WA pelanggan)
--   2. Indeks email + nomor pesanan (performa pencarian publik)
--   3. RPC rpc_public_order_create()  : pemesanan publik (anon) + anti-spam
--   4. RPC rpc_track_order()          : lacak pesanan (anon) + timeline + file
--   5. fn_pipeline_order_created() diperbarui: pesan khusus pesanan website
--   6. Kunci pintu belakang: anon TIDAK punya akses langsung ke tabel pesanan
--      (semua akses publik hanya lewat dua RPC di atas)
--
-- Idempoten: aman dijalankan ulang.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. KOLOM TAMBAHAN: nomor WhatsApp pelanggan (opsional, dipakai saat revisi/
--    koordinasi manual). Pesanan dari dashboard tetap boleh tanpa nomor.
-- ----------------------------------------------------------------------------
alter table public.sales_orders
  add column if not exists customer_phone text;

do $$ begin
  alter table public.sales_orders
    add constraint chk_orders_phone check (char_length(customer_phone) <= 24);
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 2. INDEKS PENCARIAN PUBLIK (case-insensitive)
-- ----------------------------------------------------------------------------
create index if not exists idx_orders_email_lower
  on public.sales_orders(lower(customer_email));
create index if not exists idx_orders_number_lower
  on public.sales_orders(lower(order_number));

-- ----------------------------------------------------------------------------
-- 3. RPC: PESANAN PUBLIK MASUK (dipanggil anon dari publik.html)
--    Validasi ketat + anti-spam, lalu insert sales_orders (source='website').
--    Trigger existing (006) otomatis membuat 9 tahap + notifikasi Owner.
--    Klien otomatis tercatat di tabel clients (migration 010).
-- ----------------------------------------------------------------------------
create or replace function public.rpc_public_order_create(
  p_nama    text,
  p_email   text,
  p_wa      text default null,
  p_jenis   text default 'other',
  p_judul   text default null,
  p_brief   text default null,
  p_jumlah  integer default 1,
  p_harga   numeric default 0
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_email   text;
  v_nama    text;
  v_judul   text;
  v_brief   text;
  v_type    public.product_type;
  v_jumlah  integer;
  v_harga   numeric(15,2);
  v_recent  integer;
  v_number  text;
begin
  -- ---- Normalisasi & validasi input (pesan ramah untuk pengunjung publik) --
  v_nama  := btrim(coalesce(p_nama, ''));
  v_email := lower(btrim(coalesce(p_email, '')));
  v_judul := btrim(coalesce(p_judul, ''));
  v_brief := btrim(coalesce(p_brief, ''));

  if v_nama is null or char_length(v_nama) < 2 or char_length(v_nama) > 120 then
    raise exception 'Nama wajib diisi (2-120 karakter).';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' then
    raise exception 'Format email tidak valid. Periksa kembali alamat email Anda.';
  end if;
  if v_judul is null or char_length(v_judul) < 3 or char_length(v_judul) > 200 then
    raise exception 'Judul produk wajib diisi (3-200 karakter).';
  end if;
  if v_brief is null or char_length(v_brief) < 10 or char_length(v_brief) > 4000 then
    raise exception 'Deskripsi kebutuhan (brief) wajib diisi minimal 10 karakter (maks 4000).';
  end if;

  v_type := case p_jenis
    when 'ebook'         then 'ebook'::public.product_type
    when 'article_pack'  then 'article_pack'::public.product_type
    when 'design_pack'   then 'design_pack'::public.product_type
    when 'online_course' then 'online_course'::public.product_type
    when 'template_pack' then 'template_pack'::public.product_type
    else 'other'::public.product_type
  end;

  v_jumlah := coalesce(p_jumlah, 1);
  if v_jumlah < 1 or v_jumlah > 1000 then
    raise exception 'Jumlah harus antara 1 dan 1000.';
  end if;

  v_harga := least(greatest(coalesce(p_harga, 0), 0), 999999999::numeric);

  -- ---- Anti-spam: maksimal 3 pesanan per email per 24 jam ------------------
  select count(*) into v_recent
  from public.sales_orders
  where customer_email = v_email
    and created_at > now() - interval '24 hours';
  if v_recent >= 3 then
    raise exception 'Anda telah membuat 3 pesanan dalam 24 jam terakhir. Silakan coba lagi besok atau hubungi kami bila butuh bantuan.';
  end if;

  -- ---- Masukkan pesanan (trigger 006 otomatis membuat 9 tahap + notif) ----
  insert into public.sales_orders
    (customer_name, customer_email, customer_phone, product_title, product_type,
     brief, quantity, agreed_price, currency, source)
  values
    (v_nama, v_email, nullif(btrim(coalesce(p_wa, '')), ''), v_judul, v_type,
     v_brief, v_jumlah, v_harga, 'IDR', 'website')
  returning order_number into v_number;

  -- ---- Klien otomatis terdaftar (migration 010) ---------------------------
  insert into public.clients (name, email, phone, source, notes)
  values (v_nama, v_email, nullif(btrim(coalesce(p_wa, '')), ''), 'website',
          'Pelanggan situs publik GENORA — pesanan ' || v_number)
  on conflict (lower(email)) where email is not null
  do update set phone   = coalesce(excluded.phone, public.clients.phone),
                notes   = public.clients.notes;

  return jsonb_build_object(
    'ok',           true,
    'order_number', v_number,
    'message',      'Pesanan berhasil dibuat. Simpan nomor pesanan ini untuk melacak kemajuan produksi Anda.'
  );
end;
$$;

revoke all on function public.rpc_public_order_create(text, text, text, text, text, text, integer, numeric) from public;
grant execute on function public.rpc_public_order_create(text, text, text, text, text, text, integer, numeric)
  to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 4. RPC: LACAK PESANAN (dipanggil anon dari publik.html)
--    Akses hanya dengan PASANGAN nomor pesanan + email pemesan (dua kunci).
--    Mengembalikan timeline 9 tahap + daftar paket serah terima yang siap
--    diunduh (file diunduh via Edge Function 'public-download').
-- ----------------------------------------------------------------------------
create or replace function public.rpc_track_order(
  p_order_number text,
  p_email        text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  o        record;
  v_stages jsonb;
  v_dels   jsonb;
begin
  select * into o
  from public.sales_orders
  where lower(order_number)  = lower(btrim(coalesce(p_order_number, '')))
    and customer_email       = lower(btrim(coalesce(p_email, '')))
  limit 1;

  if o.id is null then
    return jsonb_build_object(
      'found',  false,
      'message','Pesanan tidak ditemukan. Pastikan nomor pesanan dan email sama dengan yang Anda gunakan saat memesan.'
    );
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'stage',        s.stage,
           'sequence',     s.sequence,
           'label',        public.fn_stage_label(s.stage),
           'status',       s.status,
           'started_at',   s.started_at,
           'completed_at', s.completed_at
         ) order by s.sequence), '[]'::jsonb)
    into v_stages
  from public.order_stages s
  where s.order_id = o.id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'delivery_number', d.delivery_number,
           'note',            d.note,
           'delivered_at',    d.delivered_at,
           'files',           d.files
         ) order by d.delivered_at desc), '[]'::jsonb)
    into v_dels
  from public.order_deliveries d
  where d.order_id = o.id
    and d.status   = 'ready';

  return jsonb_build_object(
    'found',         true,
    'order_number',  o.order_number,
    'product_title', o.product_title,
    'product_type',  o.product_type,
    'quantity',      o.quantity,
    'agreed_price',  o.agreed_price,
    'currency',      o.currency,
    'status',        o.status,
    'status_label',  case o.status::text
      when 'received'          then 'Pesanan Masuk'
      when 'in_production'     then 'Dalam Produksi'
      when 'in_qa'             then 'Pemeriksaan Mutu'
      when 'awaiting_approval' then 'Menunggu Persetujuan'
      when 'in_launch'         then 'Publikasi'
      when 'in_marketing'      then 'Pemasaran'
      when 'fulfillment'       then 'Serah Terima'
      when 'completed'         then 'Selesai'
      when 'cancelled'         then 'Dibatalkan'
      else o.status::text
    end,
    'created_at',    o.created_at,
    'updated_at',    o.updated_at,
    'stages',        v_stages,
    'deliveries',    v_dels
  );
end;
$$;

revoke all on function public.rpc_track_order(text, text) from public;
grant execute on function public.rpc_track_order(text, text) to anon, authenticated;

-- ----------------------------------------------------------------------------
-- 5. TRIGGER PESANAN BARU DIPERKAYA: pesan khusus pesanan dari situs publik
--    (perilaku 9 tahap + log + notifikasi tetap sama, teks disesuaikan)
-- ----------------------------------------------------------------------------
create or replace function public.fn_pipeline_order_created() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.order_stages (order_id, stage, sequence) values
    (new.id, 'research',    1),
    (new.id, 'blueprint',   2),
    (new.id, 'production',  3),
    (new.id, 'design',      4),
    (new.id, 'qa',          5),
    (new.id, 'approval',    6),
    (new.id, 'publishing',  7),
    (new.id, 'marketing',   8),
    (new.id, 'fulfillment', 9);

  insert into public.activity_logs
    (actor_type, actor_id, actor_name, action, entity_type, entity_id, description, metadata)
  values ('system', auth.uid(), 'Business Pipeline', 'ORDER_RECEIVED', 'sales_orders', new.id,
          case
            when new.source = 'website' then
              'Pesanan ' || new.order_number || ' masuk dari SITUS PUBLIK (' ||
              coalesce(new.customer_email, '-') || '): ' || new.product_title ||
              ' — 9 tahap produksi dibuat otomatis, klien terdaftar, tim AI siap bekerja.'
            else
              'Pesanan ' || new.order_number || ' masuk: ' || new.product_title ||
              ' (9 tahap produksi dibuat otomatis, tim AI siap bekerja).'
          end,
          jsonb_build_object('order_number', new.order_number,
                             'product_type', new.product_type, 'source', new.source));

  insert into public.notifications (target_role, title, message, notification_type, link)
  values ('owner',
          case when new.source = 'website'
               then 'Pesanan Website Baru Masuk'
               else 'Pesanan Baru Masuk'
          end,
          case when new.source = 'website' then
            new.order_number || ' — ' || new.customer_name || ' (' || coalesce(new.customer_email, '-') || '): ' ||
            new.product_title || '. Pesanan publik ini otomatis masuk pipeline: riset -> blueprint -> produksi -> QA -> persetujuan Anda -> publikasi -> pemasaran -> serah terima.'
          else
            new.order_number || ' — ' || new.product_title ||
            '. Pipeline produksi dimulai otomatis: riset pasar -> blueprint -> produksi -> QA -> persetujuan Anda -> publikasi -> pemasaran.'
          end,
          'info', '#/orders');
  return new;
end;
$$;

-- ----------------------------------------------------------------------------
-- 6. KUNCI PINTU BELAKANG: publik (anon) tidak boleh membaca/menulis tabel
--    pesanan secara langsung — satu-satunya pintu publik adalah dua RPC di
--    atas. (Grant blanket anon di migration 002 dicabut khusus untuk tabel
--    pipeline; staff authenticated tidak terpengaruh.)
-- ----------------------------------------------------------------------------
revoke select on public.sales_orders      from anon;
revoke select on public.order_stages      from anon;
revoke select on public.order_deliveries  from anon;
revoke insert on public.sales_orders      from anon;

-- ----------------------------------------------------------------------------
-- 7. Dokumentasi
-- ----------------------------------------------------------------------------
comment on function public.rpc_public_order_create(text, text, text, text, text, text, integer, numeric) is
  'Pintu masuk pesanan publik (publik.html): validasi + anti-spam 3 pesanan/email/24 jam, insert sales_orders source=website, klien terdaftar otomatis. Return {ok, order_number, message}.';

comment on function public.rpc_track_order(text, text) is
  'Lacak pesanan publik: hanya dengan pasangan nomor pesanan + email pemesan. Return timeline 9 tahap + paket serah terima siap unduh.';
