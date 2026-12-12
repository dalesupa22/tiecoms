/** La sesión solo termina cuando el servidor rechaza el refresh; un 502, la red caída o un timeout no la cierran. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TieComsClient } from '../src/client.ts';

const auth = (rt = 'T1') => ({ accessToken: 'A', accessExpiresAt: new Date(Date.now() + 900_000).toISOString(), refreshToken: rt, sessionId: 's', user: { id: 'u' } });
const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function makeClient(stored: string | null = 'T0') {
  const secrets = { value: stored, get: vi.fn(async () => secrets.value), set: vi.fn(async (t: string | null) => { secrets.value = t; }) };
  const storage = { get: async () => null, set: async () => {}, del: async () => {}, clearPrefix: async () => {}, keys: async () => [] };
  const c: any = new TieComsClient({ baseUrl: 'http://api.invalid', platform: 'macos', deviceName: 'test', storage, secrets } as any);
  c.accessToken = 'viejo'; c.accessExp = Date.now() + 600_000;
  c.state = { ...c.state, status: 'ready', data: { me: { id: 'u' }, conversations: [] } };
  return { c, secrets };
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('refresh y cierre de sesión', () => {
  it('502 en el refresh (API reiniciando en un despliegue): reintenta, no cierra la sesión ni borra el refresh', async () => {
    vi.useFakeTimers();
    const { c, secrets } = makeClient();
    const fetch = vi.fn(async (url: string) => url.endsWith('/auth/refresh') ? json(502) : json(401, { error: { code: 'unauthorized' } }));
    vi.stubGlobal('fetch', fetch);
    const p = c.request('/me').catch((e: any) => e);
    await vi.runAllTimersAsync();
    const err = await p;
    expect(err.status).toBe(503);
    expect(fetch.mock.calls.filter(([u]) => String(u).endsWith('/auth/refresh'))).toHaveLength(3); // 1 + 2 reintentos
    expect(c.getState().status).toBe('ready');
    expect(secrets.value).toBe('T0');
  });

  it('sin red durante el refresh: tampoco cierra la sesión', async () => {
    vi.useFakeTimers();
    const { c } = makeClient();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { if (url.endsWith('/auth/refresh')) throw new TypeError('Failed to fetch'); return json(401); }));
    const p = c.request('/me').catch((e: any) => e);
    await vi.runAllTimersAsync();
    await p;
    expect(c.getState().status).toBe('ready');
  });

  it('el reintento tras un 502 se recupera con el par que devuelve el servidor', async () => {
    vi.useFakeTimers();
    const { c, secrets } = makeClient();
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      if (url.endsWith('/auth/refresh')) return ++refreshes === 1 ? json(502) : json(200, auth('T1'));
      return init?.headers?.authorization === 'Bearer A' ? json(200, { ok: true }) : json(401);
    }));
    const p = c.request('/me');
    await vi.runAllTimersAsync();
    expect(await p).toEqual({ ok: true });
    expect(secrets.value).toBe('T1');
  });

  it('401 del propio refresh: la sesión sí termina', async () => {
    const { c, secrets } = makeClient();
    vi.stubGlobal('fetch', vi.fn(async () => json(401, { error: { code: 'unauthorized' } })));
    await expect(c.request('/me')).rejects.toMatchObject({ status: 401 });
    expect(c.getState().status).toBe('anonymous');
    expect(secrets.value).toBeNull();
  });

  it('refresh aceptado pero la ruta insiste en 401 (credencial propia de esa ruta): no cierra la sesión', async () => {
    const { c } = makeClient();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/auth/refresh') ? json(200, auth()) : json(401, { error: { code: 'apple_invalid_credential' } })));
    await expect(c.request('/auth/apple/link/complete', { method: 'POST', json: {} })).rejects.toMatchObject({ status: 401 });
    expect(c.getState().status).toBe('ready');
  });

  it('los paneles en caché esperan la renovación inicial sin duplicar consultas ni recibir 401', async () => {
    const { c } = makeClient();
    c.accessToken = null;
    let resume!: (value: Response) => void;
    const pending = new Promise<Response>((resolve) => { resume = resolve; });
    const fetcher = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/auth/refresh')) return pending;
      expect(init.headers).toMatchObject({ authorization: 'Bearer A' });
      return json(200, {});
    });
    vi.stubGlobal('fetch', fetcher);
    const restoring = c.refresh();
    const requests = ['/events', '/topics', '/pins'].map((path) => c.request(path));
    await Promise.resolve();
    expect(fetcher).toHaveBeenCalledTimes(1);
    resume(json(200, auth()));
    await Promise.all([restoring, ...requests]);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('peticiones simultáneas comparten un único refresh', async () => {
    const { c } = makeClient();
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      if (url.endsWith('/auth/refresh')) { refreshes++; await new Promise((r) => setTimeout(r, 5)); return json(200, auth()); }
      return init?.headers?.authorization === 'Bearer A' ? json(200, { ok: true }) : json(401);
    }));
    await Promise.all([c.request('/a'), c.request('/b'), c.request('/c')]);
    expect(refreshes).toBe(1);
  });

  it('si el Llavero no guardó el refresh nuevo, la ventana sigue usando el bueno (no reenvía el rotado)', async () => {
    const { c, secrets } = makeClient();
    secrets.set.mockImplementation(async () => {}); // el guardado falla en silencio
    const sent: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
      if (url.endsWith('/auth/refresh')) { sent.push(JSON.parse(init.body).refreshToken); return json(200, auth(sent.length === 1 ? 'T1' : 'T2')); }
      return json(200, {});
    }));
    await c.refresh();
    await c.refresh();
    expect(sent).toEqual(['T0', 'T1']);
  });
});
