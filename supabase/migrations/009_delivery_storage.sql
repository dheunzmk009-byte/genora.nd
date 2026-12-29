-- ============================================================================
-- GENORA DIGITAL — Migration 009: PENGIRIMAN FILE PRODUK VIA STORAGE
-- ----------------------------------------------------------------------------
-- Sebelumnya tahap 9 (Serah Terima) hanya menghasilkan dokumen teks di dalam
-- task AI014. Migration ini membuat serah terima BENAR-BENAR OTOMATIS:
--
--   Tahap 9 selesai -> autopilot menyusun "Paket Serah Terima" dari seluruh
--   hasil pipeline -> file diunggah ke bucket Storage privat
--   `product-deliveries` -> baris order_deliveries dibuat -> notifikasi ke
--   Owner. Owner cukup membuka halaman pesanan lalu Unduh atau Salin Tautan
--   (bermasa berlaku 7 hari) untuk dikirim ke pelanggan (WA/email).
--
-- Komponen:
--   1. Bucket Storage privat: product-deliveries (maks 50 MB per file)
--   2. Kebijakan Storage: staff dapat mengunduh; Owner/Admin/Ops mengunggah
--   3. Tabel order_deliveries + nomor dokumen DLV- otomatis + RLS + indeks
--   4. Pemulihan (backfill): pesanan lama berstatus completed tanpa paket
--      diambil otomatis oleh autopilot (self-healing, tanpa aksi manual)
--
-- Idempoten: aman dijalankan ulang.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. BUCKET STORAGE PRIVAT
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-deliveries', 'product-deliveries', false, 52428800, null)
on conflict (id) do update
  set public = false, file_size_limit = 52428800;

-- ----------------------------------------------------------------------------
-- 2. KEBIJAKAN STORAGE (tabel storage.objects, khusus bucket ini)
--    Unduh/tautan : semua staff (Owner/Admin/Ops/Dept Manager)
--    Unggah       : Owner/Admin/Ops Manager (manual dari UI)
--    Hapus        : Owner/Admin
--    (Autopilot/Edge Function memakai service_role -> melewati RLS)
-- ----------------------------------------------------------------------------
drop policy if exists pd_select_staff on storage.objects;
create policy pd_select_staff on storage.objects
  for select to authenticated
  using (bucket_id = 'product-deliveries' and public.fn_is_manager());

drop policy if exists pd_insert_ops on storage.objects;
create policy pd_insert_ops on storage.objects
  for insert to authenticated
  with check (bucket_id = 'product-deliveries'
              and (public.fn_is_exec() or public.fn_my_role() = 'ops_manager'));

drop policy if exists pd_update_ops on storage.objects;
create policy pd_update_ops on storage.objects
  for update to authenticated
  using (bucket_id = 'product-deliveries' and public.fn_is_exec())
  with check (bucket_id = 'product-deliveries' and public.fn_is_exec());

drop policy if exists pd_delete_exec on storage.objects;
create policy pd_delete_exec on storage.objects
  for delete to authenticated
  using (bucket_id = 'product-deliveries' and public.fn_is_exec());

-- ----------------------------------------------------------------------------
-- 3. TABEL ORDER DELIVERIES (paket serah terima per pesanan)
--    Satu pesanan dapat memiliki beberapa paket (contoh: setelah revisi CEO,
--    autopilot menerbitkan paket revisi sebagai entri baru).
-- ----------------------------------------------------------------------------
create table if not exists public.order_deliveries (
  id              uuid primary key default gen_random_uuid(),
  delivery_number text not null unique,
  order_id        uuid not null references public.sales_orders(id) on delete cascade,
  bucket          text not null default 'product-deliveries',
  files           jsonb not null default '[]'::jsonb,
  -- files: [{ "path": "orders/<id>/<dlv>/Paket-....md", "name": "Paket-....md",
  --           "size": 12345, "kind": "paket" | "lampiran" }]
  note            text,
  source          text not null default 'autopilot' check (source in ('autopilot','manual')),
  status          text not null default 'ready' check (status in ('ready','archived')),
  delivered_at    timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists idx_deliveries_order
  on public.order_deliveries(order_id, delivered_at desc);

do $$ begin
  alter table public.order_deliveries
    add constraint chk_deliveries_files check (jsonb_typeof(files) = 'array');
exception when duplicate_object then null; end $$;

-- Nomor dokumen otomatis: DLV-YYMMDD-XXXXXX
create or replace function public.fn_set_delivery_number() returns trigger
language plpgsql as $$
begin
  if new.delivery_number is null or new.delivery_number = '' then
    new.delivery_number := 'DLV-' || to_char(now(), 'YYMMDD') || '-' ||
                           upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_deliveries_number on public.order_deliveries;
create trigger trg_deliveries_number before insert on public.order_deliveries
  for each row execute function public.fn_set_delivery_number();

do $$ begin
  create trigger trg_deliveries_updated before update on public.order_deliveries
    for each row execute function public.fn_set_updated_at();
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 4. RLS: semua staff melihat paket; tulis Owner/Admin/Ops
--    (Edge Function autopilot memakai service_role, tidak terpengaruh RLS)
-- ----------------------------------------------------------------------------
alter table public.order_deliveries enable row level security;

drop policy if exists deliveries_select on public.order_deliveries;
create policy deliveries_select on public.order_deliveries
  for select to authenticated using (true);

drop policy if exists deliveries_write_ops on public.order_deliveries;
create policy deliveries_write_ops on public.order_deliveries
  for all to authenticated
  using (public.fn_is_exec() or public.fn_my_role() = 'ops_manager')
  with check (public.fn_is_exec() or public.fn_my_role() = 'ops_manager');

grant select, insert, update, delete on public.order_deliveries to authenticated;

-- ----------------------------------------------------------------------------
-- 5. Dokumentasi
-- ----------------------------------------------------------------------------
comment on table public.order_deliveries is
  'Paket serah terima produk: file fisik di bucket Storage product-deliveries, dibuat otomatis oleh autopilot saat tahap 9 selesai (dan kembali dibuat setelah revisi CEO selesai). Tautan unduhan dibuat frontend sebagai signed URL bermasa berlaku.';

comment on column public.order_deliveries.files is
  'Array JSON: [{ path, name, size, kind }]. path = lokasi objek di bucket product-deliveries.';
