// GENORA DIGITAL — Realtime Engine (WebSocket postgres_changes)
// Membuat data "hidup" tanpa refresh:
//   - Notifikasi baru muncul seketika + toast (tanpa menunggu polling 30 dtk)
//   - Badge Approval Center menyala saat gerbang CEO dibuka autopilot
//   - Halaman yang sedang dibuka (pesanan, task, invoice, pendapatan, klien,
//     dashboard) otomatis menyegarkan dirinya saat datanya berubah
//   - Indikator LIVE di topbar menampilkan status koneksi WebSocket
//
// Keamanan: postgres_changes menghormati RLS — pengguna hanya menerima baris
// yang berhak ia lihat. Tabel diaktifkan lewat migrasi 011_realtime.sql;
// bila tabel belum terdaftar di publication, channel tetap tersambung namun
// tanpa event (degradasi anggun, polling lama tetap berjalan sebagai cadangan).
import { getSb } from './api.js';
import { store, emit, on } from './store.js';
import { toast } from '../lib/ui.js';
import { renderRoute, refreshNavBadges } from './router.js';
import { loadUnread } from './notifications.js';
import { fmtRupiah, truncate } from '../lib/utils.js';

const TABLES = [
  'notifications', 'approvals', 'sales_orders', 'order_stages', 'ai_tasks',
  'products', 'order_deliveries', 'clients', 'invoices', 'payments',
];

// Perubahan tabel -> modul yang perlu menyegarkan diri
const TABLE_MODULES = {
  notifications: [],
  approvals: ['approvals', 'dashboard'],
  sales_orders: ['orders', 'dashboard', 'web-monitor'],
  order_stages: ['orders', 'dashboard', 'web-monitor'],
  ai_tasks: ['tasks', 'dashboard'],
  products: ['orders'],
  order_deliveries: ['orders', 'web-monitor'],
  clients: ['clients'],
  invoices: ['invoices', 'revenue'],
  payments: ['invoices', 'revenue'],
};

const ORDER_STATUS_LABEL = {
  received: 'Pesanan Masuk', in_production: 'Dalam Produksi', in_qa: 'Pemeriksaan Mutu',
  awaiting_approval: 'Menunggu Persetujuan', in_launch: 'Publikasi', in_marketing: 'Pemasaran',
  fulfillment: 'Serah Terima', completed: 'Selesai', cancelled: 'Dibatalkan',
};

const NOTIF_TOAST_TYPE = {
  info: 'info', success: 'success', warning: 'warning', error: 'error', approval: 'warning',
};

let channel = null;
let active = false;
let currentModule = null;
const dirty = new Set();
let flushTimer = null;

// ---------------------------------------------------------------------------
// Mutasi -> aksi
// ---------------------------------------------------------------------------
function handleChange(table, payload) {
  const row = payload.new ?? payload.old ?? null;
  const eventType = payload.eventType ?? payload.event ?? 'UPDATE';

  if (table === 'notifications') {
    loadUnread(); // dot notifikasi menyala seketika
    if (eventType === 'INSERT' && row) {
      emit('notifications:incoming', row);
      try {
        toast(row.title ?? 'Notifikasi Baru', row.message ?? '', NOTIF_TOAST_TYPE[row.notification_type] ?? 'info');
      } catch { /* panel belum siap */ }
    }
    return;
  }

  if (table === 'approvals') {
    refreshNavBadges();
    if (eventType === 'INSERT' && row && ['owner', 'admin'].includes(store.profile?.role)) {
      toast('Persetujuan Baru', `${row.title ?? 'Permintaan persetujuan'} menunggu keputusan Anda di Approval Center.`, 'warning');
    }
    emit('realtime:approvals', { event: eventType, row });
  } else if (table === 'sales_orders') {
    // Pesanan baru dari situs publik -> notifikasi monitoring web (web-monitor)
    if (eventType === 'INSERT' && row && row.source === 'website') {
      toast('Pesanan Baru dari Web', `${row.order_number ?? ''} — ${truncate(row.product_title ?? 'Produk baru', 60)} masuk lewat situs publik.`, 'success');
    }
    if (eventType === 'UPDATE' && row && ORDER_STATUS_LABEL[row.status]) {
      toast('Status Pesanan Berubah', `Pesanan ${(row.order_number ?? '').replace(/^ORD-/, '')} kini: ${ORDER_STATUS_LABEL[row.status]}.`, 'info');
    }
    emit('realtime:orders', { event: eventType, row });
  } else if (table === 'order_deliveries') {
    if (eventType === 'INSERT' && row) {
      toast('Paket Serah Terima Siap', `${row.delivery_number ?? 'Paket'} siap diunduh di halaman pesanan — tautan untuk pelanggan tersedia.`, 'success');
    }
    emit('realtime:deliveries', { event: eventType, row });
  } else if (table === 'invoices') {
    if (eventType === 'INSERT' && row && ['owner', 'admin', 'ops_manager'].includes(store.profile?.role)) {
      toast('Invoice Otomatis Terbit', `Tagihan untuk ${row.client_name ?? 'klien'} (${fmtRupiah(row.amount ?? 0)}) menunggu pembayaran.`, 'info');
    }
    emit('realtime:finance', { event: eventType, row });
  } else if (table === 'payments') {
    if (eventType === 'INSERT' && row) {
      toast('Pembayaran Diterima', `${fmtRupiah(row.amount ?? 0)} masuk — Revenue Dashboard diperbarui.`, 'success');
    }
    emit('realtime:finance', { event: eventType, row });
  } else {
    emit(table === 'clients' ? 'realtime:clients' : 'realtime:data', { table, event: eventType, row });
  }

  // Halaman terbuka menyegarkan dirinya (di-debounce agar detak autopilot
  // yang menyentuh banyak tabel hanya memicu satu render).
  scheduleRefresh(TABLE_MODULES[table] ?? []);
}

