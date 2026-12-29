// GENORA DIGITAL — Modul: Client Management (domain komersial)
// Klien terdaftar OTOMATIS: setiap pesanan baru dicocokkan berdasarkan
// email/nama (trigger migrasi 010) — klien lama ditautkan, klien baru
// didaftarkan. Modul ini untuk melihat, merapikan, dan mengelola manual.
import { dbList, dbInsert, dbUpdate, dbDelete, rpc } from '../core/api.js';
import { store } from '../core/store.js';
import { can } from '../core/rbac.js';
import { pageHeader, modal, toast, stateBox, loadingBlock, dataTable, confirmDialog } from '../lib/ui.js';
import { escapeHtml, fmtDate, fmtNumber, fmtRupiah, truncate, badge, CLIENT_STATUS, ORDER_SOURCE, sanitizeSearch } from '../lib/utils.js';
import { icon } from '../lib/icons.js';

const PRODUCT_TYPE = {
  ebook: 'E-book', article_pack: 'Paket Artikel', design_pack: 'Paket Desain',
  online_course: 'Kursus Online', template_pack: 'Paket Template', other: 'Lainnya',
};

function canManage(role) { return can.financeManage(role); }

export async function render(root) {
  const role = store.profile?.role;
  const manage = canManage(role);

  root.innerHTML = `
    ${pageHeader('Client Management',
      'Database klien perusahaan. Klien didaftarkan otomatis dari setiap pesanan — di sini Anda melengkapi kontak, menonaktifkan klien lama, dan melihat riwayat pesanannya.',
      manage ? `<button class="btn btn-primary" id="btn-new-client">${icon('plus')} Klien Baru</button>` : '')}
    <div id="client-stats" class="mb">${loadingBlock('Memuat statistik klien…')}</div>
    <div class="card">
      <div class="card-title">Daftar Klien</div>
      <div class="card-sub">Klik baris untuk membuka riwayat pesanan klien</div>
      <div id="clients-table" class="mt"></div>
    </div>`;

  document.getElementById('btn-new-client')?.addEventListener('click', () => openClientModal(null, () => render(root)));
  loadStats(document.getElementById('client-stats'));
  loadTable(document.getElementById('clients-table'));
}

async function loadStats(el) {
  let st = null;
  let err = null;
  try { st = await rpc('rpc_revenue_stats'); } catch (e) { err = e; }
  if (!el.isConnected) return;
  if (err || !st) {
    el.innerHTML = `<div class="card">${stateBox(
      'RPC rpc_revenue_stats belum tersedia. Jalankan migrasi 010_commercial_domain.sql di Supabase SQL Editor untuk mengaktifkan domain komersial (klien, invoice, pendapatan).',
      'Migrasi 010 belum dijalankan', 'alert')}</div>`;
    return;
  }
  const chip = (label, value, cls = 'b-gray') =>
    `<span class="badge ${cls}" style="font-size:12.5px;padding:6px 10px">${escapeHtml(label)}: <strong>${fmtNumber(value ?? 0)}</strong></span>`;
  el.innerHTML = `<div class="card">
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      ${chip('Total klien', st.clients_total, 'b-blue')}
      ${chip('Klien aktif', st.clients_active, 'b-green')}
      ${chip('Pendapatan tercatat', st.revenue_total, 'b-purple')}
      ${chip('Invoice terbit', st.invoices_total, 'b-navy')}
    </div>
    ${(st.top_clients ?? []).length ? `
      <div class="card-sub mt">Klien paling bernilai</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${st.top_clients.slice(0, 5).map((c) => `
          <span class="chip" style="display:inline-flex;align-items:center;gap:6px">
            ${icon('users', '', 14)} ${escapeHtml(truncate(c.name, 26))}
            <strong>${escapeHtml(fmtRupiah(c.paid ?? 0))}</strong>
            <span class="muted small">${fmtNumber(c.orders ?? 0)} pesanan</span>
          </span>`).join('')}
      </div>` : ''}
  </div>`;
}

