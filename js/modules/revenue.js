// GENORA DIGITAL — Modul: Revenue Dashboard (domain komersial)
// Semua angka dari rpc_revenue_stats() (migrasi 010) — pendapatan nyata dari
// tabel payments, bukan estimasi. Piutang = invoice terkirim belum lunas.
import { rpc } from '../core/api.js';
import { pageHeader, stateBox, loadingBlock } from '../lib/ui.js';
import { escapeHtml, fmtNumber, fmtRupiah, fmtDate, truncate, badge, INVOICE_STATUS } from '../lib/utils.js';
import { icon } from '../lib/icons.js';
import { barChart, doughnutChart, PALETTE } from '../lib/charts.js';

const PRODUCT_TYPE = {
  ebook: 'E-book', article_pack: 'Paket Artikel', design_pack: 'Paket Desain',
  online_course: 'Kursus Online', template_pack: 'Paket Template', other: 'Lainnya',
};

function statCard(iconName, color, value, label, sub) {
  return `
    <div class="stat-card">
      <div class="stat-ico" style="background:${color}">${icon(iconName)}</div>
      <div class="stat-body">
        <div class="stat-label">${escapeHtml(label)}</div>
        <div class="stat-value">${escapeHtml(String(value))}</div>
        <div class="stat-hint">${escapeHtml(sub ?? '')}</div>
      </div>
    </div>`;
}

