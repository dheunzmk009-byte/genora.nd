# Panduan Instalasi — GENORA DIGITAL

Panduan ini menjalankan aplikasi dari nol di komputer lokal. Untuk deployment produksi, lanjut ke [DEPLOYMENT.md](DEPLOYMENT.md).

## Prasyarat

| Alat | Kebutuhan | Catatan |
| --- | --- | --- |
| Browser modern | Chrome / Edge / Firefox / Safari terbaru | ES6 modules, WebSocket |
| Akun Supabase | Gratis (free tier cukup) | supabase.com |
| API key AI | Gemini (gratis) dan/atau OpenAI | Lihat [AI_PROVIDERS_SETUP.md](AI_PROVIDERS_SETUP.md) |
| Node.js ≥ 18 | Opsional — hanya untuk Supabase CLI | Frontend tidak butuh build step |
| Supabase CLI | Opsional, untuk deploy Edge Functions via terminal | `npm i -g supabase` atau brew |
| Static server lokal | Python / `npx serve` / Live Server | Untuk menjalankan tanpa deploy |

## Langkah 1 — Salin Proyek

```bash
# dari hasil unduhan/clone
cd genora-digital
```

Struktur sudah lengkap: frontend statis + SQL migration + Edge Functions + dokumentasi.

## Langkah 2 — Siapkan Proyek Supabase

