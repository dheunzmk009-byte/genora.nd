// GENORA DIGITAL — Shared AI provider layer (Gemini & OpenAI)
// API key dibaca dari environment secrets Supabase — TIDAK PERNAH dikirim ke frontend.
import { SupabaseClient } from 'npm:@supabase/supabase-js@2';

export interface AIRequest {
  provider: 'gemini' | 'openai';
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  history?: { role: 'user' | 'assistant'; content: string }[];
  operation?: string;
}

export interface AIResponse {
  text: string;
  promptTokens: number;
  completionTokens: number;
  modelUsed: string;
  durationMs: number;
}

export class ProviderError extends Error {}

async function fetchWithRetry(url: string, init: RequestInit, attempts = 2, baseDelayMs = 600): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init);
      // 429/5xx: layak diulang
      if (res.status === 429 || res.status >= 500) {
        if (i < attempts - 1) {
          await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
          continue;
        }
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, baseDelayMs * Math.pow(2, i)));
      }
    }
  }
  throw new ProviderError(`Koneksi ke provider AI gagal: ${String(lastErr)}`);
}

async function callGemini(req: AIRequest, apiKey: string): Promise<AIResponse> {
  const started = Date.now();
  const contents = [
    ...(req.history ?? []).map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    })),
    { role: 'user', parts: [{ text: req.userPrompt }] },
  ];
  const body = {
    systemInstruction: { parts: [{ text: req.systemPrompt }] },
    contents,
    generationConfig: {
      temperature: req.temperature ?? 0.7,
      maxOutputTokens: req.maxOutputTokens ?? 4096,
    },
  };
  const res = await fetchWithRetry(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message ?? `Gemini HTTP ${res.status}`;
    throw new ProviderError(`Gemini: ${msg}`);
  }
  const candidate = data?.candidates?.[0];
  const text = (candidate?.content?.parts ?? []).map((p: { text?: string }) => p.text ?? '').join('').trim();
  if (!text) {
    const reason = candidate?.finishReason ?? data?.promptFeedback?.blockReason ?? 'EMPTY';
    throw new ProviderError(`Gemini tidak mengembalikan teks (finishReason: ${reason}).`);
  }
  return {
    text,
    promptTokens: data?.usageMetadata?.promptTokenCount ?? 0,
    completionTokens: data?.usageMetadata?.candidatesTokenCount ?? 0,
    modelUsed: req.model,
    durationMs: Date.now() - started,
  };
}

async function callOpenAI(req: AIRequest, apiKey: string): Promise<AIResponse> {
  const started = Date.now();
  const messages = [
    { role: 'system', content: req.systemPrompt },
    ...(req.history ?? []).map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content })),
    { role: 'user', content: req.userPrompt },
  ];
  const body = {
    model: req.model,
    messages,
    temperature: req.temperature ?? 0.7,
    max_tokens: req.maxOutputTokens ?? 4096,
  };
  const res = await fetchWithRetry(
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    },
  );
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message ?? `OpenAI HTTP ${res.status}`;
    throw new ProviderError(`OpenAI: ${msg}`);
  }
  const text = (data?.choices?.[0]?.message?.content ?? '').trim();
  if (!text) throw new ProviderError('OpenAI tidak mengembalikan teks.');
  return {
    text,
    promptTokens: data?.usage?.prompt_tokens ?? 0,
    completionTokens: data?.usage?.completion_tokens ?? 0,
    modelUsed: req.model,
    durationMs: Date.now() - started,
  };
}

/**
 * Model cadangan Gemini (urutan prioritas) untuk mengatasi model yang
 * dihentikan Google. Bisa ditimpa tanpa edit kode lewat secret env
 * GEMINI_FALLBACK_MODELS (daftar dipisah koma).
 */
const GEMINI_FALLBACK_MODELS: string[] = (Deno.env.get('GEMINI_FALLBACK_MODELS')
  ?? 'gemini-3.5-flash-lite,gemini-2.5-flash-lite,gemini-2.0-flash')
  .split(',').map((s) => s.trim()).filter(Boolean);

/** Deteksi error "model tidak tersedia" -> layak dicoba dengan model cadangan. */
function isModelUnavailableError(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes('not found') || m.includes('is not available')
    || m.includes('no longer available') || m.includes('does not exist')
    || m.includes('is not supported') || m.includes('unsupported')
    || m.includes('invalid model') || m.includes('unknown model');
}

/** Deteksi error kredit/billing/kuota/key provider -> layak fallback lintas-provider. */
function isBillingOrQuotaError(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes('no credits') || m.includes('insufficient')
    || m.includes('quota') || m.includes('billing') || m.includes('payment')
    || m.includes('rate limit') || m.includes('too many requests')
    || m.includes('resource_exhausted') || m.includes('invalid api key')
    || m.includes('incorrect api key');
}

