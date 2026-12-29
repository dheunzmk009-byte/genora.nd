// GENORA DIGITAL — Modul: Invoice Management (domain komersial)
// Invoice DIBUAT OTOMATIS oleh database (migrasi 010) saat pesanan selesai:
// jumlah = harga kesepakatan x jumlah, jatuh tempo +14 hari, status "sent".
// Di sini Owner/Admin mencatat pembayaran -> status tersinkron otomatis dan
// pendapatan mengalir ke Revenue Dashboard.
import { dbList, dbInsert, dbUpdate, rpc } from '../core/api.js';
import { store } from '../core/store.js';
import { can } from '../core/rbac.js';
import { pageHeader, modal, toast, stateBox, loadingBlock, dataTable, confirmDialog } from '../lib/ui.js';
import { escapeHtml, fmtDate, fmtDateTime, fmtNumber, fmtRupiah, truncate, badge, INVOICE_STATUS, PAYMENT_METHOD, sanitizeSearch } from '../lib/utils.js';
import { icon } from '../lib/icons.js';

function canManage(role) { return can.financeManage(role); }
function canRecord(role) { return can.financeRecordPayment(role); }

export async function render(root, params = {}) {
  if (params.id) return renderInvoicePage(root, params.id);

  const role = store.profile?.role;
  const manage = canManage(role);
  const record = canRecord(role);

  root.innerHTML = `
    ${pageHeader('Invoice Management',
      'Tagihan dibuat otomatis ketika pesanan selesai diproduksi. Catat pembayaran yang masuk — status lunas dan pendapatan terhitung sendiri.',
      `${manage ? `<button class="btn btn-outline" id="btn-backfill" title="Daftarkan klien & buat invoice untuk pesanan lama sebelum migrasi 010">${icon('refresh')} Pulihkan Data Lama</button>` : ''}
       ${record ? `<button class="btn btn-primary" id="btn-pay-quick">${icon('wallet')} Catat Pembayaran</button>` : ''}`)}
    <div id="inv-stats" class="mb">${loadingBlock('Memuat ringkasan invoice…')}</div>
    <div class="card">
      <div class="card-title">Daftar Invoice</div>
      <div class="card-sub">Klik baris untuk membuka detail & riwayat pembayaran</div>
      <div id="invoices-table" class="mt"></div>
    </div>`;

  document.getElementById('btn-backfill')?.addEventListener('click', () => runBackfill(root));
  document.getElementById('btn-pay-quick')?.addEventListener('click', () => openInvoicePicker());
  loadStats(document.getElementById('inv-stats'));
  loadTable(document.getElementById('invoices-table'));
}

async function loadStats(el) {
  let st = null;
  let err = null;
  try { st = await rpc('rpc_revenue_stats'); } catch (e) { err = e; }
  if (!el.isConnected) return;
  if (err || !st) {
    el.innerHTML = `<div class="card">${stateBox(
      'Tabel invoice/payment belum tersedia. Jalankan migrasi 010_commercial_domain.sql di Supabase SQL Editor untuk mengaktifkan invoice otomatis dan pencatatan pendapatan.',
      'Migrasi 010 belum dijalankan', 'alert')}</div>`;
    return;
  }
  const byStatus = st.invoices_by_status ?? {};
  const chip = (label, value, cls = 'b-gray') =>
    `<span class="badge ${cls}" style="font-size:12.5px;padding:6px 10px">${escapeHtml(label)}: <strong>${value ?? 0}</strong></span>`;
  el.innerHTML = `<div class="card">
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      ${chip('Total invoice', fmtNumber(st.invoices_total), 'b-navy')}
      ${chip('Lunas', fmtNumber(byStatus.paid ?? 0), 'b-green')}
      ${chip('Sebagian', fmtNumber(byStatus.partial ?? 0), 'b-orange')}
      ${chip('Jatuh tempo', fmtNumber(st.overdue_count ?? 0), (st.overdue_count ?? 0) ? 'b-red' : 'b-gray')}
      ${chip('Piutang', fmtRupiah(st.outstanding ?? 0), (st.outstanding ?? 0) ? 'b-orange' : 'b-gray')}
      ${chip('Sudah diterima', fmtRupiah(st.revenue_total ?? 0), 'b-purple')}
    </div>
    ${st.overdue_count ? `<div class="form-alert warn mt" style="margin-bottom:0">Ada <strong>${fmtNumber(st.overdue_count)}</strong> invoice melewati jatuh tempo (${fmtRupiah(st.overdue_amount ?? 0)}). Hubungi klien dan catat pembayaran agar tidak tertinggal.</div>` : ''}
  </div>`;
}

