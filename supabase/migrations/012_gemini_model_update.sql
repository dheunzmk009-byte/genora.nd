-- ============================================================================
-- GENORA DIGITAL — Migration 012: Pembaruan Model Gemini
-- Tanggal: 2026-12-29
--
-- LATAR BELAKANG
-- Google menutup akses model "gemini-2.5-flash" untuk pengguna baru.
-- Pesan error dari API (Desember 2026):
--   "models/gemini-2.5-flash is not available for new users ...
--    use models/gemini-3.5-flash-lite instead"
--
-- Migration ini memindahkan SELURUH konfigurasi yang masih memakai
-- gemini-2.5-flash ke gemini-3.5-flash-lite (rekomendasi resmi Google):
--   1. ai_employees.model                 -> karyawan AI (AI001-AI015)
--   2. app_settings.default_models.gemini -> model default provider Gemini
--   3. app_settings.orchestrator_model    -> model routing perintah CEO
--   4. app_settings.model_pricing         -> tambah entri harga estimasi
--
-- AMAN dijalankan berkali-kali (idempoten). Baris yang modelnya sudah
-- diganti manual (mis. ke model lain) TIDAK akan disentuh.
--
-- Setelah menjalankan migration ini, task yang gagal karena model lama
-- bisa langsung dijalankan ulang (tombol "Jalankan Sekarang" atau otomatis
-- diulang antrian pada tick autopilot berikutnya).
--
-- CATATAN TAMBAHAN: disarankan juga memperbarui kode Edge Function
-- (functions-standalone/autopilot.ts dari paket terbaru) yang kini punya
-- rantai model cadangan otomatis — bila Google menghentikan suatu model
-- lagi di masa depan, panggilan beralih sendiri ke model berikutnya.
-- ============================================================================

-- 1) Karyawan AI: semua pemilik model lama diganti ke model baru
update public.ai_employees
set model = 'gemini-3.5-flash-lite'
where provider = 'gemini'
  and model  = 'gemini-2.5-flash';

-- 2) Model default provider Gemini
update public.app_settings
set value = jsonb_set(value, '{gemini}', to_jsonb('gemini-3.5-flash-lite'::text))
where key = 'default_models'
  and value->>'gemini' = 'gemini-2.5-flash';

-- 3) Model orchestrator (routing perintah CEO)
update public.app_settings
set value = jsonb_set(value, '{model}', to_jsonb('gemini-3.5-flash-lite'::text))
where key = 'orchestrator_model'
  and value->>'model' = 'gemini-2.5-flash';

-- 4) Tabel harga estimasi: tambah entri model baru (tier lite — sesuaikan
--    bila perlu dengan halaman pricing resmi Google)
update public.app_settings
set value = jsonb_set(
      value,
      ARRAY['gemini-3.5-flash-lite'],
      '{"input":0.10,"output":0.40}'::jsonb,
      true
    )
where key = 'model_pricing'
  and not (value ? 'gemini-3.5-flash-lite');

-- ============================================================================
-- VERIFIKASI SETELAH MENJALANKAN (jalankan satu per satu):
--
-- select employee_code, full_name, provider, model
--   from public.ai_employees order by employee_code;
--   -> semua baris provider gemini harus memakai gemini-3.5-flash-lite
--
-- select key, value from public.app_settings
--   where key in ('default_models','orchestrator_model','model_pricing');
--   -> default_models & orchestrator_model memuat gemini-3.5-flash-lite
-- ============================================================================