async function loadTable(el) {
  dataTable(el, {
    columns: [
      { key: 'client_code', label: 'Kode', render: (r) => `<code class="inline">${escapeHtml(r.client_code ?? '-')}</code>
        <div class="muted small">${escapeHtml(r.source === 'direct' ? 'Langsung' : r.source ?? '')}</div>` },
      { key: 'name', label: 'Klien', tdClass: 't-main', render: (r) => `
        <div style="font-weight:600">${escapeHtml(r.name)}</div>
        <div class="muted small">${escapeHtml(r.company ?? '')}${r.email ? ` · ${escapeHtml(r.email)}` : ''}${r.phone ? ` · ${escapeHtml(r.phone)}` : ''}</div>` },
      { key: 'orders', label: 'Pesanan', render: (r) => {
        const n = (Array.isArray(r.sales_orders) && r.sales_orders[0]?.count) || 0;
        return `<strong>${fmtNumber(n)}</strong> <span class="muted small">pesanan</span>`;
      } },
      { key: 'status', label: 'Status', render: (r) => badge(CLIENT_STATUS, r.status) },
      { key: 'created_at', label: 'Terdaftar', render: (r) => `<span class="muted small">${fmtDate(r.created_at)}</span>` },
    ],
    searchPlaceholder: 'Cari nama klien / email…',
    emptyMessage: 'Belum ada klien. Klien muncul otomatis saat Anda menerima pesanan, atau daftarkan manual dengan "Klien Baru".',
    emptyIcon: 'users',
    pageSize: 10,
    filters: [
      { key: 'status', label: 'Status', options: Object.entries(CLIENT_STATUS).map(([v, d]) => ({ value: v, label: d.label })) },
    ],
    rowActions: (r) => `
      ${canManage(store.profile?.role) ? `<button class="btn btn-xs btn-outline" data-edit="${r.id}">${icon('edit')} Edit</button>
      <button class="btn btn-xs btn-danger" data-del="${r.id}" data-name="${escapeHtml(r.name)}">${icon('trash')} Hapus</button>` : ''}`,
    onRowClick: (r) => openClientDetail(r),
    fetchData: async ({ page, pageSize, search, filters }) => {
      const q = {
        select: '*, sales_orders(count)',
        count: true, order: ['created_at', false], limit: pageSize, offset: (page - 1) * pageSize,
      };
      if (filters.status) q.eq = { status: filters.status };
      if (search) { const t = sanitizeSearch(search); if (t) q.or = [`name.ilike.%${t}%`, `email.ilike.%${t}%`, `company.ilike.%${t}%`, `client_code.ilike.%${t}%`].join(','); }
      return dbList('clients', q);
    },
  });

  // Pasang listener KLIK SEKALI saja per elemen: loadTable() dipanggil ulang
  // setelah edit/hapus, dan listener ganda membuat "Edit" membuka N modal
  // bertumpuk + N konfirmasi hapus sekaligus.
  if (el.dataset.wired !== '1') {
    el.dataset.wired = '1';
    el.addEventListener('click', async (e) => {
      const btnEdit = e.target.closest('[data-edit]');
      const btnDel = e.target.closest('[data-del]');
      if (btnEdit) {
        const { rows } = await dbList('clients', { eq: { id: btnEdit.dataset.edit }, limit: 1 });
        if (rows[0]) openClientModal(rows[0], () => loadTable(document.getElementById('clients-table')));
      }
      if (btnDel) {
        const ok = await confirmDialog('Hapus Klien', `Hapus klien "${btnDel.dataset.name}"? Riwayat pesanan tidak ikut terhapus, hanya tautan ke klien yang dilepas.`, { danger: true, confirmText: 'Hapus' });
        if (!ok) return;
        try {
          await dbDelete('clients', btnDel.dataset.del);
          toast('Klien dihapus', 'Data klien dihapus dari database.', 'success');
          loadTable(document.getElementById('clients-table'));
        } catch (err) {
          toast('Gagal menghapus', String(err?.message ?? err), 'error');
        }
      }
    });
  }
}