async function loadTable(el) {
  const role = store.profile?.role;
  dataTable(el, {
    columns: [
      { key: 'invoice_number', label: 'Nomor', render: (r) => `<code class="inline">${escapeHtml(r.invoice_number)}</code>
        <div class="muted small">Terbit ${fmtDate(r.issued_at)}</div>` },
      { key: 'client_name', label: 'Klien', tdClass: 't-main', render: (r) => `
        <div style="font-weight:600">${escapeHtml(r.client_name)}</div>
        <div class="muted small">${escapeHtml(truncate(r.description ?? '—', 44))}</div>` },
      { key: 'amount', label: 'Nilai', render: (r) => `
        <div class="small" style="font-weight:600">${escapeHtml(fmtRupiah(r.amount))}</div>
        <div class="muted small">${escapeHtml(r.currency ?? 'IDR')}</div>` },
      { key: 'due_at', label: 'Jatuh Tempo', render: (r) => {
        const overdue = r.status === 'overdue' || (['sent', 'partial'].includes(r.status) && r.due_at && new Date(r.due_at) < new Date());
        const style = overdue ? ' style="color:var(--danger);font-weight:600"' : '';
        return `<span class="small"${style}>${fmtDate(r.due_at)}</span>`;
      } },
      { key: 'status', label: 'Status', render: (r) => badge(INVOICE_STATUS, r.status) },
    ],
    searchPlaceholder: 'Cari nomor invoice / klien…',
    emptyMessage: 'Belum ada invoice. Invoice pertama akan muncul otomatis saat pesanan pertama Anda selesai diproduksi (tahap 9).',
    emptyIcon: 'invoice',
    pageSize: 10,
    filters: [
      { key: 'status', label: 'Status', options: Object.entries(INVOICE_STATUS).map(([v, d]) => ({ value: v, label: d.label })) },
    ],
    rowActions: (r) => `<a class="btn btn-xs btn-outline" href="#/invoices/${r.id}">${icon('eye')} Detail</a>
      ${canRecord(role) && ['sent', 'partial', 'overdue', 'draft'].includes(r.status)
        ? `<button class="btn btn-xs btn-primary" data-pay="${r.id}" data-amount="${Number(r.amount ?? 0)}" data-client="${escapeHtml(r.client_name)}">${icon('wallet')} Bayar</button>` : ''}`,
    onRowClick: (r) => { location.hash = `#/invoices/${r.id}`; },
    fetchData: async ({ page, pageSize, search, filters }) => {
      const q = { count: true, order: ['issued_at', false], limit: pageSize, offset: (page - 1) * pageSize };
      if (filters.status) q.eq = { status: filters.status };
      if (search) { const t = sanitizeSearch(search); if (t) q.or = [`invoice_number.ilike.%${t}%`, `client_name.ilike.%${t}%`, `description.ilike.%${t}%`].join(','); }
      return dbList('invoices', q);
    },
  });

  // Pasang listener KLIK SEKALI saja per elemen: loadTable() dipanggil ulang
  // setelah catat pembayaran/backfill, dan listener ganda membuka N modal
  // pembayaran bertumpuk untuk invoice yang sama (risiko pembayaran ganda).
  if (el.dataset.wired !== '1') {
    el.dataset.wired = '1';
    el.addEventListener('click', (e) => {
      const btnPay = e.target.closest('[data-pay]');
      if (btnPay) openPaymentModal({
        id: btnPay.dataset.pay,
        amount: Number(btnPay.dataset.amount || 0),
        client_name: btnPay.dataset.client,
      }, () => {
        loadTable(document.getElementById('invoices-table'));
        loadStats(document.getElementById('inv-stats'));
      });
    });
  }
}

