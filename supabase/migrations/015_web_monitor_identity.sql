-- ============================================================================
-- GENORA DIGITAL — Migration 015: MONITORING WEB PUBLIK + IDENTITAS PERUSAHAAN
-- ----------------------------------------------------------------------------
-- Dua fitur:
--
--   A. IDENTITAS PERUSAHAAN (dikelola dari System Settings aplikasi)
--      - Bucket Storage PUBLIK `company-assets`: logo perusahaan
--        (PNG/JPG/SVG/WebP maks 2 MB). Publik supaya logo dapat ditampilkan
--        di situs publik (publik.html) TANPA login.
--      - Kunci app_settings `company_identity` (jsonb): nama perusahaan,
--        tagline, alamat, telepon/WhatsApp, email, website, instagram,
--        logo_path + logo_url (logo_url memakai endpoint publik bucket).
--      - RPC `rpc_public_site_identity()`: jembatan aman untuk pengunjung
--        ANON di publik.html — hanya field identitas yang aman dipublikasikan
--        (path internal storage di-strip, secret tidak pernah tersentuh).
--
--   B. MONITORING WEB PUBLIK
--      Halaman "Web Publik" di aplikasi (js/modules/web-monitor.js) membaca
--      pesanan source='website' (dibuat migration 014) — TIDAK ada objek
--      database baru; modul ini memakai tabel sales_orders yang sudah ada.
--      Realtime sudah mencakup sales_orders (migration 011).
--
-- Idempoten: aman dijalankan ulang.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. BUCKET STORAGE PUBLIK: company-assets (logo)
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('company-assets', 'company-assets', true, 2097152,
        array['image/png','image/jpeg','image/svg+xml','image/webp'])
on conflict (id) do update
  set public          = true,
      file_size_limit = 2097152,
      allowed_mime_types = array['image/png','image/jpeg','image/svg+xml','image/webp'];

-- Catatan: bucket PUBLIC — objek dapat dibaca siapa pun lewat endpoint publik.
-- JANGAN pernah menaruh file rahasia di bucket company-assets.

-- ----------------------------------------------------------------------------
-- 2. KEBIJAKAN STORAGE (hanya bucket company-assets)
--    Baca   : siapa pun (bucket publik; policy ini untuk akses API terdaftar)
--    Unggah : Owner/Admin/Ops Manager (form Identitas Perusahaan di Settings)
--    Ubah   : Owner/Admin
--    Hapus  : Owner/Admin
-- ----------------------------------------------------------------------------
drop policy if exists ca_select_all on storage.objects;
create policy ca_select_all on storage.objects
  for select to anon, authenticated
  using (bucket_id = 'company-assets');

drop policy if exists ca_insert_ops on storage.objects;
create policy ca_insert_ops on storage.objects
  for insert to authenticated
  with check (bucket_id = 'company-assets'
              and (public.fn_is_exec() or public.fn_my_role() = 'ops_manager'));

drop policy if exists ca_update_exec on storage.objects;
create policy ca_update_exec on storage.objects
  for update to authenticated
  using (bucket_id = 'company-assets' and public.fn_is_exec())
  with check (bucket_id = 'company-assets' and public.fn_is_exec());

drop policy if exists ca_delete_exec on storage.objects;
create policy ca_delete_exec on storage.objects
  for delete to authenticated
  using (bucket_id = 'company-assets' and public.fn_is_exec());

-- ----------------------------------------------------------------------------
-- 3. APP SETTINGS: company_identity (jsonb)
-- ----------------------------------------------------------------------------
insert into public.app_settings (key, value, description) values
  ('company_identity', $json$
  {
    "company_name": "",
    "tagline": "",
    "address": "",
    "phone": "",
    "whatsapp": "",
    "email": "",
    "website": "",
    "instagram": "",
    "logo_path": null,
    "logo_url": null
  }$json$::jsonb,
  'Identitas perusahaan: nama, tagline, kontak, dan logo. Dipakai di sidebar aplikasi & situs publik (publik.html). Logo disimpan di bucket publik company-assets.')
on conflict (key) do nothing;

-- ----------------------------------------------------------------------------
-- 4. RPC PUBLIK: identitas situs untuk pengunjung anon (publik.html)
--    SECURITY DEFINER: app_settings hanya selectable oleh authenticated —
--    fungsi ini mengekspos HANYA field identitas yang memang dipublikasikan
--    (path internal storage dihapus dengan operator '-'; tidak ada rahasia
--    lain yang tersentuh). Kosong = pengunjung melihat bawaan GENORA.
-- ----------------------------------------------------------------------------
create or replace function public.rpc_public_site_identity() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(
           (select value from public.app_settings where key = 'company_identity' limit 1),
           '{}'::jsonb
         ) - 'logo_path';
$$;

revoke all on function public.rpc_public_site_identity() from public;
grant execute on function public.rpc_public_site_identity() to anon, authenticated;

comment on function public.rpc_public_site_identity() is
  'Identitas perusahaan untuk situs publik (anon): company_name, tagline, kontak, logo_url. Dikelola lewat System Settings -> Identitas Perusahaan.';

-- ----------------------------------------------------------------------------
-- 5. VERIFIKASI
-- ----------------------------------------------------------------------------
do $$
declare
  v_bucket  int;
  v_setting int;
begin
  select count(*) into v_bucket from storage.buckets where id = 'company-assets';
  if v_bucket = 0 then
    raise exception 'Verifikasi 015 GAGAL: bucket company-assets tidak ditemukan.';
  end if;

  select count(*) into v_setting from public.app_settings where key = 'company_identity';
  if v_setting = 0 then
    raise exception 'Verifikasi 015 GAGAL: app_settings.company_identity tidak ada.';
  end if;

  raise notice 'Verifikasi 015 OK: bucket company-assets + company_identity + rpc_public_site_identity() siap.';
end $$;
