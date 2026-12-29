// GENORA DIGITAL — Modul: Web Publik (monitoring situs pemesanan publik)
// ----------------------------------------------------------------------------
// Satu halaman untuk mengawakili situs publik (publik.html) langsung dari
// aplikasi:
//   1. AKSES   : tautan situs publik — buka di tab baru / salin untuk dibagikan.
//   2. MONITOR : statistik pesanan masuk lewat web (source='website',
//                dibuat migration 014), feed pesanan terbaru, dan tabel
//                lengkap dengan pencarian + filter status.
// Halaman ikut menyegarkan diri lewat realtime (migration 011): setiap pesanan
// baru dari situs langsung muncul + toast "Pesanan Baru dari Web".
import { dbList } from '../core/api.js';
import { pageHeader, dataTable, stateBox, loadingBlock, toast } from '../lib/ui.js';
import { escapeHtml, fmtDateTime, fmtNumber, fmtRupiah, sanitizeSearch, timeAgo, truncate, badge } from '../lib/utils.js';
import { icon } from '../lib/icons.js';

const ORDER_STATUS = {
  received: { label: 'Pesanan Masuk', cls: 'b-gray' },
  in_production: { label: 'Produksi', cls: 'b-blue' },
  in_qa: { label: 'QA', cls: 'b-purple' },
  awaiting_approval: { label: 'Menunggu Persetujuan', cls: 'b-orange' },
  in_launch: { label: 'Publikasi', cls: 'b-navy' },
  in_marketing: { label: 'Pemasaran', cls: 'b-orange' },
  fulfillment: { label: 'Serah Terima', cls: 'b-blue' },
  completed: { label: 'Selesai', cls: 'b-green' },
  cancelled: { label: 'Dibatalkan', cls: 'b-red' },
};

const PRODUCT_TYPE = {
  ebook: 'E-book', article_pack: 'Paket Artikel', design_pack: 'Paket Desain',
  online_course: 'Kelas Online', template_pack: 'Paket Template', other: 'Lainnya',
};

/** URL absolut situs publik — benar untuk file://, subpath GitHub Pages, Vercel. */
function publicSiteUrl() {
  try { return new URL('publik.html', document.baseURI).href; }
  catch { return 'publik.html'; }
}