// ---------------------------------------------------------------------------
// HALAMAN DETAIL INVOICE: ringkasan + pembayaran + aksi
// ---------------------------------------------------------------------------
export async function renderInvoicePage(root, invoiceId) {
  root.innerHTML = loadingBlock('Memuat detail invoice…');
  let inv = null;
  let err = null;
  try {
    inv = (await dbList('invoices', {
      select: '*, sales_orders(id, order_number, product_title, status), clients(id, client_code, name, company, email, phone)',
      eq: { id: invoiceId }, limit: 1,
    })).rows[0];
    if (!inv) err = new Error('Invoice tidak ditemukan atau akses ditolak.');
  } catch (e) { err = e; }
  if (!err && inv) {
    try {
      inv.payment_list = (await dbList('payments', {
        eq: { invoice_id: invoiceId }, order: ['paid_at', false], limit: 20,
      })).rows;
      inv.paid_total = inv.payment_list.reduce((s, p) => s + Number(p.amount ?? 0), 0);
    } catch { inv.payment_list = []; inv.paid_total = 0; }
  }
  if (err || !inv) {
    root.innerHTML = `<a class="btn btn-outline mb" href="#/invoices">${icon('arrowRight')} Kembali</a>` +
      stateBox(String(err?.message ?? err), 'Gagal memuat invoice', 'alert');
    return;
  }

  const role = store.profile?.role;
  const record = canRecord(role);
  const manage = canManage(role);
  const remaining = Math.max(0, Number(inv.amount ?? 0) - Number(inv.paid_total ?? 0));
  // Embed to-one (FK di sisi invoices) dikembalikan PostgREST sbg OBJEK,
  // bukan array — dukung keduanya agar link pesanan/klien selalu tampil.
  const first = (x) => (Array.isArray(x) ? x[0] : x) ?? null;
  const order = first(inv.sales_orders);
  const client = first(inv.clients);
  const paidPct = inv.amount > 0 ? Math.min(100, Math.round((inv.paid_total / inv.amount) * 100)) : 0;

  root.innerHTML = `
    ${pageHeader(`Invoice ${inv.invoice_number}`,
      `${inv.client_name} — ${escapeHtml(inv.description ?? '')}`,
      `<a class="btn btn-outline" href="#/invoices">${icon('arrowRight')} Kembali</a>
       ${record && ['sent', 'partial', 'overdue', 'draft'].includes(inv.status)
         ? `<button class="btn btn-primary" id="btn-pay">${icon('wallet')} Catat Pembayaran</button>` : ''}
       ${manage && inv.status === 'draft' ? `<button class="btn btn-outline" id="btn-send">${icon('send')} Tandai Terkirim</button>` : ''}
       ${manage && !['paid', 'cancelled'].includes(inv.status) ? `<button class="btn btn-danger" id="btn-cancel-inv">${icon('x')} Batalkan</button>` : ''}`)}
    <div class="grid grid-cols-2">
      <div class="card">
        <div class="card-title">Ringkasan Tagihan</div>
        <dl class="kv mt">
          <dt>Status</dt><dd>${badge(INVOICE_STATUS, inv.status)}</dd>
          <dt>Klien</dt><dd>${escapeHtml(inv.client_name)}${client?.company ? ` · ${escapeHtml(client.company)}` : ''}
            ${inv.client_email ? `<div class="muted small">${escapeHtml(inv.client_email)}</div>` : ''}</dd>
          <dt>Nominal</dt><dd><strong>${escapeHtml(fmtRupiah(inv.amount))}</strong> <span class="muted small">${escapeHtml(inv.currency ?? 'IDR')}</span></dd>
          <dt>Sudah dibayar</dt><dd>${escapeHtml(fmtRupiah(inv.paid_total ?? 0))} (${paidPct}%)</dd>
          <dt>Sisa</dt><dd>${remaining ? `<strong style="color:var(--orange-500)">${escapeHtml(fmtRupiah(remaining))}</strong>` : '— lunas'}</dd>
          <dt>Terbit</dt><dd>${fmtDateTime(inv.issued_at)}</dd>
          <dt>Jatuh tempo</dt><dd>${fmtDate(inv.due_at)}${inv.paid_at ? ` · dibayar ${fmtDateTime(inv.paid_at)}` : ''}</dd>
          ${order ? `<dt>Pesanan</dt><dd><a href="#/orders/${order.id}"><code class="inline">${escapeHtml(order.order_number)}</code></a> · ${escapeHtml(truncate(order.product_title ?? '', 40))}</dd>` : ''}
          ${client ? `<dt>Kode klien</dt><dd><code class="inline">${escapeHtml(client.client_code ?? '—')}</code></dd>` : ''}
        </dl>
        <div class="progress-track mt" style="height:10px"><div class="progress-fill" style="width:${paidPct}%"></div></div>
        ${inv.notes ? `<div class="card pad-sm mt" style="background:var(--surface);white-space:pre-wrap">${escapeHtml(inv.notes)}</div>` : ''}
      </div>
      <div class="card">
        <div class="card-title">Riwayat Pembayaran (${(inv.payment_list ?? []).length})</div>
        ${(inv.payment_list ?? []).length ? `<div class="stack mt">${inv.payment_list.map((p) => `
          <div class="card pad-sm">
            <div class="flex-between">
              <div style="display:flex;gap:8px;align-items:center">
                <code class="inline">${escapeHtml(p.payment_number)}</code>
                <span class="muted small">${fmtDateTime(p.paid_at)}</span>
              </div>
              <strong>${escapeHtml(fmtRupiah(p.amount))}</strong>
            </div>
            <div class="muted small" style="margin-top:4px">Metode: ${escapeHtml(PAYMENT_METHOD[p.method] ?? p.method)}${p.note ? ` · ${escapeHtml(p.note)}` : ''}</div>
          </div>`).join('')}</div>`
        : stateBox('Belum ada pembayaran tercatat. Klik "Catat Pembayaran" saat klien mentransfer (transfer, QRIS, e-wallet, tunai) — status invoice dan pendapatan terhitung otomatis.', 'Belum dibayar', 'wallet')}
      </div>
    </div>`;

  document.getElementById('btn-pay')?.addEventListener('click', () =>
    openPaymentModal(inv, () => renderInvoicePage(root, invoiceId)));
  document.getElementById('btn-send')?.addEventListener('click', async () => {
    try {
      await dbUpdate('invoices', inv.id, { status: 'sent' });
      toast('Invoice terkirim', 'Status invoice diubah menjadi "Terkirim".', 'success');
      renderInvoicePage(root, invoiceId);
    } catch (err2) { toast('Gagal', String(err2?.message ?? err2), 'error'); }
  });
  document.getElementById('btn-cancel-inv')?.addEventListener('click', async () => {
    const ok = await confirmDialog('Batalkan Invoice', `Batalkan invoice ${inv.invoice_number}? Pembayaran yang sudah tercatat tetap tersimpan sebagai riwayat.`, { danger: true, confirmText: 'Batalkan Invoice' });
    if (!ok) return;
    try {
      await dbUpdate('invoices', inv.id, { status: 'cancelled' });
      toast('Invoice dibatalkan', inv.invoice_number, 'warning');
      renderInvoicePage(root, invoiceId);
    } catch (err2) { toast('Gagal', String(err2?.message ?? err2), 'error'); }
  });
}

