-- ============================================================================
-- GENORA DIGITAL — Migration 010: DOMAIN KOMERSIAL (KLIEN, INVOICE, PENDAPATAN)
-- ----------------------------------------------------------------------------
-- Melengkapi pipeline operasional (006-009) dengan sisi bisnis:
--
--   PESANAN SELESAI (tahap 9 selesai / status 'completed')
--        -> Klien otomatis tercatat & tertaut (email/nama dicocokkan)
--        -> Invoice otomatis dibuat (INV-, jatuh tempo 14 hari, status sent)
--        -> Owner mencatat pembayaran (Catat Pembayaran) -> status partial/paid
--        -> Pendapatan, piutang, dan grafik tersedia di Revenue Dashboard
--
-- Komponen:
--   1. Tabel clients (+ kode CL- otomatis) & tautan sales_orders.client_id
--   2. Tabel invoices (+ nomor INV- otomatis) — DIBUAT OTOMATIS saat pesanan
--      selesai oleh trigger fn_commercial_order_completed
--   3. Tabel payments (+ nomor PAY- otomatis) — pembayaran dicatat Owner/Admin
--   4. Trigger sinkronisasi status invoice dari total pembayaran
--   5. RLS: semua staff melihat; tulis Owner/Admin/Ops; pembayaran Owner/Admin
--   6. rpc_revenue_stats()  : KPI, seri 12 bulan, top klien, pembayaran terbaru
--   7. rpc_finance_backfill(): pemulihan data lama (klien + invoice pesanan
--      yang sudah selesai sebelum migrasi ini) — aman dijalankan berulang
--
-- Idempoten: aman dijalankan ulang.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ENUM BARU
-- ----------------------------------------------------------------------------
do $$ begin
  create type public.invoice_status as enum
    ('draft', 'sent', 'partial', 'paid', 'overdue', 'cancelled');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.client_status as enum ('active', 'inactive');
exception when duplicate_object then null; end $$;

