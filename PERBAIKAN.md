# GENORA DIGITAL — Catatan Perubahan

## v1.3.0 — Monitoring Web Publik + Identitas & Logo Perusahaan

Dua fitur baru sesuai permintaan:

### 1. Halaman "Web Publik" — akses & monitoring situs publik dari aplikasi
Menu baru di sidebar (grup Operasional) dengan **migration `015_web_monitor_identity.sql`**:

- **Kartu tautan situs publik** — alamat `publik.html` otomatis dihitung benar
  (root, subpath GitHub Pages, Vercel, maupun `file://`), tombol **Salin Tautan**
  & **Buka Situs Publik** (tab baru).
- **Statistik pesanan web** — total pesanan dari situs, masuk hari ini, sedang
  berjalan, selesai/dibatalkan, dan nilai pesanan selesai (Rp).
- **Feed "Pesanan Masuk Terbaru" (LIVE)** — realtime WebSocket (migration 011):
  pesanan baru dari situs langsung muncul + **toast "Pesanan Baru dari Web"**
  di halaman mana pun (sidebar/status via modul realtime).
- **Tabel lengkap** semua pesanan `source='website'`: pencarian (anti-koma),
  filter status, paginasi, dan klik baris membuka detail pesanan di pipeline.
- Data diambil dari tabel yang sudah ada (migration 014) — tanpa tabel baru.

### 2. Identitas & Logo Perusahaan — tab baru di System Settings
Tab **"Identitas Perusahaan"** (Owner/Admin) di Settings:

- **Upload logo** → Storage bucket publik `company-assets` (PNG/JPG/SVG/WebP,
  maks 2 MB) dengan pratinjau, validasi, hapus logo, dan **cache-buster `?v=`**
  agar logo baru selalu tampil tanpa hard-refresh.
- **Form identitas**: nama perusahaan, tagline, telepon, WhatsApp, email,
  website, Instagram, alamat.
- **Efek langsung**: logo menggantikan tanda "G" di sidebar aplikasi, nama
  perusahaan menggantikan "GENORA" — TERSIMPAN DI DATABASE (bukan hard-code),
  berlaku untuk semua pengguna.
- **Situs publik ikut berubah**: `publik.html` memuat identitas lewat RPC anon
  `rpc_public_site_identity()` (hanya field publik; path internal di-strip) —
  brand di header, logo, judul dokumen, copyright & kontak footer.

### Catatan upgrade
Jalankan **satu file** di Supabase SQL Editor:
`supabase/migrations/015_web_monitor_identity.sql`
(aman diulang; bucket, policy, settings, dan RPC dibuat otomatis).

---

## v1.2.0 — Perbaikan halaman blank & 14 bug

Rilis v1.2 menuntaskan masalah **"halaman blank di GitHub tanpa error di console"**
beserta sederet perbaikan bug aplikasi yang ditemukan saat audit menyeluruh.

---

## 1. Akar masalah halaman blank & perbaikannya

Kode aplikasi sebenarnya berjalan normal — yang gagal adalah **cara file diterbitkan
di GitHub Pages**. Tiga penyebab paling umum, semuanya kini ditangani:

| Penyebab | Penanganan di v1.2 |
| --- | --- |
| **`index.html` tidak berada di akar repo** (hasil upload ZIP membentuk subfolder `genora-digital/`) — Pages hanya menerbitkan folder akar, sehingga URL menampilkan 404 yang tampak "kosong" tanpa error console | `docs/DEPLOYMENT.md` § 2b kini memuat diagram struktur ✅/❌ + langkah tepat; workflow `pages.yml` menerbitkan **seluruh repo** apa adanya sehingga tidak ada lagi salah pilih folder/branch |
| **GitHub Pages memproses repo lewat Jekyll**, yang dapat mengabaikan file tertentu | File `.nojekyll` disertakan — Jekyll dilewati total |
| **Bergantung penuh pada CDN jsdelivr** — bila CDN terblokir/timeout di jaringan pengunjung, aplikasi gagal senyap | Library (`supabase-js`, `chart.js`) kini dibawa **lokal di folder `vendor/`** (344 KB total) dengan **fallback otomatis ke CDN** bila file lokal hilang |

Ditambah lapisan pengaman baru:

- **Boot Watchdog** (`index.html`) — bila 8 detik setelah halaman terbuka tidak ada
  layar aplikasi yang tampil (bundle 404, file terpotong, ekstensi browser
  memblokir skrip), pengguna melihat **panel diagnosa** yang menyebut file apa
  yang gagal dan cara memperbaikinya — bukan lagi halaman putih senyap.
- **Panel fatal di `js/app.js`** — kegagalan boot (mis. library gagal dimuat)
  kini ditampilkan terlihat di halaman, bukan hanya di console.
