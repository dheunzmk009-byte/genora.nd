// ============================================================================
// GENORA DIGITAL — Halaman Publik (publik.html)
// Skrip klasik mandiri (tanpa import/export) agar bisa dimuat langsung oleh
// publik.html dan tetap bekerja lewat file:// maupun http://.
//
// TANGGUNG JAWAB:
//   1. Menyambung ke Supabase (kredensial: localStorage aplikasi ATAU
//      window.GENORA_CONFIG di js/config.user.js).
//   2. Merender katalog layanan (ubah daftar & harga di KATALOG di bawah).
//   3. Form pesanan  -> RPC rpc_public_order_create (migration 014).
//   4. Form lacak    -> RPC rpc_track_order (migration 014) + unduh file
//      serah terima via Edge Function 'public-download' (signed URL 7 hari).
// ============================================================================
(function () {
  'use strict';

  // ==========================================================================
  // KATALOG LAYANAN — ubah daftar & harga di sini (satu sumber untuk kartu
  // layanan, dropdown form, dan harga yang tercatat di pesanan).
  // type harus cocok dengan enum product_type di database.
  // ==========================================================================
  var KATALOG = [
    { type: 'ebook', label: 'E-book Premium', price: 750000,
      desc: 'E-book lengkap siap terbit: riset pasar, naskah penuh, desain cover, dan layout final.' },
    { type: 'article_pack', label: 'Paket Artikel (10)', price: 1500000,
      desc: '10 artikel SEO siap unggah untuk blog/website bisnis Anda, lengkap dengan riset kata kunci.' },
    { type: 'design_pack', label: 'Paket Desain', price: 1200000,
      desc: 'Set desain sosial media + materi promosi siap pakai untuk kampanye bisnis Anda.' },
    { type: 'online_course', label: 'Kelas Online', price: 2500000,
      desc: 'Kurikulum + materi kelas online lengkap: modul, slide, lembar kerja, dan kuis.' },
    { type: 'template_pack', label: 'Paket Template', price: 600000,
      desc: 'Template dokumen/presentasi bisnis premium yang mudah disesuaikan dengan brand Anda.' },
    { type: 'other', label: 'Lainnya (Custom)', price: 0,
      desc: 'Ada kebutuhan khusus? Ceritakan di brief — tim AI kami menyusun solusinya.' }
  ];

  var STATUS_STAGE = {
    pending: 'Menunggu', in_progress: 'Sedang Dikerjakan',
    done: 'Selesai', failed: 'Gagal', skipped: 'Dilewati'
  };
  var STATUS_ORDER_CLS = {
    received: 'st-pending', in_production: 'st-in_progress', in_qa: 'st-in_progress',
    awaiting_approval: 'st-in_progress', in_launch: 'st-in_progress',
    in_marketing: 'st-in_progress', fulfillment: 'st-in_progress',
    completed: 'st-done', cancelled: 'st-failed'
  };

  // ==========================================================================
  // Konfigurasi Supabase (pola sama dengan aplikasi utama)
  // ==========================================================================
  function resolveConfig() {
    var url = null, key = null;
    try {
      url = localStorage.getItem('genora_sb_url');
      key = localStorage.getItem('genora_sb_key');
    } catch (_e) { /* localStorage tidak tersedia */ }
    if ((!url || !key) && window.GENORA_CONFIG) {
      var c = window.GENORA_CONFIG;
      if (!url && c.SUPABASE_URL && String(c.SUPABASE_URL).indexOf('YOUR-') === -1) url = c.SUPABASE_URL;
      if (!key && c.SUPABASE_ANON_KEY && String(c.SUPABASE_ANON_KEY).indexOf('YOUR-') === -1) key = c.SUPABASE_ANON_KEY;
    }
    var urlOk = url && /^https:\/\/[a-z0-9-]+\.supabase\.co/i.test(url);
    var keyOk = key && key.length > 80 && String(key).indexOf('YOUR-') === -1;
    return { url: url, key: key, ok: !!(urlOk && keyOk) };
  }

  var cfg = resolveConfig();
  var sb = null;
  if (cfg.ok && window.supabase) {
    sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: false } });
  }

  // ==========================================================================
  // Util kecil
  // ==========================================================================
  function $(id) { return document.getElementById(id); }

  /** Escape HTML — WAJIB untuk semua data (judul pesanan, nama file, dsb.)
   *  yang dimasukkan ke innerHTML, agar payload <script>/<img onerror>
   *  dari pemesan tidak dieksekusi di halaman ini. */
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Class CSS aman: hanya izinkan huruf/angka/-/_ (dipakai untuk status dsb.). */
  function safeCls(v) { return String(v || '').replace(/[^a-zA-Z0-9_-]/g, ''); }

  function rupiah(n) {
    return 'Rp ' + Number(n || 0).toLocaleString('id-ID');
  }
  function fmtDateTime(v) {
    if (!v) return '';
    var d = new Date(v);
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' }) +
      ' ' + d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }) + ' WIB';
  }
  function showError(el, msg) {
    el.textContent = msg;
    el.classList.remove('hidden');
  }
  function hideError(el) { el.classList.add('hidden'); }
  function busy(btn, on, label) {
    if (on) {
      btn.dataset.label = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner"></span> ' + (label || 'Memproses…');
    } else {
      btn.disabled = false;
      btn.textContent = btn.dataset.label || label || 'Kirim';
    }
  }

  /** Pesan galat ramah untuk pengunjung publik (jangan paparkan jargon teknis). */
  function friendlyError(ex) {
    var raw = String(ex && (ex.message || ex));
    if (/fetch|NetworkError|network|Failed to fetch/i.test(raw)) {
      return 'Tidak dapat menghubungi server. Periksa koneksi internet Anda, lalu coba lagi.';
    }
    // Pesan validasi dari RPC (mis. anti-spam) sudah berbahasa Indonesia —
    // buang pembungkus JSON bila ada.
    var m = raw.match(/"message"\s*:\s*"([^"]+)"/);
    if (m) return m[1];
    return raw.length > 200 ? 'Terjadi kesalahan. Coba lagi beberapa saat.' : raw;
  }

  // ==========================================================================
  // Render katalog layanan + dropdown
  // ==========================================================================
  function renderKatalog() {
    var grid = $('layanan-grid');
    var select = $('o-layanan');
    if (grid) {
      grid.innerHTML = KATALOG.map(function (k) {
        var harga = k.price > 0 ? rupiah(k.price) : 'Menyesuaikan';
        return '<div class="card-layanan">' +
          '<span class="tag">Produk Digital</span>' +
          '<h3>' + k.label + '</h3>' +
          '<p>' + k.desc + '</p>' +
          '<div class="price">' + harga + (k.price > 0 ? ' <small>/ produk</small>' : '') + '</div>' +
          '<button type="button" class="btn btn-outline" data-type="' + k.type + '">Pilih Layanan Ini</button>' +
          '</div>';
      }).join('');
      grid.querySelectorAll('[data-type]').forEach(function (b) {
        b.addEventListener('click', function () {
          select.value = b.dataset.type;
          $('pesan').scrollIntoView({ behavior: 'smooth' });
          setTimeout(function () { $('o-judul').focus(); }, 400);
        });
      });
    }
    if (select) {
      select.innerHTML = KATALOG.map(function (k) {
        var harga = k.price > 0 ? ' — ' + rupiah(k.price) : '';
        return '<option value="' + k.type + '">' + k.label + harga + '</option>';
      }).join('');
    }
  }

  // ==========================================================================
  // Form pesanan -> RPC rpc_public_order_create
  // ==========================================================================
  function wireOrderForm() {
    var form = $('form-order');
    if (!form || form.dataset.wired) return;
    form.dataset.wired = '1';

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var err = $('order-error');
      hideError(err);

      var nama = $('o-nama').value.trim();
      var email = $('o-email').value.trim();
      var wa = $('o-wa').value.trim();
      var jenis = $('o-layanan').value;
      var judul = $('o-judul').value.trim();
      var brief = $('o-brief').value.trim();

      if (!nama || !email || !judul || !brief) {
        showError(err, 'Lengkapi semua kolom bertanda bintang terlebih dahulu.');
        return;
      }
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email)) {
        showError(err, 'Format email tidak valid. Periksa kembali alamat email Anda.');
        return;
      }
      if (brief.length < 10) {
        showError(err, 'Detail kebutuhan (brief) minimal 10 karakter agar tim AI paham kebutuhan Anda.');
        return;
      }

      var k = KATALOG.find(function (x) { return x.type === jenis; });
      var harga = k ? k.price : 0;

      var btn = $('btn-order');
      busy(btn, true, 'Mengirim pesanan…');
      try {
        var res = await sb.rpc('rpc_public_order_create', {
          p_nama: nama, p_email: email, p_wa: wa || null,
          p_jenis: jenis, p_judul: judul, p_brief: brief,
          p_jumlah: 1, p_harga: harga
        });
        if (res.error) throw res.error;
        var d = res.data || {};
        form.classList.add('hidden');
        $('order-success').classList.remove('hidden');
        $('success-number').textContent = d.order_number || '—';
        $('order-success').scrollIntoView({ behavior: 'smooth', block: 'center' });
      } catch (ex) {
        showError(err, friendlyError(ex));
        window.scrollTo({ top: form.getBoundingClientRect().top + window.scrollY - 90, behavior: 'smooth' });
      } finally {
        busy(btn, false, 'Kirim Pesanan');
      }
    });

    var copyBtn = $('btn-copy-number');
    if (copyBtn) {
      copyBtn.addEventListener('click', async function () {
        var t = $('success-number').textContent;
        try {
          await navigator.clipboard.writeText(t);
          copyBtn.textContent = 'Tersalin';
          setTimeout(function () { copyBtn.textContent = 'Salin Nomor'; }, 1600);
        } catch (_e) { /* clipboard ditolak browser */ }
      });
    }
  }

  // ==========================================================================
  // Form lacak -> RPC rpc_track_order + unduh via Edge Function public-download
  // ==========================================================================
  function stageRow(s) {
    var st = STATUS_STAGE[s.status] || s.status;
    var time = [];
    if (s.started_at) time.push('mulai ' + fmtDateTime(s.started_at));
    if (s.completed_at) time.push('selesai ' + fmtDateTime(s.completed_at));
    return '<div class="tl-row ' + safeCls(s.status) + '">' +
      '<div class="tl-num">' + esc(s.sequence) + '</div>' +
      '<div class="tl-main">' +
        '<div><span class="tl-label">' + esc(s.label) + '</span>' +
        '<span class="tl-status st-' + safeCls(s.status) + '">' + esc(st) + '</span></div>' +
        (time.length ? '<div class="tl-time">' + time.join(' · ') + '</div>' : '') +
      '</div></div>';
  }

  function fmtSize(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  async function unduhFile(orderNumber, email, path, btn) {
    busy(btn, true, 'Menyiapkan tautan…');
    try {
      var res = await fetch(cfg.url.replace(/\/+$/, '') + '/functions/v1/public-download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': cfg.key,
          'Authorization': 'Bearer ' + cfg.key
        },
        body: JSON.stringify({ order_number: orderNumber, email: email, path: path })
      });
      var json = await res.json();
      if (!json.ok) throw new Error(json.error || 'Gagal menyiapkan tautan unduhan.');
      window.open(json.data.url, '_blank');
    } catch (ex) {
      alert(String(ex && (ex.message || ex)));
    } finally {
      busy(btn, false, 'Unduh File');
    }
  }

  function renderTrack(d) {
    var box = $('track-result');
    $('tr-number').textContent = d.order_number;
    var chip = $('tr-status');
    chip.textContent = d.status_label;
    chip.className = 'chip ' + (STATUS_ORDER_CLS[d.status] || 'st-pending');
    $('tr-meta').innerHTML =
      '<span><strong>' + esc(d.product_title) + '</strong></span>' +
      '<span>·</span><span>' + esc(d.quantity) + ' produk</span>' +
      '<span>·</span><span>' + rupiah(d.agreed_price) + '</span>' +
      '<span>·</span><span>masuk ' + fmtDateTime(d.created_at) + '</span>';

    $('tr-timeline').innerHTML = (d.stages || []).map(stageRow).join('');

    // Paket serah terima (hanya bila ada file ready)
    var del = $('tr-deliveries');
    var allFiles = [];
    (d.deliveries || []).forEach(function (paket) {
      (paket.files || []).forEach(function (f) {
        allFiles.push({ path: f.path, name: f.name || (f.path || '').split('/').pop(), size: f.size, note: paket.note, at: paket.delivered_at });
      });
    });
    if (d.status === 'completed' && allFiles.length) {
      del.innerHTML = '<div class="dlv-card"><h4>Produk Anda Siap Diunduh</h4>' +
        '<div class="muted">Tautan unduhan berlaku 7 hari sejak dibuka. Simpan file Anda dengan aman.</div>' +
        allFiles.map(function (f, i) {
          return '<div class="file-row"><div><span class="file-name">' + esc(f.name) + '</span>' +
            '<span class="file-size">' + fmtSize(f.size) + '</span></div>' +
            '<button type="button" class="btn btn-primary" data-dl="' + i + '">Unduh File</button></div>';
        }).join('') + '</div>';
      del.classList.remove('hidden');
      del.querySelectorAll('[data-dl]').forEach(function (b) {
        b.addEventListener('click', function () {
          var f = allFiles[Number(b.dataset.dl)];
          unduhFile(d.order_number, $('t-email').value.trim(), f.path, b);
        });
      });
    } else if (d.status === 'completed') {
      del.innerHTML = '<div class="dlv-card"><h4>Pesanan Selesai</h4>' +
        '<div class="muted">Paket file sedang disiapkan. Muat ulang halaman ini beberapa saat lagi.</div></div>';
      del.classList.remove('hidden');
    } else {
      del.classList.add('hidden');
      del.innerHTML = '';
    }

    box.classList.remove('hidden');
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function wireTrackForm() {
    var form = $('form-track');
    if (!form || form.dataset.wired) return;
    form.dataset.wired = '1';

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var err = $('track-error');
      hideError(err);
      var num = $('t-number').value.trim();
      var email = $('t-email').value.trim();
      if (!num || !email) {
        showError(err, 'Isi nomor pesanan dan email pemesan.');
        return;
      }
      var btn = $('btn-track');
      busy(btn, true, 'Mencari pesanan…');
      try {
        var res = await sb.rpc('rpc_track_order', { p_order_number: num, p_email: email });
        if (res.error) throw res.error;
        var d = res.data || {};
        if (!d.found) {
          showError(err, d.message || 'Pesanan tidak ditemukan. Periksa nomor pesanan dan email Anda.');
          return;
        }
        renderTrack(d);
      } catch (ex) {
        showError(err, friendlyError(ex));
      } finally {
        busy(btn, false, 'Cari Pesanan');
      }
    });
  }

  // ==========================================================================
  // Prefill dari URL (?order=ORD-...&email=...) — praktis untuk dukungan
  // ==========================================================================
  function prefillFromUrl() {
    try {
      var q = new URLSearchParams(location.search);
      if (q.get('order')) $('t-number').value = q.get('order');
      if (q.get('email')) $('t-email').value = q.get('email');
      if ((q.get('order') || q.get('email')) && sb) {
        $('lacak').scrollIntoView({ behavior: 'smooth' });
      }
    } catch (_e) { /* abaikan */ }
  }

  // ==========================================================================
  // Identitas perusahaan dari database (migrasi 015) — logo, nama, kontak.
  // Dipanggil hanya bila backend terhubung; gagal = diam (tampilkan bawaan).
  // ==========================================================================
  async function applySiteIdentity() {
    if (!sb) return;
    try {
      var res = await sb.rpc('rpc_public_site_identity');
      if (res && res.error) return;
      var d = (res && res.data) || null;
      if (!d) return;
      var name = String(d.company_name || '').trim();
      var mark = $('pub-brand-mark');
      var nameEl = $('pub-brand-name');
      var foot = $('pub-foot-name');

      if (d.logo_url && mark) {
        mark.innerHTML = '<img src="' + esc(d.logo_url) + '" alt="Logo perusahaan" style="width:100%;height:100%;object-fit:contain;border-radius:inherit;display:block" />';
      }
      if (name) {
        if (nameEl) nameEl.textContent = name;
        if (foot) foot.textContent = '\u00A9 2026 ' + name + ' — Diproduksi otomatis oleh tim AI';
        document.title = name + ' — Produksi Digital Otomatis oleh Tim AI';
      }
      var fc = $('pub-foot-contact');
      if (fc) {
        var links = [];
        if (d.website) {
          var w = String(d.website);
          if (!/^https?:\/\//i.test(w)) w = 'https://' + w;
          links.push('<a href="' + esc(w) + '" target="_blank" rel="noopener">' + esc(String(d.website)) + '</a>');
        }
        if (d.whatsapp) links.push('<a href="https://wa.me/' + esc(String(d.whatsapp).replace(/[^0-9]/g, '')) + '" target="_blank" rel="noopener">WhatsApp</a>');
        if (d.email) links.push('<a href="mailto:' + esc(String(d.email)) + '">' + esc(String(d.email)) + '</a>');
        if (d.phone) links.push(esc(String(d.phone)));
        fc.innerHTML = links.join(' &nbsp;·&nbsp; ');
      }
    } catch (_e) { /* identitas opsional — biarkan tampilan bawaan */ }
  }

  // ==========================================================================
  // Boot
  // ==========================================================================
  function boot() {
    renderKatalog();
    wireOrderForm();
    wireTrackForm();

    if (!sb) {
      // Backend belum terhubung: tampilkan banner & matikan form pesanan/lacak.
      $('config-banner').classList.remove('hidden');
      var disable = function (id) { var el = $(id); if (el) el.disabled = true; };
      disable('btn-order'); disable('btn-track');
      return;
    }
    applySiteIdentity();
    prefillFromUrl();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