/** Titik masuk tunggal: panggil provider sesuai konfigurasi. */
export async function callAI(req: AIRequest): Promise<AIResponse> {
  if (req.provider === 'gemini') {
    const key = Deno.env.get('GEMINI_API_KEY');
    if (!key) throw new ProviderError('Secret GEMINI_API_KEY belum diatur di backend. Lihat docs/AI_PROVIDERS_SETUP.md.');
    // Rantai model cadangan: bila model utama sudah tidak tersedia
    // (dihentikan Google / tidak terbuka untuk pengguna baru), panggilan
    // diulang otomatis dengan model berikutnya supaya pekerjaan AI tidak macet.
    const chain = [req.model, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== req.model)];
    let lastErr: ProviderError | null = null;
    for (const model of chain) {
      try {
        return await callGemini({ ...req, model }, key);
      } catch (err) {
        lastErr = err instanceof ProviderError ? err : new ProviderError(String(err));
        if (!isModelUnavailableError(lastErr.message)) throw lastErr;
      }
    }
    throw lastErr ?? new ProviderError('Gemini gagal dipanggil (semua model cadangan gagal).');
  }
  // Fallback lintas-provider: bila OpenAI gagal karena kredit/billing habis,
  // kuota terlampaui, atau key bermasalah, panggilan dilanjutkan otomatis via
  // Gemini (model cadangan utama) supaya pekerjaan AI tidak berhenti.
  // Matikan dengan secret env AI_OPENAI_FALLBACK_GEMINI=0.
  const crossFallback = (Deno.env.get('AI_OPENAI_FALLBACK_GEMINI') ?? '1') !== '0';
  const key = Deno.env.get('OPENAI_API_KEY');
  let openaiErr: ProviderError | null = null;
  if (key) {
    try {
      return await callOpenAI(req, key);
    } catch (err) {
      openaiErr = err instanceof ProviderError ? err : new ProviderError(String(err));
      if (!crossFallback || !isBillingOrQuotaError(openaiErr.message)) throw openaiErr;
    }
  } else {
    openaiErr = new ProviderError('Secret OPENAI_API_KEY belum diatur di backend. Lihat docs/AI_PROVIDERS_SETUP.md.');
    if (!crossFallback) throw openaiErr;
  }
  const geminiKey = Deno.env.get('GEMINI_API_KEY');
  if (!geminiKey) throw openaiErr;
  return await callGemini(
    { ...req, provider: 'gemini', model: GEMINI_FALLBACK_MODELS[0] ?? 'gemini-3.5-flash-lite' },
    geminiKey,
  );
}

// ---------------------------------------------------------------------------
// Biaya: estimasi berbasis tabel harga per 1M token dari app_settings
// ---------------------------------------------------------------------------
export type PricingMap = Record<string, { input: number; output: number }>;

export function estimateCost(
  model: string,
  promptTokens: number,
  completionTokens: number,
  pricing: PricingMap | null,
): number {
  const map = pricing && Object.keys(pricing).length > 0 ? pricing : DEFAULT_PRICING;
  const rate = map[model] ?? map['default'] ?? { input: 0.5, output: 1.5 };
  const cost = (promptTokens / 1_000_000) * rate.input + (completionTokens / 1_000_000) * rate.output;
  return Math.round(cost * 1_000_000) / 1_000_000;
}

export const DEFAULT_PRICING: PricingMap = {
  'gemini-2.5-flash': { input: 0.3, output: 2.5 },
  'gemini-3.5-flash-lite': { input: 0.1, output: 0.4 }, // estimasi tier lite - sesuaikan dengan harga resmi Google
  'gemini-2.5-pro': { input: 1.25, output: 10.0 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4o': { input: 2.5, output: 10.0 },
  'gpt-4.1': { input: 2.0, output: 8.0 },
  'gpt-4.1-mini': { input: 0.4, output: 1.6 },
  'gpt-4.1-nano': { input: 0.1, output: 0.4 },
  default: { input: 0.5, output: 1.5 },
};

// ---------------------------------------------------------------------------
// Muat seluruh app_settings menjadi objek sederhana
// ---------------------------------------------------------------------------
export async function loadSettings(admin: SupabaseClient): Promise<Record<string, any>> {
  const { data, error } = await admin.from('app_settings').select('key, value');
  if (error) return {};
  const out: Record<string, any> = {};
  for (const row of data ?? []) out[row.key] = row.value;
  return out;
}

/** Ambil angka dari settings dengan fallback aman */
export function numSetting(settings: Record<string, any>, key: string, fallback: number): number {
  const v = settings?.[key];
  const n = typeof v === 'number' ? v : typeof v === 'string' ? parseFloat(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}
