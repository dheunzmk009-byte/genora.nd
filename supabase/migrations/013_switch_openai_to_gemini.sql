-- ============================================================================
-- GENORA DIGITAL — Migration 013: Alihkan Seluruh Karyawan AI ke Gemini
-- Tanggal: 2026-12-29
--
-- LATAR BELAKANG
-- Akun OpenAI kehabisan kredit ("OpenAI: You have no credits remaining")
-- sehingga task karyawan yang memakai provider 'openai' gagal berulang
-- (contoh nyata: TSK-261229-654FF0 milik AI006 Bayu Prasetya).
--
-- Migration ini memindahkan SEMUA karyawan AI yang masih 'openai' ke
-- provider 'gemini' dengan model gemini-3.5-flash-lite, sehingga seluruh
-- operasi AI berjalan dengan satu provider yang aktif.
--
-- AMAN dijalankan berkali-kali (idempoten): hanya baris provider 'openai'
-- yang disentuh; karyawan yang sudah 'gemini' / model lain tidak berubah.
-- Temperature & alokasi token tiap karyawan dipertahankan apa adanya.
--
-- CATATAN: sejak autopilot versi terbaru, kegagalan OpenAI karena kredit/kuota
-- otomatis dilanjutkan via Gemini (fallback lintas-provider). Migration ini
-- membuat konfigurasi bersih 100% Gemini tanpa bergantung pada fallback.
--
-- Setelah menjalankan: buka task yang gagal (mis. TSK-261229-654FF0) lalu
-- klik "Coba Lagi" — task langsung dieksekusi via Gemini.
-- ============================================================================

update public.ai_employees
set provider = 'gemini',
    model    = 'gemini-3.5-flash-lite'
where provider = 'openai';

-- Model default untuk provider openai pada app_settings TIDAK diubah — tetap
-- dipakai bila suatu saat Anda merekrut karyawan AI baru dengan OpenAI.

-- ============================================================================
-- VERIFIKASI SETELAH MENJALANKAN (harus mengembalikan 0 baris):
--
-- select employee_code, full_name, provider, model
--   from public.ai_employees where provider = 'openai';
--
-- Dan tampilan AI Employee Management: semua kartu kini bertanda "gemini".
-- ============================================================================