async function openClientDetail(client) {
  let orders = [];
  let invoices = [];
  try {
    orders = (await dbList('sales_orders', {
      select: 'id, order_number, product_title, status, agreed_price, currency, product_type, created_at',
      eq: { client_id: client.id }, order: ['created_at', false], limit: 8,
    })).rows;
    invoices = (await dbList('invoices', {
      select: 'id, invoice_number, amount, status, issued_at',
      eq: { client_id: client.id }, order: ['issued_at', false], limit: 8,
    })).rows;
  } catch { /* migrasi belum — tampilkan tanpa riwayat */ }
  const ORDER_STATUS = {
    received: { label: 'Pesanan Masuk', cls: 'b-gray' }, in_production: { label: 'Produksi', cls: 'b-blue' },
    in_qa: { label: 'QA', cls: 'b-purple' }, awaiting_approval: { label: 'Menunggu Persetujuan', cls: 'b-orange' },
    in_launch: { label: 'Publikasi', cls: 'b-navy' }, in_marketing: { label: 'Pemasaran', cls: 'b-orange' },
    fulfillment: { label: 'Serah Terima', cls: 'b-blue' }, completed: { label: 'Selesai', cls: 'b-green' },
    cancelled: { label: 'Dibatalkan', cls: 'b-red' },
  };
  const INV_STATUS = {
    draft: { label: 'Draft', cls: 'b-gray' }, sent: { label: 'Terkirim', cls: 'b-blue' },
    partial: { label: 'Sebagian', cls: 'b-orange' }, paid: { label: 'Lunas', cls: 'b-green' },
    overdue: { label: 'Jatuh Tempo', cls: 'b-red' }, cancelled: { label: 'Batal', cls: 'b-gray' },
  };
  modal({
    title: `Klien ${client.name}`,
    size: '',
    body: `
      <dl class="kv">
        <dt>Kode</dt><dd><code class="inline">${escapeHtml(client.client_code ?? '-')}</code></dd>
        <dt>Perusahaan</dt><dd>${escapeHtml(client.company ?? '—')}</dd>
        <dt>Email</dt><dd>${escapeHtml(client.email ?? '—')}</dd>
        <dt>Telepon</dt><dd>${escapeHtml(client.phone ?? '—')}</dd>
        <dt>Asal</dt><dd>${escapeHtml(ORDER_SOURCE[client.source] ?? client.source ?? '—')}</dd>
        <dt>Status</dt><dd>${badge(CLIENT_STATUS, client.status)}</dd>
        ${client.notes ? `<dt>Catatan</dt><dd style="white-space:pre-wrap">${escapeHtml(client.notes)}</dd>` : ''}
      </dl>
      <div class="card-sub mt">Riwayat Pesanan (${orders.length})</div>
      ${orders.length ? `<div class="stack">${orders.map((o) => `
        <div class="flex-between" style="background:var(--surface);border-radius:8px;padding:8px 10px">
          <div style="min-width:0">
            <a href="#/orders/${o.id}" style="font-size:13px">${escapeHtml(truncate(o.product_title, 46))}</a>
            <div class="muted small"><code class="inline">${escapeHtml(o.order_number)}</code> · ${fmtDate(o.created_at)}</div>
          </div>
          ${badge(ORDER_STATUS, o.status)}
        </div>`).join('')}</div>`
      : '<div class="muted small mt">Belum ada pesanan untuk klien ini.</div>'}
      <div class="card-sub mt">Invoice (${invoices.length})</div>
      ${invoices.length ? `<div class="stack">${invoices.map((i) => `
        <div class="flex-between" style="background:var(--surface);border-radius:8px;padding:8px 10px">
          <div><code class="inline">${escapeHtml(i.invoice_number)}</code>
            <span class="muted small">· ${fmtDate(i.issued_at)}</span></div>
          <div style="display:flex;gap:8px;align-items:center">
            <span class="small">${escapeHtml(fmtRupiah(i.amount))}</span>
            ${badge(INV_STATUS, i.status)}
          </div>
        </div>`).join('')}</div>`
      : '<div class="muted small mt">Belum ada invoice (invoice dibuat otomatis saat pesanan selesai).</div>'}`,
    footer: `<button class="btn btn-ghost" data-cancel>Tutup</button>`,
    onOpen: (overlay, close) => overlay.querySelector('[data-cancel]').addEventListener('click', close),
  });
}

