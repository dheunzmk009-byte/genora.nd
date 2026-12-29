-- ============================================================================
-- GENORA DIGITAL — Migration 011: REALTIME (DATA HIDUP TANPA REFRESH)
-- ----------------------------------------------------------------------------
-- Menambahkan tabel penting ke publication `supabase_realtime` sehingga
-- frontend menerima perubahan (INSERT/UPDATE/DELETE) langsung via WebSocket:
--
--   - Notifikasi baru muncul SEKETIKA (tanpa menunggu polling 30 detik)
--   - Badge persetujuan menyala saat gerbang CEO dibuka oleh autopilot
--   - Pipeline pesanan, task AI, invoice, pembayaran, paket serah terima:
--     halaman yang sedang dibuka otomatis menyegarkan dirinya
--   - Toast kecil memberi tahu: "Persetujuan baru", "Invoice lunas", dst.
--
-- Keamanan: postgres_changes TETAP menghormati RLS — pengguna hanya menerima
-- baris yang berhak ia lihat (token auth dipakai saat subscribe).
--
-- Catatan dashboard Supabase: tabel yang tercantum di sini otomatis tampak
-- aktif pada Database → Realtime (toggle per tabel mengubah publication ini).
--
-- Idempoten: aman dijalankan ulang.
-- ============================================================================

-- Jaga-jaga: di lingkungan non-Supabase (mis. PostgreSQL lokal untuk uji)
-- publication belum ada — dibuat dulu agar alter publication tidak gagal.
-- Di Supabase publication `supabase_realtime` sudah tersedia sehingga
-- blok ini tidak berpengaruh apa pun.
do $$ begin
  create publication supabase_realtime;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.approvals;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.sales_orders;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.order_stages;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.ai_tasks;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.products;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.order_deliveries;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.clients;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.invoices;
exception when duplicate_object then null; end $$;

do $$ begin
  alter publication supabase_realtime add table public.payments;
exception when duplicate_object then null; end $$;

-- UPDATE events membawa baris lengkap (bukan hanya PK) -> frontend dapat
-- memakai payload.new tanpa query ulang untuk kasus sederhana.
alter table public.approvals       replica identity full;
alter table public.sales_orders    replica identity full;
alter table public.order_stages    replica identity full;
alter table public.ai_tasks        replica identity full;
alter table public.invoices        replica identity full;
alter table public.payments        replica identity full;
alter table public.clients         replica identity full;
alter table public.order_deliveries replica identity full;
alter table public.products        replica identity full;
alter table public.notifications   replica identity full;

-- Verifikasi cepat (opsional, dijalankan manual):
--   select schemaname, tablename from pg_publication_tables
--   where pubname = 'supabase_realtime' and schemaname = 'public'
--   order by tablename;