1. Buka [supabase.com](https://supabase.com) → **New project**.
2. Isi nama (mis. `genora-digital`), password database, region terdekat (Singapore).
3. Tunggu provisioning ± 2 menit.

Detail lengkap (migrasi SQL, auth, storage): [SUPABASE_SETUP.md](SUPABASE_SETUP.md).

## Langkah 3 — Jalankan Migration Database

Buka **Supabase Dashboard → SQL Editor** dan jalankan **berurutan**:

1. `supabase/migrations/001_initial_schema.sql`
2. `supabase/migrations/002_rls_security.sql`
3. `supabase/migrations/003_seed_data.sql`
4. `supabase/migrations/004_queue_cron_optional.sql` *(opsional — baca komentar di dalamnya)*
5. `supabase/migrations/005_company_autopilot.sql` — autopilot perusahaan: rutinitas, eskalasi approval, heartbeat
6. `supabase/migrations/006_business_pipeline.sql` — pipeline pesanan 9 tahap + katalog produk + gerbang persetujuan CEO
7. `supabase/migrations/007_server_cron.sql` — cron server-side (detak tiap 5 menit; isi URL & service key setelah ini — lihat bagian Cron di bawah)
8. `supabase/migrations/008_approval_revision.sql` — pilihan ketiga **Minta Revisi** di Approval Center
9. `supabase/migrations/009_delivery_storage.sql` — pengiriman file produk via bucket Storage `product-deliveries`
10. `supabase/migrations/010_commercial_domain.sql` — **domain komersial**: klien otomatis, invoice otomatis saat pesanan selesai, pencatatan pembayaran, Revenue Dashboard
11. `supabase/migrations/011_realtime.sql` — **Realtime**: data hidup tanpa refresh (badge, toast, halaman auto-refresh)
12. `supabase/migrations/012_gemini_model_update.sql` — **pembaruan model AI**: pindahkan seluruh konfigurasi dari `gemini-2.5-flash` (ditutup Google untuk pengguna baru) ke `gemini-3.5-flash-lite`
13. `supabase/migrations/013_switch_openai_to_gemini.sql` — **seragamkan ke Gemini**: alihkan sisa karyawan AI ber-OpenAI (AI006, AI008, AI015) ke `gemini-3.5-flash-lite` supaya operasi tidak bergantung pada kredit OpenAI

Verifikasi akhir seed: query verifikasi di bagian bawah 003 harus menampilkan
`Departments 7 · Positions 5 · AI Employees 15 · AI Instructions 15 · App Settings 7`.

## Langkah 4 — Konfigurasi Kredensial Frontend

Buka **Project Settings → API** di Supabase, salin:

- **Project URL** → bentuk `https://xxxxx.supabase.co`
- **anon public** key (bukan service_role!)

Masukkan kredensial dengan salah satu cara berikut (urutan prioritas):

**Cara 1 — Form di aplikasi (PALING MUDAH, tanpa edit file):**
buka `index.html` → layar **Selesaikan Konfigurasi** → isi form → *Simpan & Hubungkan*.
Kredensial tersimpan aman di browser (localStorage).

**Cara 2 — File `js/config.user.js`:**

```js
window.GENORA_CONFIG = {
  SUPABASE_URL: 'https://xxxxx.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIs...',
};
```

**Cara 3 — Nilai fallback di `js/config.js`** (untuk deploy; bila diubah, jalankan ulang
`python3 scripts/build_bundle.py` agar bundle ikut terbarui).

> Sampai salah satu cara diisi, aplikasi menampilkan **layar konfigurasi** berisi form yang sama.

## Langkah 5 — Set Secrets AI di Backend

Pilih salah satu cara:

**Cara A — Dashboard (paling cepat):**
Supabase Dashboard → **Edge Functions → Secrets** (atau Project Settings → Edge Functions) → tambah secret:
- `GEMINI_API_KEY` = key dari Google AI Studio
- `OPENAI_API_KEY` = key dari OpenAI Platform

**Cara B — CLI:**
```bash
supabase login
supabase link --project-ref <PROJECT_REF>
supabase secrets set GEMINI_API_KEY=xxx OPENAI_API_KEY=xxx
```

> Edge Functions akan otomatis membaca `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` di runtime; Anda hanya perlu menambahkan dua secret di atas.

## Langkah 6 — Deploy Edge Functions

> **PENTING — kenapa "Module not found .../shared/cors.ts" muncul:** editor Dashboard
> Supabase hanya mem-bundle **satu file** (`index.ts`) per fungsi. Fungsi di folder
> `supabase/functions/` meng-import modul bersama `../_shared/*.ts`, sehingga paste
> file `index.ts` saja PASTI gagal saat di-deploy dari Dashboard.
>
> Karena itu tersedia dua cara yang benar:

**Cara A — Dashboard, pakai versi STANDALONE (paling cepat, tanpa instalasi):**

Folder `supabase/functions-standalone/` berisi setiap fungsi sebagai **SATU FILE**
(modul `_shared` sudah digabung ke dalamnya — tanpa import relatif):

1. Dashboard Supabase → **Edge Functions → Create a new function** (atau pilih fungsi yang sudah ada).
2. Nama fungsi **harus sama persis** dengan nama file: `health`, `process-queue`, `ai-execute`,
   `ai-orchestrator`, `ai-chat`, `ai-collab-run`, `autopilot`.
3. Hapus isi editor, paste **seluruh isi** `supabase/functions-standalone/<nama>.ts` → **Save & Deploy**.
4. Ulangi untuk ketujuh fungsi.

| Fungsi | File yang di-paste |
| --- | --- |
| `ai-orchestrator` | `functions-standalone/ai-orchestrator.ts` |
| `ai-execute` | `functions-standalone/ai-execute.ts` |
| `ai-chat` | `functions-standalone/ai-chat.ts` |
| `ai-collab-run` | `functions-standalone/ai-collab-run.ts` |
| `process-queue` | `functions-standalone/process-queue.ts` |
| `autopilot` | `functions-standalone/autopilot.ts` |
| `health` | `functions-standalone/health.ts` |

**Cara B — CLI (direkomendasikan untuk pengembangan berkelanjutan):**
CLI meng-bundle seluruh folder `supabase/functions/` **beserta `_shared/`**, jadi struktur
multi-file asli tetap dipakai:

```bash
npm i -g supabase          # sekali saja
supabase login
supabase link --project-ref <PROJECT_REF>
supabase functions deploy ai-orchestrator
supabase functions deploy ai-execute
supabase functions deploy ai-chat
supabase functions deploy ai-collab-run
supabase functions deploy process-queue
supabase functions deploy health
```

> Jangan mengubah isi file di `functions-standalone/` secara manual saat masih mengembangkan
> di lokal — ubah `supabase/functions/` + `_shared/`, lalu regenerasi standalone dengan
> `python3 scripts/build_standalone_functions.py` (bila tersedia) atau deploy via CLI.

## Langkah 7 — Jalankan Frontend

**Cara cepat — klik dua kali `index.html`.** Seluruh aplikasi sudah di-bundle menjadi
satu file (`js/genora-bundle.js`) sehingga aman dibuka langsung lewat protokol
`file://` tanpa server. Cocok untuk pemakaian harian.

**Cara produksi/development — static server:**

```bash
# Python
python3 -m http.server 8080
# atau
npx serve .
```

Buka `http://localhost:8080` (atau deploy ke Vercel — lihat docs/DEPLOYMENT.md).

> Catatan: bila Anda mengubah kode di `js/`, jalankan ulang
> `python3 scripts/build_bundle.py` untuk membangun ulang bundle. Versi modul ES
> tetap bisa dipakai lewat static server — `js/` adalah sumber tunggal kode.
>
> Anti-cache otomatis: setiap build, bundler menghitung hash konten bundle dan
> memperbarui tag `<script src="js/genora-bundle.js?v=XXXXXXXX">` di index.html.
> Saat konten berubah, URL-nya ikut berubah sehingga browser dan CDN (GitHub
> Pages / Vercel) selalu mengambil bundle terbaru — pengguna tidak perlu
> membersihkan cache secara manual.

## Langkah 8 — Akun Pertama (Owner/CEO)

1. Klik tab **Daftar** → isi nama, email, kata sandi.
2. Trigger database otomatis menetapkan akun pertama sebagai **owner** (pengguna berikutnya menjadi `viewer`).
3. Masuk → Anda diarahkan ke **Executive Dashboard**.
4. Untuk memberi role lain: **System Settings → Pengguna** (khusus Owner/Admin).

> Bila Anda perlu menaikkan role secara manual: SQL Editor → `update public.profiles set role='owner' where email='email-anda';`

## Langkah 9 — Uji Alur AI

1. **AI Workspace** → mode *Delegasikan sebagai Task* → ketik:
   *"AI Market Researcher, lakukan riset produk digital yang potensial untuk pasar Indonesia."*
2. Task dibuat → orchestrator memilih AI003 → backend mengeksekusi → hasil muncul dengan kartu status.
3. Cek **AI Task Management** → detail task: hasil Markdown, timeline log, token, biaya.
4. Cek **AI Usage Monitoring** → token & biaya tercatat.
5. Cek **Activity Logs** → audit trail tercatat.

## Serah Terima Produk Otomatis (migrasi 009)

Saat tahap 9/9 (Serah Terima) pesanan selesai, autopilot menyusun **Paket
Serah Terima** — dokumen berisi ringkasan seluruh tahap pipeline (riset,
blueprint, konten, desain, QA) — lalu mengunggahnya ke bucket Storage privat
`product-deliveries`. Buka halaman pesanan → kartu **Serah Terima Produk**:

- **Unduh** — tautan unduh langsung (berlaku 1 jam)
- **Salin Tautan** — tautan untuk pelanggan (berlaku 7 hari), siap dikirim via WhatsApp/email
- **Unggah File** — tambahkan file sendiri ke paket (maks 50 MB per file)

> **Upgrade dari versi lama?** Jalankan `009_delivery_storage.sql` di SQL Editor
> lalu **paste ulang** Edge Function `autopilot` dari
> `supabase/functions-standalone/autopilot.ts` (Save & Deploy). Pesanan lama
> berstatus Selesai otomatis mendapat paket pada detak autopilot berikutnya
> (self-healing, tanpa aksi manual).

## Domain Komersial Otomatis (migrasi 010)

Sisi bisnis perusahaan kini berjalan otomatis dari pipeline yang sudah ada:

1. **Klien terdaftar otomatis** — setiap pesanan dicocokkan dengan database
   klien (email/nama). Klien lama ditautkan, klien baru didaftarkan (kode `CL-`).
2. **Invoice terbit otomatis** — pesanan selesai (tahap 9) → trigger database
   membuat invoice `INV-` (jumlah = harga kesepakatan × jumlah, jatuh tempo
   +14 hari, status *Terkirim*) dan menotifikasi Owner.
3. **Pembayaran dicatat Owner/Admin** — halaman **Invoice Management** →
   *Catat Pembayaran* (transfer/QRIS/e-wallet/tunai). Status invoice berubah
   otomatis: *Sebagian* → *Lunas*; lewat jatuh tempo → *Jatuh Tempo*
   (ditandai autopilot tiap detak).
4. **Revenue Dashboard** — pendapatan total/bulan ini, piutang, tren 12 bulan,
   distribusi per tipe produk, top klien — semuanya dari pembayaran nyata.
   Kartu *Pendapatan Bulan Ini* juga tampil di Executive Dashboard.

> **Upgrade dari versi lama?** Jalankan `010_commercial_domain.sql`, lalu di
> halaman Invoice klik **Pulihkan Data Lama** (atau `select
> public.rpc_finance_backfill();` di SQL Editor) supaya pesanan yang sudah
> selesai sebelum migrasi ikut mendapat klien + invoice.

## Realtime — Data Hidup Tanpa Refresh (migrasi 011)

Jalankan `011_realtime.sql` (sekali, idempoten) untuk mengaktifkan WebSocket
Supabase Realtime pada 10 tabel utama. Setelah aktif, indikator **LIVE** hijau
muncul di topbar dan:

- Notifikasi baru muncul seketika (dot + panel + toast) tanpa menunggu polling;
- Badge **Approval Center** menyala detik itu juga saat gerbang persetujuan CEO
  dibuka oleh autopilot;
- Halaman yang sedang dibuka (Pesanan, Task, Invoice, Pendapatan, Klien,
  Dashboard) menyegarkan dirinya sendiri saat datanya berubah — termasuk saat
  status pesanan maju di pipeline;
- Toast kecil memberi tahu kejadian penting: status pesanan, invoice terbit,
  pembayaran diterima, paket serah terima siap.

Keamanan tetap terjaga: Realtime menghormati RLS — setiap pengguna hanya
menerima baris yang berhak ia lihat. Bila migrasi 011 belum dijalankan,
aplikasi tetap normal dengan polling lama (indikator LIVE tidak menyala).

## Situs Publik — Orang Luar Bisa Memesan (migrasi 014)

Sprint 1 pengembangan "bisa public dan orang bisa order sampai selesai":

1. **Jalankan `014_public_ordering.sql`** di SQL Editor (idempoten).
2. **Deploy Edge Function `public-download`** — paste
   `supabase/functions-standalone/public-download.ts` ke Dashboard → Edge
   Functions → buat fungsi baru bernama `public-download` → Save & Deploy.
   Fungsi ini memberi pelanggan tautan unduh file serah terima (berlaku 7 hari)
   HANYA dengan pasangan nomor pesanan + email yang cocok.
3. **Bagikan halaman publik** — buka `publik.html` di hosting Anda, mis.
   `https://ndgenora-dmk.github.io/genora.digital/publik.html`. Halaman ini
   membaca kredensial anon yang sama dengan aplikasi (localStorage browser
   pemilik ATAU `js/config.user.js` — untuk pengunjung publik pastikan
   `js/config.user.js` sudah diisi dan ter-deploy, karena localStorage tidak
   ada di browser mereka).
4. **Alur yang terjadi**:
   - Pengunjung memilih layanan (katalog & harga di `js/publik.js` → konstanta
     `KATALOG` — silakan sesuaikan daftar/harga), mengisi form, mengirim;
   - Pesanan langsung menjadi `sales_orders` (asal *Website*), klien terdaftar
     otomatis, 9 tahap pipeline dibuat, Anda menerima notifikasi **Pesanan
     Website Baru Masuk**;
   - Pengunjung menyimpan nomor pesanan `ORD-YYMMDD-XXXXXX`, lalu memantau
     timeline di **Lacak Pesanan**;
   - Saat pesanan **Selesai**, tombol **Unduh File** muncul di halaman lacak —
     pelanggan mengambil hasilnya sendiri.
5. **Di dashboard**: halaman Order & Production Pipeline kini punya tombol
   **Situs Publik** (buka publik.html) dan detail pesanan menampilkan nomor
   WhatsApp pelanggan.

Proteksi otomatis yang menyertai: maksimal **3 pesanan per email per 24 jam**,
validasi input ketat di server, dan publik **tidak** punya akses langsung ke
tabel pesanan (hanya dua RPC pintu depan).

## Pemecahan Masalah Cepat

| Gejala | Penyebab & Solusi |
| --- | --- |
| Layar "Selesaikan Konfigurasi" terus muncul | Kredensial belum diisi — pakai **form di layar itu** (tersimpan di browser), atau isi `js/config.user.js`; periksa format URL & key |
| Login gagal "Email not confirmed" | Nonaktifkan konfirmasi email: Supabase → Authentication → Providers → Email → hilangkan centang *Confirm email* (untuk development) |
| Task stuck di *Dalam Antrian* | Secret provider belum diset / Edge Function belum dideploy — cek **System Settings → Status Konfigurasi** |
| "GEMINI_API_KEY belum diatur" | Set secret lalu deploy ulang functions yang memakainya |
| Dashboard kosong/error RLS | Migration 002 belum dijalankan penuh — jalankan ulang dan cek pesan error SQL |
| "Could not embed because more than one relationship was found" (PGRST201) | Pakai bundle **versi terbaru** — semua query embed ambigu kini memakai hint nama constraint (`ai_employees_department_id_fkey`, `fk_approvals_task`). Jika masih muncul, jalankan `supabase/FIX_ambiguous_embed.sql` di SQL Editor untuk memeriksa nama FK & memuat ulang cache skema |
| Tombol aksi mati (abu-abu) | Role Anda read-only (viewer/dept_manager) — minta Owner menaikkan role |
| Retry tidak jalan otomatis | Aktifkan pg_cron (migration 004) atau jalankan manual dari halaman Task |
| Paket serah terima tidak muncul di halaman pesanan | Jalankan `009_delivery_storage.sql` + paste ulang Edge Function `autopilot`; pastikan cron berdetak (`select * from public.fn_server_cron_status();`) |
| "Tidak dapat membuat tautan" saat Unduh/Salin Tautan | Migrasi 009 belum dijalankan atau login kedaluwarsa — jalankan migrasi, refresh halaman, login ulang |
| Halaman Klien/Invoice/Pendapatan menampilkan "Migrasi 010 belum dijalankan" | Jalankan `010_commercial_domain.sql` di SQL Editor, lalu klik **Pulihkan Data Lama** di halaman Invoice |
| Invoice tidak terbit otomatis saat pesanan selesai | Migrasi 010 belum dijalankan, atau pesanan selesai **sebelum** migrasi — klik **Pulihkan Data Lama** di halaman Invoice |
| Indikator LIVE tidak menyala / tetap OFFLINE | Jalankan `011_realtime.sql`; cek koneksi internet; Realtime perlu tabel terdaftar di publication `supabase_realtime` (dilakukan migrasi 011) |
| Toast/perubahan tidak muncul real-time walau LIVE menyala | Tabel belum ditambahkan ke publication — jalankan ulang `011_realtime.sql` lalu refresh halaman |
| Task gagal "OpenAI: You have no credits remaining" | Kredit akun OpenAI habis — isi kredit di platform.openai.com → Billing, **atau** alihkan karyawan AI ke Gemini (AI Employee Management → edit → Provider Gemini, model `gemini-3.5-flash-lite`), **atau** paste ulang Edge Function `autopilot` terbaru (fallback otomatis OpenAI → Gemini); akhiri dengan tombol **Coba Lagi** di task |
| Form publik menolak: "Anda telah membuat 3 pesanan dalam 24 jam terakhir" | Ini anti-spam yang bekerja normal — tunggu 24 jam atau pakai email lain; naikkan batas di `rpc_public_order_create` bila perlu |
| Lacak Pesanan "tidak ditemukan" padahal sudah memesan | Nomor & email harus PASANGAN yang dipakai saat memesan (email tidak peka huruf besar-kecil); jalankan `014_public_ordering.sql` bila belum |
| Tombol Unduh di halaman lacak gagal | Edge Function `public-download` belum dideploy — paste `functions-standalone/public-download.ts`; pastikan pesanan sudah Selesai dan paket serah terima siap |
| Halaman publik tampil "Layanan sedang dalam perawatan" | Kredensial anon belum terbaca di browser pengunjung — isi `js/config.user.js` lalu deploy ulang (localStorage pemilik tidak ikut ke browser orang lain) |

## Berikutnya

- Deploy ke internet: [DEPLOYMENT.md](DEPLOYMENT.md)
- Memahami arsitektur & keamanan: [ARCHITECTURE.md](ARCHITECTURE.md)
