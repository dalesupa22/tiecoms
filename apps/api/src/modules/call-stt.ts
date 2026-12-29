/**
 * Transcripción de llamadas con Groq Whisper (docs/LLAMADAS.md › Transcripción). Pedido de Danny (29-sep-2026):
 * la opción más barata (≈ US$0.04 por hora de audio con whisper-large-v3-turbo; mínimo 10 s por petición).
 * Cada dispositivo manda su propio micrófono en pedazos de 12–20 s con voz; aquí se transcriben y se filtran
 * las alucinaciones típicas de Whisper en silencio. GROQ_STT_URL solo cambia en pruebas; CALLS_STT_PROVIDER=fake
 * devuelve un texto fijo sin red.
 */

import { readFileSync } from 'node:fs';

// Producción monta un archivo privado solo en la API. Si está presente y no se
// puede leer, fallar sin cambiar a otro proveedor ni imprimir la configuración.
function cloudflareConfig() {
  let account = process.env.CLOUDFLARE_ACCOUNT_ID;
  let token = process.env.CLOUDFLARE_AI_API_TOKEN;
  if (process.env.CALLS_CLOUDFLARE_FILE) {
    try { ({ account, token } = JSON.parse(readFileSync(process.env.CALLS_CLOUDFLARE_FILE, 'utf8'))); }
    catch { return null; }
  }
  return typeof account === 'string' && /^[a-f0-9]{32}$/i.test(account) && typeof token === 'string' && /^[-a-zA-Z0-9_.]+$/.test(token)
    ? { account, token } : null;
}

export interface SttSegment { start: number; end: number; text: string }
export interface SttResult { language: string | null; segments: SttSegment[] }

const HALLUCINATIONS = [
  /^gracias( por ver)?( el video)?[.!]*$/i, /^subt[ií]tulos (realizados )?por/i, /^suscr[ií]bete/i, /^amara\.org/i,
  /^thanks? for watching[.!]*$/i, /^thank you[.!]*$/i, /^\.+$/, /^¡?música!?$/i, /^\[.*\]$/, /^\(.*\)$/,
];

/** Frases que Whisper inventa sobre silencio o ruido, o con poca confianza. */
export function keepSegment(s: { text: string; no_speech_prob?: number; avg_logprob?: number }) {
  const t = s.text.trim();
  if (!t) return false;
  if ((s.no_speech_prob ?? 0) > 0.6) return false;
  if ((s.avg_logprob ?? 0) < -1.2) return false;
  return !HALLUCINATIONS.some((r) => r.test(t));
}

/**
 * Nombres propios que Whisper escribe mal aunque vayan en el prompt («Certify» por «Xertify»). CALLS_STT_FIXES
 * agrega más: «malo=>bueno;otro=>Bueno».
 */
const BUILTIN_FIXES: [RegExp, string][] = [[/\b(?:[CcSsXx]ertif(?:y|ai|i))\b/g, 'Xertify'], [/\b[Cc]h?ag+u\b/g, 'chaggu'], [/\bXertiflow\b|\b[CcSs]ertiflow\b/gi, 'Xertiflow']];
export function fixNames(text: string): string {
  let out = text;
  for (const [re, to] of BUILTIN_FIXES) out = out.replace(re, to);
  for (const pair of (process.env.CALLS_STT_FIXES ?? '').split(';')) {
    const [from, to] = pair.split('=>').map((x) => x?.trim());
    if (from && to) out = out.replace(new RegExp(`\\b${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi'), to);
  }
  return out;
}

export const sttConfigured = () => {
  const provider = process.env.CALLS_STT_PROVIDER || 'groq';
  if (provider === 'fake') return true;
  if (provider === 'cloudflare') return !!cloudflareConfig();
  return provider === 'groq' && !!process.env.GROQ_API_KEY;
};

export async function transcribeChunk(audio: Buffer, contentType: string, prompt: string): Promise<SttResult> {
  if (process.env.CALLS_STT_PROVIDER === 'fake') {
    // Para pruebas: el audio falso trae el texto en claro («texto:...»).
    const txt = audio.toString('utf8');
    const m = /^texto:(.*)$/s.exec(txt);
    return { language: 'es', segments: m ? [{ start: 0, end: 2, text: m[1]!.trim() }] : [] };
  }
  if (process.env.CALLS_STT_PROVIDER === 'cloudflare') {
    const cf = cloudflareConfig();
    if (!cf) throw new Error('cloudflare_stt_not_configured');
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${cf.account}/ai/run/@cf/openai/whisper-large-v3-turbo`, {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${cf.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ audio: audio.toString('base64'), task: 'transcribe', ...(prompt ? { initial_prompt: prompt.slice(0, 800) } : {}) }),
      signal: AbortSignal.timeout(30_000),
    });
    const envelope: any = await res.json().catch(() => null);
    // No registrar la respuesta del proveedor: puede contener audio, texto o información sensible.
    if (!res.ok || envelope?.success !== true) throw new Error(`cloudflare_stt_${res.status}`);
    const result = envelope.result;
    if (!result || typeof result.text !== 'string') throw new Error('cloudflare_stt_invalid_response');
    const segs: any[] = Array.isArray(result.segments) ? result.segments : [{ start: 0, end: result.transcription_info?.duration ?? 0, text: result.text }];
    return {
      language: typeof result.transcription_info?.language === 'string' ? result.transcription_info.language : null,
      segments: segs.filter((s) => typeof s?.text === 'string' && keepSegment(s)).map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: fixNames(s.text.trim()) })),
    };
  }
  if (process.env.CALLS_STT_PROVIDER && process.env.CALLS_STT_PROVIDER !== 'groq') throw new Error('unknown_stt_provider');
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error('groq_not_configured');
  const base = (process.env.GROQ_STT_URL || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
  const ext = contentType.includes('mp4') || contentType.includes('m4a') || contentType.includes('aac') ? 'm4a'
    : contentType.includes('ogg') ? 'ogg' : contentType.includes('wav') ? 'wav' : 'webm';
  const form = new FormData();
  form.set('file', new Blob([audio], { type: contentType }), `chunk.${ext}`);
  form.set('model', process.env.GROQ_STT_MODEL || 'whisper-large-v3-turbo');
  form.set('response_format', 'verbose_json');
  form.set('temperature', '0');
  // Nombres propios (empresas, personas del chat) mejoran la ortografía: «Xertify», «chaggu».
  if (prompt) form.set('prompt', prompt.slice(0, 800));
  const res = await fetch(`${base}/audio/transcriptions`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(30_000) });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`groq_${res.status}:${String(j?.error?.message ?? '').slice(0, 200)}`);
  const segs: any[] = Array.isArray(j.segments) ? j.segments : [{ start: 0, end: j.duration ?? 0, text: j.text ?? '' }];
  return {
    language: j.language ?? null,
    segments: segs.filter(keepSegment).map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: fixNames(String(s.text).trim()) })),
  };
}
