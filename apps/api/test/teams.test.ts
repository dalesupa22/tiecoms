/**
 * Microsoft Teams en chaggu (docs/TEAMS.md). Necesita el API (API_URL) con TEAMS_ENABLED=true y TEAMS_MS_* apuntando a
 * test/fake-teams.mjs (FAKE_TEAMS). Esto NO prueba OAuth ni permisos reales de Microsoft.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { teamsText, toChatDTO, validChatId } from '../src/modules/teams.ts';

const API = process.env.API_URL ?? 'http://localhost:3097';
const FAKE = process.env.FAKE_TEAMS ?? 'http://localhost:59398';
const run = randomUUID().slice(0, 8);
const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let json: any = {};
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}
async function signup(name: string): Promise<string> {
  const res = await fetch(`${API}/api/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: JSON.stringify({
    name, email: `${name.toLowerCase()}.teams.${run}@example.com`, password: 'clave-segura-123', orgName: `${name} SAS ${run}`,
    device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' },
  }) });
  const j: any = await res.json();
  expect(res.status).toBe(200);
  return j.accessToken;
}
/** Empieza la conexión y sigue al Microsoft falso hasta la vuelta a /teams. */
async function startAndReturn(token: string, verifier: string) {
  const start = await call('/teams/connect', { token, body: { platform: 'web', proofChallenge: hash(verifier) } });
  expect(start.status).toBe(200);
  const auth = await fetch(start.json.url, { redirect: 'manual' });
  const cb = await fetch(auth.headers.get('location')!, { redirect: 'manual' });
  expect(cb.status).toBe(302);
  return new URL(cb.headers.get('location')!);
}

describe('utilidades (sin API)', () => {
  it('pasa el HTML de Teams a texto', () => {
    expect(teamsText({ contentType: 'html', content: '<p>Hola <img src="x"> &amp; <b>bienvenido</b></p>' })).toBe('Hola 📷 & bienvenido');
    expect(teamsText({ contentType: 'text', content: '  hola  ' })).toBe('hola');
  });
  it('solo acepta ids de chat de Teams', () => {
    expect(validChatId('19:abc_def@thread.v2')).toBe('19:abc_def@thread.v2');
    expect(validChatId('48:notes')).toBe('48:notes');
    expect(() => validChatId('../me/messages')).toThrow();
    expect(() => validChatId('19:a/b')).toThrow();
    expect(() => validChatId('19:a?x=1')).toThrow();
  });
  it('arma el título, el sin leer y la vista previa', () => {
    const me = { id: 'u-me', name: 'Yo' };
    const base = { id: '19:x@unq.gbl.spaces', chatType: 'oneOnOne', members: [{ userId: 'u-me', displayName: 'Yo' }, { userId: 'u-j', displayName: 'James Q' }] };
    const last = { createdDateTime: '2026-12-07T10:00:00Z', from: { user: { id: 'u-j', displayName: 'James Q' } }, body: { contentType: 'text', content: 'hola' }, messageType: 'message' };
    const unread = toChatDTO({ ...base, lastMessagePreview: last, viewpoint: { lastMessageReadDateTime: '2026-12-07T09:00:00Z' } }, me);
    expect(unread).toMatchObject({ title: 'James Q', kind: 'oneOnOne', unread: true, lastPreview: 'hola', members: ['James Q'] });
    expect(toChatDTO({ ...base, lastMessagePreview: last, viewpoint: { lastMessageReadDateTime: '2026-12-07T11:00:00Z' } }, me).unread).toBe(false);
    const mine = toChatDTO({ ...base, lastMessagePreview: { ...last, from: { user: { id: 'u-me' } } }, viewpoint: {} }, me);
    expect(mine).toMatchObject({ unread: false, lastFromMe: true, lastPreview: 'Tú: hola' });
    expect(toChatDTO({ id: '48:notes', chatType: 'group', members: [{ userId: 'u-me', displayName: 'Yo' }] }, me).title).toBe('Yo (tú)');
  });
});