export async function render(root) {
  root.innerHTML = loadingBlock('Memuat statistik pendapatan…');
  let st = null;
  let err = null;
  try { st = await rpc('rpc_revenue_stats'); } catch (e) { err = e; }
  if (typeof st === 'string') { try { st = JSON.parse(st); } catch { /* biarkan */ } }
  if (err || !st) {
    root.innerHTML = stateBox(
      'RPC rpc_revenue_stats belum tersedia. Jalankan migrasi 010_commercial_domain.sql di Supabase SQL Editor untuk mengaktifkan pendapatan, invoice, dan klien.',
      'Migrasi 010 belum dijalankan', 'alert');
    return;
  }

  const delta = Number(st.revenue_prev ?? 0) > 0
    ? Math.round(((Number(st.revenue_month ?? 0) - Number(st.revenue_prev ?? 0)) / Number(st.revenue_prev)) * 100)
    : null;
  const deltaTxt = delta === null
    ? 'belum ada pembanding bulan lalu'
    : `${delta >= 0 ? '▲' : '▼'} ${Math.abs(delta)}% vs bulan lalu`;

  const byType = st.by_product_type ?? {};
  const typeEntries = Object.entries(byType).filter(([, v]) => Number(v) > 0);
  const monthly = st.monthly ?? [];
  const topClients = st.top_clients ?? [];
  const recent = st.recent_payments ?? [];
  const byStatus = st.invoices_by_status ?? {};
  const maxPaid = Math.max(1, ...topClients.map((c) => Number(c.paid ?? 0)));

  root.innerHTML = `
    ${pageHeader('Revenue Dashboard',
      'Pendapatan nyata perusahaan dari pembayaran yang tercatat — terhubung langsung dengan invoice otomatis dari pipeline produksi.',
      `<a class="btn btn-outline" href="#/invoices">${icon('invoice')} Kelola Invoice</a>
       <a class="btn btn-primary" href="#/clients">${icon('users')} Data Klien</a>`)}
    <div class="grid grid-stats">
      ${statCard('wallet', PALETTE.purple, fmtRupiah(st.revenue_total ?? 0), 'Pendapatan Total', `${fmtNumber(st.payments_count ?? 0)} pembayaran diterima`)}
      ${statCard('trend', PALETTE.green, fmtRupiah(st.revenue_month ?? 0), 'Bulan Ini', deltaTxt)}
      ${statCard('invoice', PALETTE.orange, fmtRupiah(st.outstanding ?? 0), 'Piutang Belum Lunas', `${fmtNumber((byStatus.sent ?? 0) + (byStatus.partial ?? 0) + (byStatus.overdue ?? 0))} invoice menunggu pembayaran`)}
      ${statCard('alert', (st.overdue_count ?? 0) ? PALETTE.red : PALETTE.gray, fmtNumber(st.overdue_count ?? 0), 'Invoice Jatuh Tempo', (st.overdue_count ?? 0) ? `nilai ${fmtRupiah(st.overdue_amount ?? 0)} — tindak lanjuti` : 'semua tagihan tepat waktu')}
      ${statCard('users', PALETTE.blue, fmtNumber(st.clients_active ?? 0), 'Klien Aktif', `dari ${fmtNumber(st.clients_total ?? 0)} klien terdaftar`)}
    </div>

    <div class="grid grid-cols-2 mt">
      <div class="card">
        <div class="card-title">Tren Pendapatan — 12 Bulan Terakhir</div>
        <div class="card-sub">Total pembayaran diterima per bulan (Rp)</div>
        <div class="chart-box"><canvas id="chart-revenue-month"></canvas></div>
      </div>
      <div class="card">
        <div class="card-title">Pendapatan per Tipe Produk</div>
        <div class="card-sub">Distribusi pendapatan dari katalog produk digital</div>
        <div class="chart-box"><canvas id="chart-revenue-type"></canvas></div>
      </div>
    </div>

    <div class="grid grid-cols-2 mt">
      <div class="card">
        <div class="card-title">Top Klien</div>
        <div class="card-sub">Klien paling bernilai berdasarkan pembayaran tercatat</div>
        ${topClients.length ? `<div class="stack mt">${topClients.slice(0, 6).map((c) => `
          <div>
            <div class="flex-between" style="font-size:13px">
              <span style="min-width:0">${icon('users', '', 14)} <strong>${escapeHtml(truncate(c.name, 30))}</strong>
                <span class="muted small">· ${fmtNumber(c.orders ?? 0)} pesanan</span></span>
              <strong>${escapeHtml(fmtRupiah(c.paid ?? 0))}</strong>
            </div>
            <div class="progress-track" style="height:6px;margin-top:4px">
              <div class="progress-fill" style="width:${Math.round((Number(c.paid ?? 0) / maxPaid) * 100)}%;background:${PALETTE.blue}"></div>
            </div>
          </div>`).join('')}</div>`
        : stateBox('Belum ada pembayaran tercatat. Setiap pembayaran yang Anda catat di halaman Invoice langsung menambah grafik di sini.', 'Belum ada data klien', 'users')}
      </div>
      <div class="card">
        <div class="card-title">Pembayaran Terbaru</div>
        <div class="card-sub">8 pembayaran terakhir yang diterima perusahaan</div>
        ${recent.length ? `<div class="table-wrap mt"><table class="data-table">
          <thead><tr><th>Nomor</th><th>Klien</th><th>Nilai</th><th>Tanggal</th></tr></thead>
          <tbody>${recent.map((p) => `
            <tr style="cursor:pointer" onclick="location.hash='#/invoices'">
              <td><code class="inline">${escapeHtml(p.payment_number ?? '—')}</code>
                <div class="muted small">${escapeHtml(p.invoice_number ?? '')}</div></td>
              <td class="t-main">${escapeHtml(truncate(p.client_name ?? '—', 30))}</td>
              <td><strong>${escapeHtml(fmtRupiah(p.amount))}</strong>
                <div class="muted small">${escapeHtml(p.method ?? '')}</div></td>
              <td class="muted small">${fmtDate(p.paid_at)}</td>
            </tr>`).join('')}</tbody></table></div>`
        : stateBox('Belum ada pembayaran. Catat pembayaran pertama di halaman Invoice (tombol "Catat Pembayaran").', 'Belum ada pendapatan', 'wallet')}
      </div>
    </div>

    <div class="card mt">
      <div class="card-title">Ringkasan Invoice per Status</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap" class="mt">
        ${Object.entries(INVOICE_STATUS).map(([k, d]) => `
          <span class="badge ${d.cls}" style="font-size:12.5px;padding:6px 10px">${escapeHtml(d.label)}: <strong>${fmtNumber(byStatus[k] ?? 0)}</strong></span>`).join('')}
        <span class="badge b-navy" style="font-size:12.5px;padding:6px 10px">Total: <strong>${fmtNumber(st.invoices_total ?? 0)}</strong></span>
      </div>
    </div>`;

  // Grafik (Chart.js dari CDN — aman bila offline: makeChart mengembalikan null)
  if (monthly.length) {
    barChart('chart-revenue-month', monthly.map((m) => m.label ?? m.month), [{
      label: 'Pendapatan (Rp)',
      data: monthly.map((m) => Number(m.revenue ?? 0)),
      color: PALETTE.purple,
    }], {});
  }
  if (typeEntries.length) {
    doughnutChart('chart-revenue-type',
      typeEntries.map(([t]) => PRODUCT_TYPE[t] ?? t),
      typeEntries.map(([, v]) => Number(v)));
  }
}