function openClientModal(existing, onDone) {
  const isEdit = !!existing;
  modal({
    title: isEdit ? 'Edit Klien' : 'Klien Baru',
    size: '',
    body: `
      <div class="grid grid-cols-2" style="gap:12px">
        <div class="field"><label>Nama Klien *</label><input id="f-cname" value="${escapeHtml(existing?.name ?? '')}" placeholder="Contoh: Toko Maju Jaya"/></div>
        <div class="field"><label>Perusahaan</label><input id="f-ccompany" value="${escapeHtml(existing?.company ?? '')}" placeholder="opsional"/></div>
      </div>
      <div class="grid grid-cols-2" style="gap:12px">
        <div class="field"><label>Email</label><input id="f-cemail" type="email" value="${escapeHtml(existing?.email ?? '')}" placeholder="opsional"/></div>
        <div class="field"><label>Telepon / WhatsApp</label><input id="f-cphone" value="${escapeHtml(existing?.phone ?? '')}" placeholder="opsional"/></div>
      </div>
      <div class="field"><label>Status</label>
        <select id="f-cstatus">${Object.entries(CLIENT_STATUS).map(([v, d]) =>
          `<option value="${v}" ${existing?.status === v ? 'selected' : ''}>${escapeHtml(d.label)}</option>`).join('')}</select></div>
      <div class="field"><label>Catatan</label>
        <textarea id="f-cnotes" style="min-height:70px" placeholder="Preferensi, riwayat komunikasi, dsb.">${escapeHtml(existing?.notes ?? '')}</textarea></div>
      ${isEdit ? '' : '<div class="form-alert info">Klien yang Anda daftarkan di sini otomatis tertaut ke pesanan dengan nama/email yang sama di kemudian hari.</div>'}`,
    footer: `<button class="btn btn-ghost" data-cancel>Batal</button>
      <button class="btn btn-primary" data-ok>${icon('check')} ${isEdit ? 'Simpan Perubahan' : 'Daftarkan Klien'}</button>`,
    onOpen: (overlay, close) => {
      overlay.querySelector('[data-cancel]').addEventListener('click', close);
      overlay.querySelector('[data-ok]').addEventListener('click', async (e) => {
        const get = (id) => overlay.querySelector(id).value.trim();
        const payload = {
          name: get('#f-cname'),
          company: get('#f-ccompany') || null,
          email: get('#f-cemail') || null,
          phone: get('#f-cphone') || null,
          status: get('#f-cstatus'),
          notes: get('#f-cnotes') || null,
        };
        if (!payload.name || payload.name.length < 2) {
          toast('Data belum lengkap', 'Nama klien wajib diisi (minimal 2 karakter).', 'warning');
          return;
        }
        e.currentTarget.disabled = true;
        try {
          if (isEdit) await dbUpdate('clients', existing.id, payload);
          else await dbInsert('clients', payload);
          toast(isEdit ? 'Klien diperbarui' : 'Klien terdaftar', payload.name, 'success');
          close();
          onDone?.();
        } catch (err) {
          toast('Gagal menyimpan', String(err?.message ?? err), 'error');
          e.currentTarget.disabled = false;
        }
      });
    },
  });
}
