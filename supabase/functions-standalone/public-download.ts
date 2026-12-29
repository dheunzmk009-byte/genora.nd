// ============================================================================
// GENORA DIGITAL — Edge Function: public-download (STANDALONE — SATU FILE)
// ============================================================================
// Versi single-file untuk deploy via Supabase Dashboard editor:
//   Edge Functions -> pilih/buat 'public-download' -> paste SELURUH isi file
//   ini ke index.ts -> Save & Deploy.
//
// FUNGSI: gerbang unduh file serah terima untuk PELANGGAN PUBLIK (tanpa akun)
// dari halaman publik.html. Pelanggan mengirim:
//     { order_number, email, path }
// Fungsi memvalidasi TIGA hal sebelum memberikan tautan:
//   1. Pesanan ada dan PASANGAN nomor pesanan + email cocok,
//   2. File (path) benar-benar termasuk paket serah terima pesanan tersebut,
//      status paket 'ready',
//   3. Path dijamin berada di dalam bucket product-deliveries.
// Bila valid, mengembalikan signed URL bermasa berlaku 7 hari.
// Tidak ada kredensial yang dibocorkan — service_role key hanya dipakai di
// dalam Edge Function runtime.
// ============================================================================

import { createClient } from 'npm:@supabase/supabase-js@2';

// GENORA DIGITAL — Shared CORS helper (identik dengan _shared/cors.ts)
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

function handleOptions(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  return null;
}

function jsonOk(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function jsonError(message: string, status = 400, extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ ok: false, error: message, ...extra }), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function getAdmin() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) {
    throw new Error('Konfigurasi server belum lengkap (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY).');
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

const BUCKET = 'product-deliveries';
const URL_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 hari

interface PublikBody {
  order_number?: string;
  email?: string;
  path?: string;
}

Deno.serve(async (req: Request) => {
  const opt = handleOptions(req);
  if (opt) return opt;

  if (req.method !== 'POST') {
    return jsonError('Gunakan metode POST.', 405);
  }

  let body: PublikBody;
  try {
    body = await req.json();
  } catch (_e) {
    return jsonError('Body request harus JSON: { order_number, email, path }.', 400);
  }

  const orderNumber = String(body.order_number ?? '').trim();
  const email = String(body.email ?? '').trim().toLowerCase();
  const path = String(body.path ?? '').trim();

  if (!orderNumber || !email || !path) {
    return jsonError('order_number, email, dan path wajib diisi.', 400);
  }
  if (path.includes('..') || path.startsWith('/')) {
    return jsonError('Path tidak valid.', 400);
  }

  let admin;
  try {
    admin = getAdmin();
  } catch (e) {
    return jsonError(String((e as Error)?.message ?? e), 500);
  }

  // 1) Pesanan harus ada dengan pasangan nomor + email yang cocok
  const { data: order, error: orderErr } = await admin
    .from('sales_orders')
    .select('id, order_number, customer_email, status')
    .ilike('order_number', orderNumber)
    .maybeSingle();

  if (orderErr) return jsonError('Gagal memeriksa pesanan: ' + orderErr.message, 500);
  if (!order || String(order.customer_email ?? '').toLowerCase() !== email) {
    return jsonError(
      'Pesanan tidak ditemukan. Pastikan nomor pesanan dan email sama dengan saat memesan.',
      404,
    );
  }

  // 2) File harus bagian dari paket serah terima pesanan ini (status ready)
  const { data: deliveries, error: dErr } = await admin
    .from('order_deliveries')
    .select('delivery_number, files')
    .eq('order_id', order.id)
    .eq('status', 'ready');

  if (dErr) return jsonError('Gagal memeriksa paket serah terima: ' + dErr.message, 500);

  const allFiles = ((deliveries ?? []) as Array<{ files: unknown }>).flatMap((d) => {
    if (Array.isArray(d.files)) return d.files as Array<{ path?: string; name?: string }>;
    return [];
  });
  const matched = allFiles.find((f) => typeof f?.path === 'string' && f.path === path);

  if (!matched) {
    return jsonError(
      'File tidak termasuk dalam paket serah terima pesanan ini atau belum tersedia.',
      403,
    );
  }

  // 3) Signed URL 7 hari (service role hanya di backend)
  const { data: signed, error: sErr } = await admin.storage
    .from(BUCKET)
    .createSignedUrl(path, URL_TTL_SECONDS);

  if (sErr || !signed?.signedUrl) {
    return jsonError('Gagal membuat tautan unduhan: ' + (sErr?.message ?? 'unknown'), 500);
  }

  return jsonOk({
    url: signed.signedUrl,
    expires_in: URL_TTL_SECONDS,
    file_name: matched.name ?? path.split('/').pop() ?? 'file',
    order_number: order.order_number,
  });
});
