/** Dos pestañas del mismo navegador comparten la cookie: si en una entra otra persona, la otra no puede seguir escribiendo con el nombre equivocado (CH125). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../src/storage.ts';

const sockets = vi.hoisted(() => [] as { heard: Record<string, (x?: any) => unknown>; connects: number; closed: boolean; connected: boolean; [k: string]: unknown }[]);
vi.mock('socket.io-client', () => ({ io: () => {
  const s: any = { heard: {}, connects: 0, closed: false, connected: false, on(e: string, fn: any) { s.heard[e] = fn; return s; }, emit() {}, removeAllListeners() { s.heard = {}; }, connect() { s.connects++; }, disconnect() { s.closed = true; } };
  sockets.push(s);
  return s;
} }));
const { TieComsClient } = await import('../src/client.ts');

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const auth = (id: string) => ({ accessToken: `A-${id}`, accessExpiresAt: new Date(Date.now() + 900_000).toISOString(), sessionId: `s-${id}`, user: { id, name: id === 'caro' ? 'Caro Ruiz' : 'Beto Díaz' } });

/** El navegador: de quién es la cookie ahora, qué sesiones siguen abiertas y qué mensajes recibió el servidor. */
let cookie: string | null, alive: Set<string>, got: { by: string; body: string }[], notices: any[], storage: MemoryStorage;
beforeEach(() => {
  vi.useFakeTimers(); vi.spyOn(Math, 'random').mockReturnValue(0.5);
  sockets.length = 0; cookie = 'beto'; alive = new Set(['beto']); got = []; notices = []; storage = new MemoryStorage();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    const path = new URL(url).pathname.replace('/api/v1', ''), by = String(init?.headers?.authorization ?? '').replace('Bearer A-', '');
    if (path === '/auth/refresh') return cookie ? json(200, auth(cookie)) : json(401);
    if (path === '/auth/login') { cookie = JSON.parse(init.body).email; alive.add(cookie!); return json(200, auth(cookie!)); }
    if (!alive.has(by)) return json(401, { error: { code: 'unauthorized' } });
    if (path === '/bootstrap') return json(200, { me: { id: by, name: by, dndUntil: null }, conversations: [{ id: 'charla', lastMessageSeq: 0, lastEventSeq: 0, lastReadSeq: 0, historyFromSeq: 0 }], organizations: [], people: [] });
    if (path === '/conversations/charla/messages' && init.method === 'POST') { const m = JSON.parse(init.body); got.push({ by, body: m.body }); return json(200, { message: { id: m.clientMessageId, seq: got.length, conversationId: 'charla', authorId: by, kind: 'text', body: m.body, clientMessageId: m.clientMessageId, createdAt: new Date().toISOString() } }); }
    return json(200, {});
  }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const tab = async () => {
  const c: any = new TieComsClient({ baseUrl: 'http://api.invalid', platform: 'web', deviceName: 'prueba', storage, onNotice: (n: any) => { if (n.kind !== 'devices') notices.push(n); } });
  void c.start(); await settle(5000);
  return c;
};
/** En la otra pestaña sale Beto y entra Caro. */
const swap = () => { alive = new Set(['caro']); cookie = 'caro'; };
const unsent = async () => ((await storage.get<any[]>('u:beto:outbox')) ?? []).map((p) => p.body);

describe('en otra pestaña entró otra persona', () => {
  it('lo que escribo en esta no sale con el nombre de ella: la pestaña se cierra, lo dice y lo guarda', async () => {
    const c = await tab();
    expect(c.getState()).toMatchObject({ status: 'ready', data: { me: { id: 'beto' } } });
    swap();
    await c.send('charla', 'renuncio el viernes'); await settle(60_000);
    expect(got).toEqual([]);
    expect(c.getState()).toMatchObject({ status: 'anonymous', data: null, pending: [] });
    expect(notices).toEqual([{ kind: 'otherAccount', name: 'Caro Ruiz', unsent: 1 }]);
    expect(await unsent()).toEqual(['renuncio el viernes']);
    // De lo demás de Beto no queda nada en el navegador donde ahora está Caro.
    expect(await storage.get('u:beto:boot')).toBeUndefined();
    // Cuando vuelve a entrar, sale firmado por él.
    await c.login('beto', 'x'); await settle(1000);
    expect(got).toEqual([{ by: 'beto', body: 'renuncio el viernes' }]);
    expect(await unsent()).toEqual([]);
  });
  it('ninguna petición sale con la sesión de ella, tampoco la que estaba esperando', async () => {
    const c = await tab();
    swap();
    await expect(c.request('/anon/conversations/charla/messages', { method: 'POST', json: {} })).rejects.toMatchObject({ code: 'session_changed' });
    const used = vi.mocked(fetch).mock.calls.filter(([, i]: any) => i?.headers?.authorization === 'Bearer A-caro');
    expect(used).toEqual([]);
  });
  it('se nota en cuanto el servidor corta la conexión, sin esperar a que escriba', async () => {
    const c = await tab(), s = sockets[0]!;
    swap();
    s.heard.disconnect!('io server disconnect');
    await settle(1000);
    expect(s.connects).toBe(1);
    // El servidor no deja entrar a esa sesión.
    void s.heard.connect_error!(new Error('unauthorized')); await settle(1000);
    expect(c.getState().status).toBe('anonymous');
    expect(notices).toMatchObject([{ kind: 'otherAccount', name: 'Caro Ruiz', unsent: 0 }]);
  });
  it('si la abrí sin señal y escribí, tampoco: queda guardado para mí', async () => {
    const first = await tab(); await first.persist();
    const c: any = new TieComsClient({ baseUrl: 'http://api.invalid', platform: 'web', deviceName: 'prueba', storage, onNotice: (n: any) => { notices.push(n); } });
    const online = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    void c.start(); await settle(20_000);
    expect(c.getState()).toMatchObject({ status: 'ready', connection: 'offline', data: { me: { id: 'beto' } } });
    await c.send('charla', 'llego tarde');
    swap(); vi.stubGlobal('fetch', online);
    await c.resync(); await settle(60_000);
    expect(got).toEqual([]);
    expect(c.getState().status).toBe('anonymous');
    expect(notices.at(-1)).toMatchObject({ kind: 'otherAccount', unsent: 1 });
    expect(await unsent()).toEqual(['llego tarde']);
  });
  it('al abrir la app solo se había pintado lo último de este equipo: sigue con la cuenta de ahora, sin avisos', async () => {
    const first = await tab(); await first.persist();
    swap();
    const c = await tab(); await settle(1000);
    expect(c.getState()).toMatchObject({ status: 'ready', data: { me: { id: 'caro' } } });
    expect(notices).toEqual([]);
    expect(await storage.get('u:beto:boot')).toBeUndefined();
  });
});

describe('el servidor me saca de la conexión, y de eso socket.io no vuelve solo', () => {
  it('la app vuelve a conectarse, cada vez con más espera si sigue sacándome', async () => {
    const c = await tab(), s = sockets[0]!;
    s.heard.disconnect!('io server disconnect'); await settle(1000);
    expect(s.connects).toBe(1);
    s.heard.disconnect!('io server disconnect'); await settle(1000);
    expect(s.connects).toBe(1);
    await settle(1000);
    expect(s.connects).toBe(2);
    s.heard.ready!();
    s.heard.disconnect!('io server disconnect'); await settle(1000);
    expect(s.connects).toBe(3);
    // Sin red se encarga socket.io.
    s.heard.disconnect!('transport close'); await settle(60_000);
    expect(s.connects).toBe(3);
    expect(c.getState().status).toBe('ready');
  });
  it('la misma persona salió y volvió a entrar en otra pestaña: esta sigue, con la sesión nueva', async () => {
    const c = await tab(), s = sockets[0]!;
    void s.heard.connect_error!(new Error('unauthorized')); await settle(2000);
    expect(s.connects).toBe(1);
    expect(c.getState().status).toBe('ready');
    expect(notices).toEqual([]);
  });
  it('salí en otra pestaña: esta también se cierra', async () => {
    const c = await tab(), s = sockets[0]!;
    cookie = null; alive.clear();
    void s.heard.connect_error!(new Error('unauthorized')); await settle(2000);
    expect(c.getState().status).toBe('anonymous');
    expect(s.connects).toBe(0);
  });
});