// ---------------------------------------------------------------------------
// MODAL CATAT PEMBAYARAN (Owner/Admin) — pendapatan lahir di sini
// ---------------------------------------------------------------------------
function openPaymentModal(invoice, onDone) {
  const remaining = Math.max(0, Number(invoice.amount ?? 0) - Number(invoice.paid_total ?? 0));
  const suggested = remaining || Number(invoice.amount ?? 0);
  modal({
    title: 'Catat Pembayaran',
    size: 'slim',
    body: `
      <div class="form-alert info">Pembayaran untuk <strong>${escapeHtml(invoice.client_name ?? invoice.invoice_number ?? 'invoice')}</strong>. Setelah disimpan, status invoice (lunas/sebagian) dan Revenue Dashboard diperbarui otomatis.</div>
      <div class="field"><label>Jumlah Diterima (Rp) *</label>
        <input id="f-pay-amount" type="number" min="1" step="1000" value="${Math.round(suggested)}"/>
        ${invoice.amount ? `<div class="muted small" style="margin-top:4px">Total tagihan ${fmtRupiah(invoice.amount)} · sisa ${fmtRupiah(remaining)}</div>` : ''}</div>
      <div class="field"><label>Metode</label>
        <select id="f-pay-method">${Object.entries(PAYMENT_METHOD).map(([v, l]) => `<option value="${v}" ${v === 'transfer' ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select></div>
      <div class="field"><label>Tanggal Diterima</label>
        <input id="f-pay-date" type="date" value="${new Date().toISOString().slice(0, 10)}"/></div>
      <div class="field"><label>Catatan</label>
        <textarea id="f-pay-note" style="min-height:56px" placeholder="Contoh: transfer BCA a/n GENORA, bukti dikirim via WA"></textarea></div>`,
    footer: `<button class="btn btn-ghost" data-cancel>Tutup</button>
      <button class="btn btn-primary" data-ok>${icon('wallet')} Simpan Pembayaran</button>`,
    onOpen: (overlay, close) => {
      overlay.querySelector('[data-cancel]').addEventListener('click', close);
      overlay.querySelector('[data-ok]').addEventListener('click', async (e) => {
        const get = (id) => overlay.querySelector(id).value.trim();
        const amount = Number(get('#f-pay-amount') || 0);
        const dateStr = get('#f-pay-date');
        if (!amount || amount <= 0) {
          toast('Jumlah tidak valid', 'Isi jumlah pembayaran lebih besar dari nol.', 'warning');
          return;
        }
        e.currentTarget.disabled = true;
        try {
          await dbInsert('payments', {
            invoice_id: invoice.id,
            amount,
            currency: invoice.currency ?? 'IDR',
            method: get('#f-pay-method') || 'transfer',
            paid_at: dateStr ? new Date(dateStr + 'T' + new Date().toTimeString().slice(0, 8)).toISOString() : new Date().toISOString(),
            note: get('#f-pay-note') || null,
          });
          toast('Pembayaran tercatat', `${fmtRupiah(amount)} dari ${invoice.client_name ?? 'klien'} — pendapatan diperbarui.`, 'success');
          close();
          onDone?.();
        } catch (err) {
          toast('Gagal mencatat', String(err?.message ?? err) + ' — pencatatan pembayaran hanya untuk Owner/Admin.', 'error');
          e.currentTarget.disabled = false;
        }
      });
    },
  });
}

// ---------------------------------------------------------------------------
// Pemilih invoice (dari tombol "Catat Pembayaran" di header)
// ---------------------------------------------------------------------------
async function openInvoicePicker() {
  try {
    const { rows } = await dbList('invoices', {
      select: 'id, invoice_number, client_name, amount, status, issued_at',
      in: ['status', ['sent', 'partial', 'overdue', 'draft']],
      order: ['issued_at', false], limit: 30,
    });
    if (!rows.length) {
      toast('Belum ada invoice', 'Invoice muncul otomatis saat pesanan selesai diproduksi.', 'info');
      return;
    }
    const open = (inv) => openPaymentModal(inv, () => {
      loadTable(document.getElementById('invoices-table'));
      loadStats(document.getElementById('inv-stats'));
    });
    const direct = rows.length === 1 ? rows[0] : null;
    if (direct) { open(direct); return; }
    modal({
      title: 'Pilih Invoice untuk Pembayaran',
      size: '',
      body: `<div class="stack">${rows.map((r) => `
        <div class="flex-between" style="background:var(--surface);border-radius:8px;padding:10px 12px;cursor:pointer" data-pick="${r.id}" data-num="${escapeHtml(r.invoice_number)}" data-client="${escapeHtml(r.client_name)}" data-amount="${Number(r.amount ?? 0)}">
          <div style="min-width:0">
            <div style="font-size:13px;font-weight:600">${escapeHtml(r.client_name)}</div>
            <div class="muted small"><code class="inline">${escapeHtml(r.invoice_number)}</code> · ${fmtDate(r.issued_at)}</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="small">${escapeHtml(fmtRupiah(r.amount))}</span>
            ${badge(INVOICE_STATUS, r.status)}
          </div>
        </div>`).join('')}</div>`,
      footer: `<button class="btn btn-ghost" data-cancel>Tutup</button>`,
      onOpen: (overlay, close) => {
        overlay.querySelector('[data-cancel]').addEventListener('click', close);
        overlay.querySelectorAll('[data-pick]').forEach((row) => {
          row.addEventListener('click', () => {
            close();
            open({ id: row.dataset.pick, invoice_number: row.dataset.num, client_name: row.dataset.client, amount: Number(row.dataset.amount || 0) });
          });
        });
      },
    });
  } catch (err) {
    toast('Gagal memuat invoice', String(err?.message ?? err) + ' — pastikan migrasi 010 sudah dijalankan.', 'error');
  }
}

// ---------------------------------------------------------------------------
// PEMULIHAN DATA LAMA: klien dari pesanan existing + invoice pesanan selesai
// ---------------------------------------------------------------------------
async function runBackfill() {
  const ok = await confirmDialog('Pulihkan Data Lama',
    'Sistem akan mendaftarkan klien dari seluruh pesanan yang ada dan membuat invoice untuk pesanan yang sudah selesai tetapi belum berinvoice. Aman dijalankan berulang — hanya data yang belum ada yang dibuat.',
    { confirmText: 'Jalankan Pemulihan' });
  if (!ok) return;
  try {
    const res = await rpc('rpc_finance_backfill');
    const r = typeof res === 'string' ? JSON.parse(res) : (res ?? {});
    toast('Pemulihan selesai', `${r.clients_created ?? 0} klien baru, ${r.orders_linked ?? 0} pesanan tertaut, ${r.invoices_created ?? 0} invoice dibuat.`, 'success');
    loadTable(document.getElementById('invoices-table'));
    loadStats(document.getElementById('inv-stats'));
  } catch (err) {
    toast('Gagal memulihkan', String(err?.message ?? err), 'error');
  }
}