describe('Teams con el API', () => {
  it('sin conectar avisa y no deja leer', async () => {
    const tk = await signup('Sinteams');
    const c = await call('/teams/connection', { token: tk });
    expect(c.json).toMatchObject({ available: true, status: 'none' });
    expect((await call('/teams/chats', { token: tk })).status).toBe(409);
  });

  it('conecta con recibo y prueba, lista chats, lee, responde y marca leído', async () => {
    const tk = await signup('Teamsuno');
    const verifier = randomBytes(32).toString('base64url');
    const back = await startAndReturn(tk, verifier);
    expect(back.pathname).toBe('/teams');
    const receipt = back.searchParams.get('receipt')!;
    expect(receipt).toMatch(/^[\w-]{43}$/);
    // El recibo solo sirve con la prueba del navegador que empezó, y una sola vez.
    expect((await call('/teams/connect/confirm', { token: tk, body: { receipt, proofVerifier: randomBytes(32).toString('base64url') } })).status).toBe(409);
    const back2 = await startAndReturn(tk, verifier);
    const ok = await call('/teams/connect/confirm', { token: tk, body: { receipt: back2.searchParams.get('receipt'), proofVerifier: verifier } });
    expect(ok.json).toEqual({ ok: true, accountEmail: 'pruebas@xertify.example' });
    expect((await call('/teams/connect/confirm', { token: tk, body: { receipt: back2.searchParams.get('receipt'), proofVerifier: verifier } })).status).toBe(409);

    expect((await call('/teams/connection', { token: tk })).json).toMatchObject({ status: 'active', accountEmail: 'pruebas@xertify.example', displayName: 'Xertify Pruebas' });

    const list = await call('/teams/chats?fresh=1', { token: tk });
    expect(list.status).toBe(200);
    expect(list.json.chats.map((c: any) => c.title)).toEqual(['James Quintero Olaya', 'Comité credenciales']);
    const james = list.json.chats[0];
    expect(james).toMatchObject({ kind: 'oneOnOne', unread: true, lastPreview: 'Hola 📷 & bienvenido', inboxPlace: null });
    expect(list.json.chats[1]).toMatchObject({ kind: 'group', memberCount: 3, unread: false });

    const id = encodeURIComponent(james.id);
    const msgs = await call(`/teams/chats/${id}/messages`, { token: tk });
    expect(msgs.status).toBe(200);
    expect(msgs.json.messages.map((m: any) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(msgs.json.messages[0]).toMatchObject({ fromMe: true, body: 'James hola', author: 'Xertify Pruebas' });
    expect(msgs.json.messages[2].system).toBe(true);
    expect(msgs.json.messages[3]).toMatchObject({ fromMe: false, author: 'James Quintero Olaya', attachments: [{ name: 'Propuesta.pdf', url: 'https://xertify.sharepoint.com/Propuesta.pdf' }] });

    const grp = await call(`/teams/chats/${encodeURIComponent('19:grupo@thread.v2')}/messages`, { token: tk });
    expect(grp.json.messages[1]).toMatchObject({ deleted: true, body: '' });

    const sent = await call(`/teams/chats/${id}/messages`, { token: tk, body: { text: 'Hola James <b>\nsegunda línea' } });
    expect(sent.status).toBe(200);
    expect(sent.json).toMatchObject({ fromMe: true, body: 'Hola James <b>\nsegunda línea' });
    const out = await (await fetch(`${FAKE}/sent`)).json() as any[];
    expect(out.at(-1)).toEqual({ chatId: james.id, body: { contentType: 'html', content: 'Hola James &lt;b&gt;<br>segunda línea' } });

    expect((await call(`/teams/chats/${id}/read`, { token: tk, body: {} })).json).toEqual({ ok: true });
    const reads = await (await fetch(`${FAKE}/read`)).json() as any[];
    expect(reads.at(-1)).toEqual({ chatId: james.id, user: { id: 'u-me', tenantId: 'tenant-x' } });

    // Bandeja de chaggu: llevar el chat a DMs y fijarlo.
    const pref = await call(`/teams/chats/${id}`, { method: 'PATCH', token: tk, body: { kind: 'oneOnOne', title: 'James', inboxPinned: true } });
    expect(pref.json).toMatchObject({ inboxPlace: 'dms' });
    expect(pref.json.inboxPinnedAt).toBeTruthy();
    const again = await call('/teams/chats', { token: tk });
    expect(again.json.chats.find((c: any) => c.id === james.id)).toMatchObject({ inboxPlace: 'dms', unread: false });

    // Ids raros nunca llegan a Graph.
    expect((await call(`/teams/chats/${encodeURIComponent('../me')}/messages`, { token: tk })).status).toBe(400);
    expect((await call(`/teams/chats/${id}/messages`, { token: tk, body: { text: '   ' } })).status).toBe(400);

    // Otra persona no ve los chats de esta.
    const other = await signup('Teamsdos');
    expect((await call(`/teams/chats/${id}/messages`, { token: other })).status).toBe(409);

    // Desconectar borra el token y lo decidido.
    expect((await call('/teams/connection', { method: 'DELETE', token: tk })).json).toEqual({ ok: true });
    expect((await call('/teams/connection', { token: tk })).json.status).toBe('none');
    expect((await call('/teams/chats', { token: tk })).status).toBe(409);
  });

  it('si la organización pide aprobación del administrador vuelve con admin_consent', async () => {
    const tk = await signup('Teamsadmin');
    const start = await call('/teams/connect', { token: tk, body: { platform: 'web', proofChallenge: hash(randomBytes(32).toString('base64url')) } });
    const state = new URL(start.json.url).searchParams.get('state')!;
    expect(state.startsWith('teams_')).toBe(true);
    const cb = await fetch(`${API}/api/v1/auth/microsoft/callback?${new URLSearchParams({ state, error: 'access_denied', error_description: 'AADSTS90094: Admin consent required' })}`, { redirect: 'manual' });
    const back = new URL(cb.headers.get('location')!);
    expect(back.pathname).toBe('/teams');
    expect(back.searchParams.get('error')).toBe('admin_consent');
    expect(back.searchParams.get('receipt')).toBeNull();
  });
});