-- ----------------------------------------------------------------------------
-- 2. TABEL KLIEN
-- ----------------------------------------------------------------------------
create table if not exists public.clients (
  id          uuid primary key default gen_random_uuid(),
  client_code text not null unique,
  name        text not null check (char_length(name) between 2 and 120),
  company     text,
  email       text,
  phone       text,
  source      public.order_source not null default 'direct',
  status      public.client_status not null default 'active',
  notes       text,
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create unique index if not exists idx_clients_email
  on public.clients(lower(email)) where email is not null;
create index if not exists idx_clients_name on public.clients(name);

do $$ begin
  create trigger trg_clients_updated before update on public.clients
    for each row execute function public.fn_set_updated_at();
exception when duplicate_object then null; end $$;

-- Kode klien otomatis: CL-YYMMDD-XXXXXX
create or replace function public.fn_set_client_code() returns trigger
language plpgsql as $$
begin
  if new.client_code is null or new.client_code = '' then
    new.client_code := 'CL-' || to_char(now(), 'YYMMDD') || '-' ||
                       upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_clients_code on public.clients;
create trigger trg_clients_code before insert on public.clients
  for each row execute function public.fn_set_client_code();

-- ----------------------------------------------------------------------------
-- 3. TABEL INVOICE
-- ----------------------------------------------------------------------------
create table if not exists public.invoices (
  id             uuid primary key default gen_random_uuid(),
  invoice_number text not null unique,
  order_id       uuid references public.sales_orders(id) on delete set null,
  client_id      uuid references public.clients(id) on delete set null,
  client_name    text not null check (char_length(client_name) between 2 and 120),
  client_email   text,
  description    text,
  amount         numeric(15,2) not null default 0 check (amount >= 0),
  currency       text not null default 'IDR',
  status         public.invoice_status not null default 'draft',
  issued_at      timestamptz not null default now(),
  due_at         timestamptz,
  paid_at        timestamptz,
  notes          text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists idx_invoices_order  on public.invoices(order_id);
create index if not exists idx_invoices_client on public.invoices(client_id);
create index if not exists idx_invoices_status on public.invoices(status, due_at);

do $$ begin
  create trigger trg_invoices_updated before update on public.invoices
    for each row execute function public.fn_set_updated_at();
exception when duplicate_object then null; end $$;

-- Nomor invoice otomatis: INV-YYMMDD-XXXXXX
create or replace function public.fn_set_invoice_number() returns trigger
language plpgsql as $$
begin
  if new.invoice_number is null or new.invoice_number = '' then
    new.invoice_number := 'INV-' || to_char(now(), 'YYMMDD') || '-' ||
                          upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_invoices_number on public.invoices;
create trigger trg_invoices_number before insert on public.invoices
  for each row execute function public.fn_set_invoice_number();

-- ----------------------------------------------------------------------------
-- 4. TABEL PEMBAYARAN (sumber tunggal pendapatan)
-- ----------------------------------------------------------------------------
create table if not exists public.payments (
  id             uuid primary key default gen_random_uuid(),
  payment_number text not null unique,
  invoice_id     uuid not null references public.invoices(id) on delete cascade,
  amount         numeric(15,2) not null check (amount > 0),
  currency       text not null default 'IDR',
  method         text not null default 'transfer'
                 check (method in ('transfer','ewallet','qris','cash','credit_card','other')),
  paid_at        timestamptz not null default now(),
  note           text,
  recorded_by    uuid references auth.users(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists idx_payments_invoice on public.payments(invoice_id, paid_at desc);
create index if not exists idx_payments_paid    on public.payments(paid_at desc);

do $$ begin
  create trigger trg_payments_updated before update on public.payments
    for each row execute function public.fn_set_updated_at();
exception when duplicate_object then null; end $$;

-- Nomor pembayaran otomatis: PAY-YYMMDD-XXXXXX
create or replace function public.fn_set_payment_number() returns trigger
language plpgsql as $$
begin
  if new.payment_number is null or new.payment_number = '' then
    new.payment_number := 'PAY-' || to_char(now(), 'YYMMDD') || '-' ||
                          upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  end if;
  return new;
end;
$$;

drop trigger if exists trg_payments_number on public.payments;
create trigger trg_payments_number before insert on public.payments
  for each row execute function public.fn_set_payment_number();

-- ----------------------------------------------------------------------------
-- 5. TAUTAN sales_orders.client_id (klien tertaut)
-- ----------------------------------------------------------------------------
do $$ begin
  alter table public.sales_orders
    add column client_id uuid references public.clients(id) on delete set null;
exception when duplicate_column then null; end $$;

create index if not exists idx_orders_client on public.sales_orders(client_id);

-- ----------------------------------------------------------------------------
-- 6. MESIN OTOMATIS KOMERSIAL
-- ----------------------------------------------------------------------------

-- 6a. Klien otomatis: saat pesanan dibuat, cocokkan email/nama -> tautkan klien
--     yang sudah ada, atau daftarkan klien baru. SECURITY DEFINER agar tidak
--     terganggu RLS ketika pesanan dibuat dari jalur mana pun.
create or replace function public.fn_commercial_order_client() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_client public.clients;
  v_email  text := lower(btrim(new.customer_email));
begin
  if new.client_id is not null then return new; end if;

  select * into v_client from public.clients
    where (v_email is not null and lower(email) = v_email)
       or lower(name) = lower(btrim(new.customer_name))
    order by (lower(email) = v_email) desc nulls last, created_at
    limit 1;

  if v_client.id is null then
    insert into public.clients (name, email, source, created_by)
    values (btrim(new.customer_name), nullif(v_email, ''), new.source, new.created_by)
    returning * into v_client;
  end if;

  new.client_id := v_client.id;
  return new;
end;
$$;

drop trigger if exists trg_commercial_order_client on public.sales_orders;
create trigger trg_commercial_order_client before insert on public.sales_orders
  for each row execute function public.fn_commercial_order_client();

-- 6b. Invoice otomatis: pesanan selesai -> invoice "sent" jatuh tempo +14 hari.
create or replace function public.fn_commercial_order_completed() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_client public.clients;
  v_amount numeric(15,2);
begin
  if new.status <> 'completed' or old.status = 'completed' then return new; end if;
  if exists (select 1 from public.invoices where order_id = new.id) then return new; end if;

  select * into v_client from public.clients
    where id = new.client_id limit 1;

  v_amount := new.agreed_price * greatest(coalesce(new.quantity, 1), 1);

  insert into public.invoices
    (order_id, client_id, client_name, client_email, description, amount, currency, status, due_at)
  values
    (new.id, v_client.id,
     coalesce(v_client.name, new.customer_name),
     nullif(v_client.email, ''),
     new.product_title, v_amount, new.currency, 'sent', now() + interval '14 days');

  insert into public.activity_logs (actor_type, actor_id, actor_name, action, entity_type, entity_id, description)
  values ('system', 'Commercial Domain', 'Finance Automation', 'INVOICE_CREATED', 'invoices', new.id,
          'Invoice otomatis untuk pesanan ' || new.order_number ||
          ' (' || new.product_title || ') — menunggu pembayaran.');

  insert into public.notifications (user_id, target_role, title, message, notification_type, link)
  values (null, 'owner',
          'Invoice Baru Menunggu Pembayaran',
          'Pesanan ' || new.order_number || ' selesai. Invoice untuk ' ||
          coalesce(v_client.name, new.customer_name) ||
          ' otomatis dibuat — catat pembayaran di halaman Invoice.', 'info', '#/invoices');

  return new;
end;
$$;

drop trigger if exists trg_commercial_order_completed on public.sales_orders;
create trigger trg_commercial_order_completed after update on public.sales_orders
  for each row execute function public.fn_commercial_order_completed();

-- 6c. Sinkronisasi status invoice dari pembayaran (insert/update/delete).
create or replace function public.fn_commercial_payment_sync() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_invoice public.invoices;
  v_paid    numeric(15,2);
begin
  v_invoice := coalesce(
    (select i from public.invoices i where i.id = coalesce(new.invoice_id, old.invoice_id)),
    null);
  if v_invoice.id is null then return coalesce(new, old); end if;
  if v_invoice.status = 'cancelled' then return coalesce(new, old); end if;

  select coalesce(sum(amount), 0) into v_paid
    from public.payments where invoice_id = v_invoice.id;

  update public.invoices i set
    status  = case
                when v_paid <= 0 then 'sent'::public.invoice_status
                when v_paid >= i.amount and i.amount > 0 then 'paid'::public.invoice_status
                else 'partial'::public.invoice_status
              end,
    paid_at = case when v_paid >= i.amount and i.amount > 0
                   then (select max(paid_at) from public.payments where invoice_id = i.id)
                   else null end
  where i.id = v_invoice.id;

  -- Notifikasi pelunasan (sekali per transisi ke paid)
  if v_paid >= v_invoice.amount and v_invoice.amount > 0
     and exists (select 1 from public.invoices
                 where id = v_invoice.id and status = 'paid' and paid_at is not null) then
    insert into public.activity_logs (actor_type, actor_id, actor_name, action, entity_type, entity_id, description)
    values ('system', 'Commercial Domain', 'Finance Automation', 'INVOICE_PAID', 'invoices', v_invoice.id,
            'Invoice ' || v_invoice.invoice_number || ' (' || v_invoice.client_name ||
            ') LUNAS — pendapatan tercatat.');
  end if;

  return coalesce(new, old);
end;
$$;

drop trigger if exists trg_commercial_payment_insert on public.payments;
create trigger trg_commercial_payment_insert after insert on public.payments
  for each row execute function public.fn_commercial_payment_sync();

drop trigger if exists trg_commercial_payment_update on public.payments;
create trigger trg_commercial_payment_update after update on public.payments
  for each row execute function public.fn_commercial_payment_sync();

drop trigger if exists trg_commercial_payment_delete on public.payments;
create trigger trg_commercial_payment_delete after delete on public.payments
  for each row execute function public.fn_commercial_payment_sync();

-- 6d. Penandaan jatuh tempo (dipanggil autopilot setiap detak; idempoten)
create or replace function public.fn_commercial_refresh_overdue() returns integer
language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.invoices
    set status = 'overdue'
    where status in ('sent', 'partial') and due_at is not null and due_at < now();
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. RLS
-- ----------------------------------------------------------------------------
alter table public.clients  enable row level security;
alter table public.invoices enable row level security;
alter table public.payments enable row level security;

-- Lihat: semua staff terautentikasi
drop policy if exists clients_select on public.clients;
create policy clients_select on public.clients
  for select to authenticated using (true);
drop policy if exists invoices_select on public.invoices;
create policy invoices_select on public.invoices
  for select to authenticated using (true);
drop policy if exists payments_select on public.payments;
create policy payments_select on public.payments
  for select to authenticated using (true);

-- Tulis klien & invoice: Owner/Admin/Ops Manager
drop policy if exists clients_write_ops on public.clients;
create policy clients_write_ops on public.clients
  for all to authenticated
  using (public.fn_is_exec() or public.fn_my_role() = 'ops_manager')
  with check (public.fn_is_exec() or public.fn_my_role() = 'ops_manager');

drop policy if exists invoices_write_ops on public.invoices;
create policy invoices_write_ops on public.invoices
  for all to authenticated
  using (public.fn_is_exec() or public.fn_my_role() = 'ops_manager')
  with check (public.fn_is_exec() or public.fn_my_role() = 'ops_manager');

-- Pembayaran (uang masuk): hanya Owner/Admin
drop policy if exists payments_write_exec on public.payments;
create policy payments_write_exec on public.payments
  for all to authenticated
  using (public.fn_is_exec())
  with check (public.fn_is_exec());

-- Hapus data komersial: Owner/Admin saja
drop policy if exists clients_delete_exec on public.clients;
create policy clients_delete_exec on public.clients
  for delete to authenticated using (public.fn_is_exec());
drop policy if exists invoices_delete_exec on public.invoices;
create policy invoices_delete_exec on public.invoices
  for delete to authenticated using (public.fn_is_exec());

grant select, insert, update, delete on public.clients  to authenticated;
grant select, insert, update, delete on public.invoices to authenticated;
grant select, insert, update, delete on public.payments to authenticated;

-- ----------------------------------------------------------------------------
-- 8. RPC STATISTIK PENDAPATAN (Revenue Dashboard + kartu Dashboard)
-- ----------------------------------------------------------------------------
create or replace function public.rpc_revenue_stats() returns jsonb
language sql stable security definer set search_path = public as $$
with paid as (
  select p.*, i.client_id, i.invoice_number, i.client_name, i.currency, i.order_id
  from public.payments p join public.invoices i on i.id = p.invoice_id
),
inv as (
  select i.*,
         coalesce((select sum(p.amount) from public.payments p where p.invoice_id = i.id), 0) as paid_total
  from public.invoices i
)
select jsonb_build_object(
  'revenue_total',   (select coalesce(sum(amount),0) from paid),
  'revenue_month',   (select coalesce(sum(amount),0) from paid where date_trunc('month', paid_at) = date_trunc('month', now())),
  'revenue_prev',    (select coalesce(sum(amount),0) from paid where date_trunc('month', paid_at) = date_trunc('month', now() - interval '1 month')),
  'payments_count',  (select count(*) from paid),
  'clients_total',   (select count(*) from public.clients),
  'clients_active',  (select count(*) from public.clients where status = 'active'),
  'outstanding',     (select coalesce(sum(amount - paid_total),0) from inv
                       where status in ('sent','partial','overdue')),
  'overdue_count',   (select count(*) from inv where status = 'overdue'),
  'overdue_amount',  (select coalesce(sum(amount - paid_total),0) from inv where status = 'overdue'),
  'invoices_total',  (select count(*) from inv),
  'invoices_by_status', (select coalesce(jsonb_object_agg(s, c), '{}'::jsonb)
                          from (select status::text s, count(*) c from inv group by status) x),
  'monthly',         (select coalesce(jsonb_agg(jsonb_build_object(
                        'month', to_char(m, 'YYYY-MM'),
                        'label', to_char(m, 'Mon YY'),
                        'revenue', coalesce(pd.rev, 0),
                        'invoices', coalesce(pd.inv, 0))
                        order by m), '[]'::jsonb)
                       from generate_series(date_trunc('month', now()) - interval '11 months',
                                            date_trunc('month', now()), interval '1 month') m
                       left join (
                         select date_trunc('month', paid_at) pm, sum(amount) rev, count(*) inv
                         from paid group by 1
                       ) pd on pd.pm = m),
  'by_product_type', (select coalesce(jsonb_object_agg(t, v), '{}'::jsonb)
                       from (select o.product_type::text t, sum(p.amount) v
                             from paid p join public.sales_orders o on o.id = p.order_id
                             group by 1) x),
  'top_clients',     (select coalesce(jsonb_agg(jsonb_build_object(
                        'id', c.id, 'name', c.name, 'code', c.client_code,
                        'paid', cl.paid, 'orders', cl.ords) order by cl.paid desc), '[]'::jsonb)
                       from public.clients c
                       left join (
                         select i.client_id cid, sum(p.amount) paid, count(distinct i.order_id) ords
                         from paid p join public.invoices i on i.id = p.invoice_id
                         group by 1
                       ) cl on cl.cid = c.id
                       where cl.paid is not null),
  'recent_payments', (select coalesce(jsonb_agg(jsonb_build_object(
                        'id', p.id, 'payment_number', p.payment_number, 'amount', p.amount,
                        'currency', p.currency, 'method', p.method, 'paid_at', p.paid_at,
                        'invoice_number', i.invoice_number, 'client_name', i.client_name)
                        order by p.paid_at desc), '[]'::jsonb)
                       from (select * from public.payments order by paid_at desc limit 8) p
                       join public.invoices i on i.id = p.invoice_id)
);
$$;

grant execute on function public.rpc_revenue_stats() to authenticated;

-- ----------------------------------------------------------------------------
-- 9. RPC PEMULIHAN DATA LAMA (klien + invoice pesanan selesai tanpa invoice)
--    Dipanggil Owner dari halaman Invoice bila ditemukan pesanan lama.
-- ----------------------------------------------------------------------------
create or replace function public.rpc_finance_backfill() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_clients integer := 0;
  v_linked  integer := 0;
  v_invoices integer := 0;
  r record;
  v_client public.clients;
  v_rc integer;
begin
  -- 1) Daftarkan klien unik dari pesanan lama
  for r in
    select lower(btrim(customer_email)) email, btrim(customer_name) nm, min(source) src,
           min(created_by) cb
    from public.sales_orders
    group by 1, 2
  loop
    select * into v_client from public.clients
      where (r.email is not null and lower(email) = r.email)
         or lower(name) = lower(r.nm)
      limit 1;
    if v_client.id is null then
      insert into public.clients (name, email, source, created_by)
      values (r.nm, nullif(r.email, ''), coalesce(r.src, 'direct'), r.cb)
      returning * into v_client;
      v_clients := v_clients + 1;
    end if;
    update public.sales_orders set client_id = v_client.id
      where client_id is null
        and ((r.email is not null and lower(btrim(customer_email)) = r.email)
             or lower(btrim(customer_name)) = lower(r.nm));
    get diagnostics v_rc = row_count;
    v_linked := v_linked + v_rc;
  end loop;

  -- 2) Buat invoice untuk pesanan selesai yang belum punya
  for r in
    select o.* from public.sales_orders o
    where o.status = 'completed'
      and not exists (select 1 from public.invoices i where i.order_id = o.id)
  loop
    insert into public.invoices
      (order_id, client_id, client_name, client_email, description, amount, currency, status, due_at)
    values
      (r.id, r.client_id, btrim(r.customer_name), nullif(lower(btrim(r.customer_email)), ''),
       r.product_title, r.agreed_price * greatest(coalesce(r.quantity,1),1),
       r.currency, 'sent', now() + interval '14 days');
    v_invoices := v_invoices + 1;
  end loop;

  perform public.fn_commercial_refresh_overdue();

  insert into public.activity_logs (actor_type, actor_id, actor_name, action, entity_type, entity_id, description)
  values ('system', auth.uid(), 'Commercial Backfill', 'FINANCE_BACKFILL', 'invoices', null,
          'Pemulihan komersial: ' || v_clients || ' klien baru, ' || v_invoices || ' invoice dibuat.');

  return jsonb_build_object('clients_created', v_clients, 'orders_linked', v_linked,
                            'invoices_created', v_invoices);
end;
$$;

grant execute on function public.rpc_finance_backfill() to authenticated;

-- ----------------------------------------------------------------------------
-- 10. DOKUMENTASI
-- ----------------------------------------------------------------------------
comment on table public.clients is
  'Klien perusahaan: terdaftar otomatis saat pesanan masuk (cocok email/nama) atau manual oleh Owner/Admin/Ops.';
comment on table public.invoices is
  'Invoice: dibuat OTOMATIS oleh trigger saat pesanan selesai (tahap 9) — jumlah = harga kesepakatan x jumlah.';
comment on table public.payments is
  'Pembayaran masuk (sumber pendapatan): dicatat Owner/Admin; status invoice tersinkron otomatis.';
comment on function public.rpc_revenue_stats is
  'Statistik komersial lengkap: pendapatan, piutang, seri 12 bulan, per tipe produk, top klien, pembayaran terbaru.';
comment on function public.rpc_finance_backfill is
  'Pemulihan data lama: daftarkan klien dari pesanan existing + buat invoice pesanan selesai tanpa invoice.';
