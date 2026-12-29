import { afterEach, describe, expect, it, vi } from 'vitest';
import { sttConfigured, transcribeChunk } from '../src/modules/call-stt.ts';

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Cloudflare Workers AI transcripción', () => {
  const account = 'a'.repeat(32);
  function configure() {
    vi.stubEnv('CALLS_STT_PROVIDER', 'cloudflare');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', account);
    vi.stubEnv('CLOUDFLARE_AI_API_TOKEN', 'test-token');
  }
  it('exige cuenta y token incluso si hay una clave Groq', () => {
    vi.stubEnv('CALLS_STT_PROVIDER', 'cloudflare');
    vi.stubEnv('GROQ_API_KEY', 'other-token');
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', account);
    vi.stubEnv('CLOUDFLARE_AI_API_TOKEN', '');
    expect(sttConfigured()).toBe(false);
    vi.stubEnv('CLOUDFLARE_AI_API_TOKEN', 'test-token');
    expect(sttConfigured()).toBe(true);
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '../invalid');
    expect(sttConfigured()).toBe(false);
  });
  it('envía audio base64 y contexto; conserva tiempos y filtra segmentos no confiables', async () => {
    configure();
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true, result: {
      text: 'hola', transcription_info: { language: 'es', duration: 4 }, segments: [
        { start: 0.25, end: 1.5, text: 'hola Certify' },
        { start: 2, end: 3, text: 'ruido', no_speech_prob: 0.9 },
      ],
    } }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await transcribeChunk(Buffer.from('audio de prueba'), 'audio/webm', 'un contexto');
    expect(result).toEqual({ language: 'es', segments: [{ start: 0.25, end: 1.5, text: 'hola Xertify' }] });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/@cf/openai/whisper-large-v3-turbo`);
    expect(init.headers.authorization).toBe('Bearer test-token');
    expect(JSON.parse(init.body)).toEqual({ audio: Buffer.from('audio de prueba').toString('base64'), task: 'transcribe', initial_prompt: 'un contexto' });
  });
  it('rechaza errores del proveedor sin propagar contenido sensible', async () => {
    configure();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: false, errors: [{ message: 'contenido sensible' }] }), { status: 403 })));
    await expect(transcribeChunk(Buffer.from('a'), 'audio/webm', '')).rejects.toThrow('cloudflare_stt_403');
  });
  it('mantiene compatible el proveedor falso y la configuración predeterminada Groq', async () => {
    vi.stubEnv('CALLS_STT_PROVIDER', 'fake');
    expect((await transcribeChunk(Buffer.from('texto:hola'), 'audio/webm', '')).segments[0]?.text).toBe('hola');
    vi.stubEnv('CALLS_STT_PROVIDER', '');
    vi.stubEnv('GROQ_API_KEY', 'test-token');
    expect(sttConfigured()).toBe(true);
  });
});

it('si falta el archivo privado, no usa claves ambientales de otra cuenta ni cambia de proveedor', async () => {
  vi.stubEnv('CALLS_STT_PROVIDER', 'cloudflare');
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'b'.repeat(32));
  vi.stubEnv('CLOUDFLARE_AI_API_TOKEN', 'ambient');
  vi.stubEnv('CALLS_CLOUDFLARE_FILE', '/missing/ch143-config');
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  expect(sttConfigured()).toBe(false);
  await expect(transcribeChunk(Buffer.from('audio'), 'audio/webm', '')).rejects.toThrow('cloudflare_stt_not_configured');
  expect(fetchMock).not.toHaveBeenCalled();
});