- **`404.html`** — tautan lama/salah di situs otomatis diarahkan kembali ke aplikasi.
- **`<noscript>`** — pesan jelas bila JavaScript dimatikan.
- `js/core/api.js` — `waitForLibrary()` menunggu library siap (termasuk saat
  sedang fallback ke CDN) sebelum membuat klien Supabase, menghapus race
  "belum termuat" saat halaman baru dibuka.

## 2. Cara deploy GitHub Pages yang benar (ringkas)

1. Push **seluruh isi folder ini** ke akar repo (langsung di samping `index.html`).
2. Repo → **Settings → Pages** → Source: **GitHub Actions**.
3. Selesai — setiap push ke `main` mem-publish otomatis.

Detail + tabel troubleshooting: `docs/DEPLOYMENT.md` § 2b.

## 3. Bug aplikasi yang diperbaiki

Keamanan:
- **Stored XSS di halaman publik** (`js/publik.js`) — judul pesanan & nama file
  pelanggan masuk ke `innerHTML` tanpa escape. Pelanggan jahat bisa menyisipkan
  skrip pada judul pesanan yang dieksekusi saat staf membuka pelacakan pesanan
  di origin yang sama dengan sesi aplikasi. Semua data kini di-escape (`esc()`,
  `safeCls()`).

Stabilitas / perilaku:
- **Modal bertumpuk di Client & Invoice** — listener klik tabel terpasang ulang
  setiap reload; klik "Edit"/"Bayar" membuka N modal sekaligus (risiko
  **pembayaran tercatat ganda**). Listener kini terpasang sekali per elemen.
- **Delegasi task dari "Percakapan Baru" menghilang** — auto re-render 1,5 detik
  setelah delegasi menghapus pesan & kartu task yang baru tampil. Dihapus;
  kartu task tetap ter-update oleh polling.
- **Poller bocor** — polling task di Workspace & Task Detail kini berhenti
  sendiri saat halaman ditinggalkan (sebelumnya: interval 3 detik berjalan
  selamanya dari halaman mana pun, dengan toast yang muncul di sembarang
  tempat + poller bertumpuk saat Refresh di-klik berkali).
- **Render ganda saat re-login** — listener `hashchange` router terpasang ulang
  setiap login; navigasi memicu dua render berlomba. Kini terpasang sekali.
- **Badge "Approval Center" salah** — jumlah notifikasi menimpa jumlah
  persetujuan tertunda di sidebar. Badge kini hanya memuat angka persetujuan.
- **Realtime berhenti memperbarui setelah modal ditutup** — flush tertunda
  tanpa pengaturan ulang timer; halaman beku sampai perubahan lain datang.
  Kini dicoba ulang otomatis sampai modal ditutup.
- **Crash pada hash rusak** — `decodeURIComponent` melempar `URIError` untuk
  URL seperti `#/tasks/50%` dan menjatuhkan pengguna ke layar login. Aman kini.
- **Tabel menampilkan data filter lama** — pencarian cepat + ganti filter
  berlomba; hasil request lama bisa menimpa yang baru. Ada penanda urutan kini.
- **Klik percakapan membukanya dua kali** — lewat `hashchange` dan panggilan
  langsung sekaligus; jawaban yang lambat bisa menimpa percakapan lain. Kini
  satu jalur + penjaga data usang.
- **Kartu pesanan/klien tidak tampil di detail invoice** — embed to-one
  PostgREST berupa objek, bukan array (selama ini selalu `undefined`).
- **Pencarian dengan koma menggagalkan daftar** (Orders/Clients/Invoices/Tasks)
  — koma/tanda kutip memutus ekspresi filter PostgREST (HTTP 400).
  Teks pencarian kini disanitasi.
- **Label persetujuan di detail task** memakai kamus status task
  ("pending" mentah) → kini `APPROVAL_STATUS` ("Menunggu").
- **Chat kosong menampilkan teks "undefined"** di Workspace (laten).

Tooling:
- **`scripts/build_bundle.py` dibuat ulang** — bundler yang dirujuk README
  ternyata tidak ikut dalam paket; bundle diverifikasi identik dengan build
  lama sebelum dipakai ulang. `?v=` di kedua HTML diperbarui otomatis.
- Workflow **`.github/workflows/pages.yml`** untuk deploy Pages;
  `README.md` dan `docs/DEPLOYMENT.md` diperbarui (struktur proyek,
  panduan Pages, tabel troubleshooting blank page).
- Layar setup kini menyebut rentang migration yang benar (001→014,
  sebelumnya 001→007).

Versi dinaikkan ke **1.2.0** (`package.json`, `js/config.js`, footer UI).

## 4. Terverifikasi

- Boot tanpa kredensial → layar konfigurasi tampil, console bersih.
- Kredensial terisi + URL Supabase tidak tersambung → layar login tampil (bukan blank).
- Bundle diblokir → panel diagnosa muncul (bukan blank).
- `vendor/` diblokir → fallback CDN menyala, aplikasi tetap tampil.
- `publik.html` → katalog + kedua form render, tanpa error.
- `node --check` lulus untuk seluruh `js/` dan bundle.