export async function render(root) {
  const siteUrl = publicSiteUrl();

  root.innerHTML = `
    ${pageHeader('Web Publik',
      'Akses & pantau situs pemesanan publik Anda (publik.html) — pesanan masuk langsung dari web tampil di sini secara real-time.',
      `<a class="btn btn-primary" id="btn-open-site" href="publik.html" target="_blank" rel="noopener">${icon('external')} Buka Situs Publik</a>`)}
    <div id="wm-body">${loadingBlock('Memuat data pesanan web…')}</div>`;

  document.getElementById('btn-open-site')?.addEventListener('click', (e) => {
    // biarkan <a target=_blank> bekerja; hanya cegah bila file:// gagal
    if (location.protocol === 'file:') { e.preventDefault(); window.open(siteUrl, '_blank'); }
  });

  const body = document.getElementById('wm-body');

  // ---- Ambil seluruh pesanan web (untuk statistik + feed) ----
  let rows = [];
  let loadErr = null;
  try {
    rows = (await dbList('sales_orders', {
      select: 'id, order_number, customer_name, customer_email, product_title, product_type, agreed_price, currency, status, source, created_at',
      eq: { source: 'website' },
      order: ['created_at', false],
      limit: 500,
    })).rows;
  } catch (err) {
    loadErr = err;
  }

  if (loadErr) {
    const hint = /PGRST|relation|does not exist|permission|denied|insecure/i.test(String(loadErr.message ?? loadErr))
      ? 'Tabel pesanan belum tersedia — pastikan <strong>migrasi 006</strong> (pesanan) dan <strong>014</strong> (pemesanan publik) sudah dijalankan di Supabase SQL Editor.'
      : String(loadErr.message ?? loadErr);
    body.innerHTML = `<div class="card">${stateBox(hint, 'Gagal memuat pesanan web', 'alert')}</div>`;
    return;
  }

  // ---- Statistik ----
  const total = rows.length;
  const active = rows.filter((r) => !['completed', 'cancelled'].includes(r.status)).length;
  const done = rows.filter((r) => r.status === 'completed').length;
  const cancelled = rows.filter((r) => r.status === 'cancelled').length;
  const doneRevenue = rows.filter((r) => r.status === 'completed')
    .reduce((s, r) => s + Number(r.agreed_price ?? 0), 0);
  const todayCount = rows.filter((r) => new Date(r.created_at).toDateString() === new Date().toDateString()).length;

  const stat = (ico, color, value, label, sub) => `
    <div class="card stat-mini" style="border-top:3px solid ${color}">
      <div style="display:flex;gap:10px;align-items:center">
        <span class="stat-ico" style="color:${color}">${icon(ico)}</span>
        <div>
          <div style="font-size:22px;font-weight:800">${value}</div>
          <div class="muted small" style="margin-top:2px">${label}</div>
        </div>
      </div>
      <div class="muted small" style="margin-top:8px">${sub}</div>
    </div>`;

  // ---- Feed pesanan terbaru ----
  const feedHtml = rows.length ? rows.slice(0, 8).map((r) => `
    <div class="flex-between" style="background:var(--surface);border-radius:8px;padding:9px 12px">
      <div style="min-width:0">
        <div style="font-size:13px;font-weight:600">${escapeHtml(truncate(r.product_title, 48))}</div>
        <div class="muted small"><code class="inline">${escapeHtml(r.order_number)}</code> · ${escapeHtml(r.customer_name)} · ${timeAgo(r.created_at)}</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex:none">
        <span class="small">${escapeHtml(fmtRupiah(r.agreed_price))}</span>
        ${badge(ORDER_STATUS, r.status)}
      </div>
    </div>`).join('')
    : '<p class="muted small">Belum ada pesanan dari web. Bagikan tautan situs publik Anda untuk mulai menerima pesanan.</p>';

  // ---- Render utama ----
  body.innerHTML = `
    <div class="card">
      <div class="flex-between" style="flex-wrap:wrap;gap:12px">
        <div>
          <div class="card-title">Tautan Situs Publik Anda</div>
          <div class="card-sub" style="margin-bottom:0">Bagikan tautan ini ke pelanggan — mereka bisa memesan &amp; melacak pesanan tanpa akun.</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <code class="inline" id="wm-site-url" style="font-size:12.5px;max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(siteUrl)}</code>
          <button class="btn btn-xs btn-outline" id="btn-copy-site">${icon('file')} Salin Tautan</button>
        </div>
      </div>
    </div>

    <div class="grid grid-cols-2 mt">
      ${stat('zap', 'var(--orange-500)', fmtNumber(total), 'Pesanan dari Web', `${todayCount} masuk hari ini`)}
      ${stat('clock', 'var(--blue-600)', fmtNumber(active), 'Sedang Berjalan', `dalam pipeline 9 tahap`)}
      ${stat('check', 'var(--success)', fmtNumber(done), 'Selesai', `${cancelled} dibatalkan`)}
      ${stat('wallet', 'var(--purple)', fmtRupiah(doneRevenue), 'Nilai Pesanan Selesai', 'nilai agreed_price pesanan web yang selesai')}
    </div>

    <div class="card mt">
      <div class="flex-between">
        <div>
          <div class="card-title">Pesanan Masuk Terbaru</div>
          <div class="card-sub" style="margin-bottom:0">Diperbarui otomatis — pesanan baru dari situs langsung muncul di sini.</div>
        </div>
        <span class="chip chip-live"><span class="live-dot"></span>LIVE</span>
      </div>
      <div class="stack mt">${feedHtml}</div>
    </div>

    <div class="card mt">
      <div class="card-title">Semua Pesanan Web</div>
      <div class="card-sub">Klik baris untuk membuka detail pesanan di Order &amp; Production Pipeline.</div>
      <div id="wm-table" class="mt"></div>
    </div>`;

  document.getElementById('btn-copy-site')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(siteUrl);
      toast('Tautan tersalin', 'Bagikan ke pelanggan Anda via WhatsApp, email, atau media sosial.', 'success');
    } catch {
      // clipboard ditolak (mis. file:// / izin browser) — tampilkan untuk disalin manual
      const el = document.getElementById('wm-site-url');
      const r = document.createRange();
      r.selectNodeContents(el);
      const sel = getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
      toast('Clipboard ditolak', 'Tautan telah diseleksi — salin manual dengan Ctrl/Cmd+C.', 'warning');
    }
  });

  // ---- Tabel lengkap (paginasi + pencarian + filter status) ----
  dataTable(document.getElementById('wm-table'), {
    columns: [
      { key: 'order_number', label: 'Nomor', render: (r) => `<code class="inline">${escapeHtml(r.order_number)}</code>
        <div class="muted small">${fmtDateTime(r.created_at)}</div>` },
      { key: 'customer_name', label: 'Pelanggan', tdClass: 't-main', render: (r) => `
        <div style="font-weight:600">${escapeHtml(r.customer_name)}</div>
        <div class="muted small">${escapeHtml(r.customer_email ?? '—')}</div>` },
      { key: 'product_title', label: 'Produk', render: (r) => `
        <div>${escapeHtml(truncate(r.product_title, 46))}</div>
        <div class="muted small">${escapeHtml(PRODUCT_TYPE[r.product_type] ?? r.product_type ?? '—')}</div>` },
      { key: 'agreed_price', label: 'Nilai', render: (r) => `<strong>${escapeHtml(fmtRupiah(r.agreed_price))}</strong>
        <div class="muted small">${escapeHtml(r.currency ?? 'IDR')}</div>` },
      { key: 'status', label: 'Status', render: (r) => badge(ORDER_STATUS, r.status) },
    ],
    searchPlaceholder: 'Cari nomor pesanan / pelanggan / produk…',
    emptyMessage: 'Belum ada pesanan dari web. Bagikan tautan situs publik di atas untuk mulai menerima pesanan.',
    emptyIcon: 'external',
    pageSize: 10,
    filters: [
      { key: 'status', label: 'Status', options: Object.entries(ORDER_STATUS).map(([v, d]) => ({ value: v, label: d.label })) },
    ],
    rowActions: (r) => `<a class="btn btn-xs btn-outline" href="#/orders/${r.id}">${icon('eye')} Detail</a>`,
    onRowClick: (r) => { location.hash = `#/orders/${r.id}`; },
    fetchData: async ({ page, pageSize, search, filters }) => {
      const q = {
        select: 'id, order_number, customer_name, customer_email, product_title, product_type, agreed_price, currency, status, created_at',
        eq: { source: 'website' },
        count: true, order: ['created_at', false], limit: pageSize, offset: (page - 1) * pageSize,
      };
      if (filters.status) q.eq = { source: 'website', status: filters.status };
      if (search) {
        const t = sanitizeSearch(search);
        if (t) q.or = [`order_number.ilike.%${t}%`, `customer_name.ilike.%${t}%`, `product_title.ilike.%${t}%`, `customer_email.ilike.%${t}%`].join(',');
      }
      return dbList('sales_orders', q);
    },
  });
}