// ---------------------------------------------------------------------------
// Refresh halaman yang sedang dibuka (debounce + jaga modal terbuka)
// ---------------------------------------------------------------------------
function scheduleRefresh(modules) {
  let touched = false;
  for (const m of modules ?? []) {
    if (!dirty.has(m)) { dirty.add(m); touched = true; }
  }
  if (!touched || flushTimer) return;
  flushTimer = setTimeout(flushRefresh, 900);
}

function flushRefresh() {
  flushTimer = null;
  if (!dirty.size) return;
  if (!currentModule || !dirty.has(currentModule)) { dirty.clear(); return; }
  // Jangan ganggu pengguna yang sedang mengisi form/modal — coba lagi
  // berkala sampai modal ditutup (tanpa ini, perubahan berikutnya tidak
  // pernah memicu timer lagi karena modul sudah ada di `dirty`).
  if (document.querySelector('.modal-overlay, .drawer-overlay')) {
    flushTimer = setTimeout(flushRefresh, 2500);
    return;
  }
  dirty.clear();
  renderRoute().catch(() => {});
}

// ---------------------------------------------------------------------------
// Indikator LIVE di topbar
// ---------------------------------------------------------------------------
function setStatus(state) {
  const el = document.getElementById('chip-live');
  if (!el) return;
  el.classList.remove('live-on', 'live-off', 'live-wait');
  el.classList.toggle('hidden', state === 'idle');
  if (state === 'subscribed') { el.classList.add('live-on'); el.innerHTML = '<span class="live-dot"></span>LIVE'; }
  else if (state === 'error') { el.classList.add('live-off'); el.innerHTML = '<span class="live-dot"></span>OFFLINE'; }
  else { el.classList.add('live-wait'); el.innerHTML = '<span class="live-dot"></span>…'; }
}

// ---------------------------------------------------------------------------
// Start / stop
// ---------------------------------------------------------------------------
export function startRealtime() {
  if (active) return;
  let sb;
  try { sb = getSb(); } catch { return; }
  active = true;
  setStatus('wait');

  try {
    channel = sb.channel('genora-live', { config: { broadcast: { self: false } } });
    for (const table of TABLES) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, (payload) => {
        try { handleChange(table, payload ?? {}); } catch (e) { console.error('realtime handler', table, e); }
      });
    }
    channel.subscribe((status) => {
      if (status === 'SUBSCRIBED') setStatus('subscribed');
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') setStatus('error');
    });
  } catch (err) {
    console.error('realtime subscribe gagal', err);
    setStatus('error');
  }
}

export async function stopRealtime() {
  active = false;
  setStatus('idle');
  if (channel) {
    try { await getSb().removeChannel(channel); } catch { /* senyap */ }
    channel = null;
  }
  dirty.clear();
  if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
}

export function realtimeActive() {
  return active;
}

// Lacak modul yang sedang dibuka (router memancarkan 'route:rendered')
on('route:rendered', (matched) => { currentModule = matched?.module ?? null; });
