/** Entrar desde el enlace de un correo o desde Google, también donde ya hay una sesión abierta (docs/REGISTRO.md). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorage } from '../src/storage.ts';

const sockets = vi.hoisted(() => [] as { closed: boolean; heard: boolean }[]);
vi.mock('socket.io-client', () => ({ io: () => {
  const s = { closed: false, heard: true, connected: false, on() { return s; }, emit() {}, removeAllListeners() { s.heard = false; }, disconnect() { s.closed = true; } };
  sockets.push(s);
  return s;
} }));
const { TieComsClient } = await import('../src/client.ts');

const json = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const auth = (id: string, more = {}) => ({ accessToken: `A-${id}`, accessExpiresAt: new Date(Date.now() + 900_000).toISOString(), refreshToken: `R-${id}`, sessionId: 's', user: { id }, ...more });
const waiting = { clientMessageId: 'm1', conversationId: 'c1', body: 'sin red', replyTo: null, createdAt: '2026-12-23T00:00:00Z', attempts: 0, status: 'pending', nextAttemptAt: Infinity };

let sent: { path: string; body: any }[], storage: MemoryStorage, secrets: { value: string | null };
/** Un cliente donde Ana ya había entrado, con un mensaje suyo por enviar. */
async function open(answers: Record<string, unknown>, signedIn = true) {
  storage = new MemoryStorage(); secrets = { value: 'R-vieja' };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    const path = new URL(url).pathname.replace('/api/v1', '');
    if (init?.body) sent.push({ path, body: JSON.parse(init.body) });
    if (path === '/bootstrap') { sent.push({ path, body: null }); const id = init.headers.authorization.replace('Bearer A-', ''); return json(200, { me: { id, dndUntil: null }, conversations: [], organizations: [] }); }
    return path in answers ? json(200, answers[path]) : json(200, {});
  }));
  const c = new TieComsClient({ baseUrl: 'http://api.invalid', platform: 'macos', deviceName: 'test', storage, secrets: { get: async () => secrets.value, set: async (t: string | null) => { secrets.value = t; } } });
  if (signedIn) {
    await storage.set('u:ana:outbox', [waiting]);
    await (c as any).applyAuth(auth('ana'));
    await (c as any).afterLogin();
  }
  sent = [];
  return c;
}
beforeEach(() => { sent = []; sockets.length = 0; });
afterEach(() => vi.unstubAllGlobals());

describe('confirmar la cuenta', () => {
  it('solo dice que entra con la empresa cuando la persona lo escogió', async () => {
    const c = await open({ '/auth/signup/confirm': auth('beto', { next: '/c/1' }) }, false);
    expect(await c.confirmSignup('llave')).toEqual({ next: '/c/1' });
    expect(sent[0]!.body).toMatchObject({ token: 'llave' });
    expect(sent[0]!.body).not.toHaveProperty('join');
    await c.confirmSignup('llave', { join: true });
    expect(sent.filter((x) => x.path === '/auth/signup/confirm')[1]!.body.join).toBe(true);
  });
  it('manda lo que guardó esta app, o la contraseña que escribe quien abre el enlace en otro lado', async () => {
    const c = await open({ '/auth/signup/confirm': auth('beto') }, false), body = () => sent.filter((x) => x.path === '/auth/signup/confirm').at(-1)!.body;
    await c.confirmSignup('llave', { key: 'al-azar' });
    expect(body()).toMatchObject({ key: 'al-azar' }); expect(body()).not.toHaveProperty('password');
    await c.confirmSignup('llave', { key: 'de-otra-solicitud', password: 'una-clave-larga' });
    expect(body()).toMatchObject({ password: 'una-clave-larga' }); expect(body()).not.toHaveProperty('key');
  });
  it('donde estaba otra persona, lo de ella se va entero antes de que entre la nueva', async () => {
    const c = await open({ '/auth/signup/confirm': auth('beto') }), seen: (string | null)[] = [];
    c.subscribe(() => { const id = c.getState().data?.me.id ?? null; if (seen.at(-1) !== id) seen.push(id); });
    expect(c.getState().pending).toHaveLength(1);
    expect(await c.confirmSignup('llave')).toEqual({ next: null });
    // Pasa por «sin sesión»: ahí la app olvida los borradores y lo que había en pantalla.
    expect(seen).toEqual([null, 'beto']);
    expect(c.getState()).toMatchObject({ status: 'ready', pending: [], data: { me: { id: 'beto' } } });
    expect(await storage.get('u:ana:outbox')).toBeFalsy();
    expect(secrets.value).toBe('R-beto');
    expect(sockets).toMatchObject([{ closed: true, heard: false }, { closed: false }]);
  });
});

describe('cambiar la contraseña olvidada', () => {
  it('con mi sesión abierta ahí mismo vuelve a quedar conectada, y lo que tenía por enviar sigue', async () => {
    const c = await open({ '/auth/password/reset': auth('ana') });
    expect(sockets).toHaveLength(1);
    await c.resetPassword('llave', 'una-clave-larga');
    expect(sent[0]).toMatchObject({ path: '/auth/password/reset', body: { token: 'llave', password: 'una-clave-larga' } });
    // El servidor cerró las demás sesiones, también la de esta pestaña: esa conexión no vuelve sola.
    expect(sockets).toMatchObject([{ closed: true, heard: false }, { closed: false, heard: true }]);
    expect(c.getState().pending).toMatchObject([{ clientMessageId: 'm1' }]);
    expect(await storage.get('u:ana:outbox')).toHaveLength(1);
  });
  it('pedir el enlace manda el correo en el cuerpo, nunca en la dirección', async () => {
    const c = await open({ '/auth/password/forgot': { ok: true } }, false);
    await c.passwordForgot('ana@ejemplo.test', 'es');
    expect(sent).toEqual([{ path: '/auth/password/forgot', body: { email: 'ana@ejemplo.test', lang: 'es' } }]);
    expect(vi.mocked(fetch).mock.calls.every(([u]) => !String(u).includes('ana'))).toBe(true);
  });
});

it('al volver de Google cuenta lo que el servidor manda decir, y si no hay nada, nada', async () => {
  const c = await open({ '/auth/sso/exchange': auth('ana', { notice: 'password_cleared' }) }, false);
  await storage.set('sso:verifier', 'v');
  expect(await c.ssoComplete('x')).toEqual({ notice: 'password_cleared' });
  const d = await open({ '/auth/sso/exchange': auth('ana') }, false);
  await storage.set('sso:verifier', 'v');
  expect(await d.ssoComplete('x')).toEqual({ notice: null });
});

it('«¿Es la tuya?»: si cambió mi empresa se vuelve a pedir todo; si solo quedó pedido, no', async () => {
  const input = { mine: true, orgId: 'o1' };
  for (const [done, reloads] of [['asked', 0], ['joined', 1], ['created', 1]] as const) {
    const c = await open({ '/me/company-match': { match: null, done, orgId: 'o1' } });
    expect((await c.answerCompanyMatch(input)).done).toBe(done);
    expect(sent.filter((x) => x.path === '/bootstrap')).toHaveLength(reloads);
  }
});
