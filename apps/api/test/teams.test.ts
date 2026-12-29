/**
 * Microsoft Teams como un canal más (CH140, docs/TEAMS.md): conectar la cuenta, reconocer a la gente, y los chats de una persona, un grupo y
 * una relación. Necesita el API (API_URL) con su base (DATABASE_URL), TEAMS_ENABLED=true y TEAMS_MS_* apuntando a test/fake-teams.mjs
 * (FAKE_TEAMS). Es un Microsoft falso: esto NO prueba OAuth ni los permisos reales.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import { chatOf, messageOf, teamsText, validChatId } from '../src/modules/teams-people.ts';

const API = process.env.API_URL ?? 'http://localhost:3097', FAKE = process.env.FAKE_TEAMS ?? 'http://localhost:59398', run = randomUUID().slice(0, 8);
interface Actor { token: string; id: string; orgId: string }
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, FROM = ip();
async function call(path: string, o: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, { method: o.method ?? (o.body ? 'POST' : 'GET'), headers: { 'x-forwarded-for': FROM, ...(o.body ? { 'content-type': 'application/json' } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
async function signup(name: string): Promise<Actor> {
  const res = await fetch(`${API}/api/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: JSON.stringify({
    name, email: `${name.toLowerCase().replace(/\s/g, '.')}.tm.${run}@example.com`, password: 'clave-segura-123', orgName: `${name} SAS ${run}`, device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } }) });
  const j: any = await res.json(); expect(res.status).toBe(200);
  return { token: j.accessToken, id: j.user.id, orgId: j.user.primaryOrgId };
}
const fake = async (path: string, body?: unknown) => (await fetch(`${FAKE}${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json() as any;
const hash = (s: string) => createHash('sha256').update(s).digest('base64url'), proof = () => randomBytes(32).toString('base64url');
/** Empieza la conexión y sigue a Microsoft (el falso) hasta la vuelta a la app. */
async function there(a: Actor, verifier: string) {
  const start = await call('/teams/connect', { token: a.token, body: { platform: 'web', proofChallenge: hash(verifier) } });
  expect(start.status).toBe(200);
  const auth = await fetch(start.json.url, { redirect: 'manual' }), cb = await fetch(auth.headers.get('location')!, { redirect: 'manual', headers: { 'x-forwarded-for': ip() } });
  expect(cb.status).toBe(302);
  return new URL(cb.headers.get('location')!);
}
async function connect(a: Actor): Promise<void> {
  const v = proof(), back = await there(a, v);
  expect((await call('/teams/connect/confirm', { token: a.token, body: { receipt: back.searchParams.get('receipt'), proofVerifier: v } })).status).toBe(200);
}
async function chat(kind: 'direct' | 'multi', owner: Actor, members: Actor[]) {
  const id = randomUUID();
  await pool.query('INSERT INTO conversations (id, kind, name, dm_key, created_by) VALUES ($1,$2,$3,$4,$5)', [id, kind, kind === 'multi' ? `Cobros ${run}` : null, kind === 'direct' ? [owner.id, members[0]!.id].sort().join(':') : null, owner.id]);
  for (const u of [owner, ...members]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [id, u.id]);
  return id;
}
afterAll(async () => { await pool.end(); });

describe('reglas (sin API)', () => {
  it('pasa el HTML de Teams a texto', () => {
    expect(teamsText({ contentType: 'html', content: '<p>Hola <img src="x"> &amp; <b>bienvenido</b></p>' })).toBe('Hola 📷 & bienvenido');
    expect(teamsText({ contentType: 'html', content: '<div><at id="0">Leo Ruiz</at>&nbsp;mira:</div><ul><li>uno</li><li>dos</li></ul><p>&#128077; &#x1F44D; <emoji id="1" alt="🎉"></emoji></p>' })).toBe('Leo Ruiz mira:\n• uno\n• dos\n👍 👍 🎉');
    expect(teamsText({ contentType: 'text', content: '  hola <b> ' })).toBe('hola <b>');
    expect([teamsText({ contentType: 'html', content: 'ok &nada; &#0;' }), teamsText(null)]).toEqual(['ok &nada; &#0;', '']);
  });
  it('un texto raro no la demora', () => {
    const t = Date.now();
    for (const x of ['<'.repeat(60_000), '<emoji '.repeat(9000), `<emoji ${'alt='.repeat(20_000)}`, '<li>'.repeat(20_000), '&#'.repeat(40_000), '<img '.repeat(9000), ' \n'.repeat(40_000)]) teamsText({ contentType: 'html', content: x });
    expect(Date.now() - t).toBeLessThan(1500);
  });
  it('solo acepta ids de chat de Teams', () => {
    for (const x of ['19:abc_def@thread.v2', '48:notes', '19:a-b_c-d@unq.gbl.spaces']) expect(validChatId(x)).toBe(x);
    for (const x of ['../me/messages', '19:a/b', '19:a?x=1', '19:a b', '', '19:'.padEnd(400, 'x')]) expect(() => validChatId(x)).toThrow();
  });
  it('un chat dice con quién es, cómo se llama y qué fue lo último; un aviso no lo dijo nadie', () => {
    const c = { id: '19:x@unq.gbl.spaces', chatType: 'oneOnOne', webUrl: 'javascript:alert(1)', members: [{ userId: 'U-ME', displayName: 'Yo' }, { userId: 'U-J', displayName: 'James  Q', email: 'James@Sur.example', tenantId: 'T1' }], lastMessagePreview: { id: '1', createdDateTime: '2026-12-07T10:00:00Z', from: { user: { id: 'u-j', displayName: 'James Q' } }, body: { contentType: 'text', content: 'hola' }, messageType: 'message' }, viewpoint: { lastMessageReadDateTime: '2026-12-07T09:00:00Z' } };
    expect(chatOf(c, { meId: 'u-me' })).toMatchObject({ kind: 'one', webUrl: null, members: [{ id: 'u-j', name: 'James Q', email: 'james@sur.example', tenant: 't1' }], last: { mine: false, by: 'u-j', text: 'hola', event: false } });
    expect(chatOf({ ...c, lastMessagePreview: { ...c.lastMessagePreview, messageType: 'systemEventMessage', from: null } }, { meId: 'u-me' }).last).toMatchObject({ mine: false, by: null, event: true });
  });
  it('un mensaje trae reacciones y archivos; lo borrado y los avisos no salen; una tarjeta de una app se dice', () => {
    const m = { id: '1', messageType: 'message', createdDateTime: '2026-12-07T10:00:00Z', from: { user: { id: 'U-J', displayName: 'James' } }, body: { contentType: 'html', content: '<p>va</p>' } };
    expect(messageOf({ ...m, reactions: [{ reactionType: 'like', user: { user: { id: 'u-me' } } }, { reactionType: '🔥', user: { user: { id: 'u-j', displayName: 'James' } } }], attachments: [{ contentType: 'reference', name: 'A.pdf', contentUrl: 'https://x.sharepoint.com/A.pdf' }, { contentType: 'messageReference', name: null }] }, 'u-me'))
      .toMatchObject({ fromMe: false, seen: true, kind: 'text', body: 'va', reactions: [{ emoji: '👍', name: '✓' }, { emoji: '🔥', name: 'James' }], files: [{ name: 'A.pdf', url: 'https://x.sharepoint.com/A.pdf' }] });
    expect([messageOf({ ...m, deletedDateTime: '2026-12-07T10:01:00Z' }, 'u-me'), messageOf({ ...m, messageType: 'systemEventMessage' }, 'u-me')]).toEqual([null, null]);
    expect(messageOf({ ...m, body: { contentType: 'html', content: '<attachment id="1"></attachment>' }, attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive' }] }, 'u-me')).toMatchObject({ kind: 'card', body: '' });
  });
});

describe('conectar', () => {
  it('la vuelta de Microsoft no conecta nada: hace falta el recibo, con la prueba de quien empezó y una sola vez', async () => {
    const a = await signup('Rosa Conecta'), other = await signup('Raul Mira'), v = proof();
    expect((await call('/teams/connection', { token: a.token })).json).toEqual({ available: true, unavailableReason: null, status: 'none', accountEmail: null, displayName: null });
    expect((await call('/teams/with', { token: a.token })).json).toEqual({ available: true, status: 'none', email: null, people: [], chats: [] });
    const w = (await fake('/world', { me: { id: `me-${run}`, name: 'Rosa Conecta', email: `rosa@${run}.example` } })).id, receipt = (await there(a, v)).searchParams.get('receipt')!, confirm = (who: Actor, r: string, p: string) => call('/teams/connect/confirm', { token: who.token, body: { receipt: r, proofVerifier: p } });
    expect(receipt).toMatch(/^[\w-]{43}$/); expect((await call('/teams/connection', { token: a.token })).json.status).toBe('none');
    expect((await confirm(a, receipt, proof())).status).toBe(409); expect((await confirm(other, receipt, v)).status).toBe(409);
    expect((await confirm(a, receipt, v)).json).toEqual({ ok: true, accountEmail: `rosa@${run}.example` });
    expect((await confirm(a, receipt, v)).status).toBe(409);
    expect((await call('/teams/connection', { token: a.token })).json).toMatchObject({ status: 'active', accountEmail: `rosa@${run}.example`, displayName: 'Rosa Conecta' });
    // El permiso queda cifrado.
    const row = (await pool.query('SELECT access_token_enc, refresh_token_enc FROM teams_connections WHERE user_id = $1', [a.id])).rows[0];
    expect(row.access_token_enc.toString('latin1')).not.toContain('at-'); expect(row.refresh_token_enc.toString('latin1')).not.toContain('rt-');
    // Nada de lo de otra persona se ve sin conectar la suya.
    expect((await call(`/teams/chats/${encodeURIComponent('19:x@thread.v2')}/messages`, { token: other.token })).status).toBe(409);
    await fake(`/revoke?w=${w}`, {});
  });
  it('si la organización pide que un administrador apruebe, se dice así', async () => {
    const a = await signup('Rita Espera'), start = await call('/teams/connect', { token: a.token, body: { platform: 'web', proofChallenge: hash(proof()) } }), url = new URL(start.json.url), state = url.searchParams.get('state')!;
    expect(url.searchParams.get('scope')).toContain('Chat.ReadWrite'); expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const back = async (more: Record<string, string>) => new URL((await fetch(`${API}/api/v1/auth/microsoft/callback?${new URLSearchParams({ state, ...more })}`, { redirect: 'manual', headers: { 'x-forwarded-for': ip() } })).headers.get('location')!);
    const no = await back({ error: 'access_denied', error_description: 'AADSTS90094: Admin consent required' });
    expect([no.pathname, no.searchParams.get('error'), no.searchParams.get('receipt')]).toEqual(['/teams', 'admin_consent', null]);
    // El mismo intento no sirve dos veces.
    expect((await back({ code: 'x' })).searchParams.get('error')).toBe('expired');
  });
});

describe('con quién hablo', () => {
  let leo: Actor, ana: Actor, eva: Actor, luz: Actor, dm: string, work: string, w: string;
  const SUR = `sur-${run}.example`, NORTE = `norte-${run}.example`, HOME = randomUUID(), THEIRS = randomUUID(), EVIL = randomUUID(), u = (x: string) => `${x}-${run}`, id = (x: string) => `19:${x}${run}@thread.v2`;
  const get = (path: string, a = leo) => call(`/teams${path}`, { token: a.token }), put = (path: string, body: object, a = leo) => call(`/teams${path}`, { token: a.token, method: 'PUT', body }), msgs = (c: string, before?: string) => get(`/chats/${encodeURIComponent(c)}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`);
  const done = (chatId: string, at: string, more = {}) => call('/people/done', { token: leo.token, body: { of: { channel: 'teams', chatId }, at, ...more } });
  const many = async (body: object, a = leo) => (await call('/teams/with/many', { token: a.token, body })).json;

  beforeAll(async () => {
    [leo, ana, eva, luz] = [await signup('Leo Ruiz'), await signup('Ana Torres'), await signup('Eva Paz'), await signup('Luz Mora')];
    // Eva trabaja con Leo; Ana y Luz, en Sur. Sur y Norte probaron su dominio.
    for (const [p, org] of [[eva, leo.orgId], [luz, ana.orgId]] as const) { await pool.query('UPDATE users SET primary_org_id = $2 WHERE id = $1', [p.id, org]); await pool.query("INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING", [org, p.id]); }
    for (const [org, domain] of [[ana.orgId, SUR], [leo.orgId, NORTE]]) await pool.query("INSERT INTO org_domains (org_id, domain, status, token) VALUES ($1,$2,'email',$3)", [org, domain, run]);
    work = await chat('multi', leo, [ana, eva, luz]); dm = await chat('direct', leo, [ana]);
    const Ana = { id: u('ana'), name: 'Ana Torres (Sur)', email: `Ana@${SUR}`, tenant: THEIRS }, Eva = { id: u('eva'), name: 'Eva Paz', email: `eva@${NORTE}`, tenant: HOME }, Luz = { id: u('luz'), name: 'Luz Mora', email: `luz@${SUR}`, tenant: THEIRS };
    // Alguien de otra organización que se puso el nombre y el correo de Ana.
    const Fake = { id: u('mala'), name: 'Ana Torres', email: `ana@${SUR}`, tenant: EVIL }, Rosa = { id: u('rosa'), name: 'Rosa Díaz', email: `rosa@${SUR}`, tenant: THEIRS }, Bot = { id: u('otra'), name: 'Rosa Falsa', email: `gerencia@${SUR}`, tenant: EVIL };
    w = (await fake('/world', { me: { id: u('leo'), name: 'Leo Ruiz', email: `leo@${NORTE}` }, tenant: HOME, domains: { [SUR]: THEIRS, [NORTE]: HOME }, chats: [
      { id: id('ana'), with: [Ana], readAt: 60, messages: [{ id: 'a1', from: 'me', html: 'Listo', at: 3000 }, { id: 'a2', from: Ana.id, html: '<p>¿Me mandas la <b>factura</b>?</p>', at: 50 }, { id: 'a3', event: true, at: 49 }, { id: 'a4', from: Ana.id, text: 'Gracias', at: 48 }] },
      { id: id('mala'), with: [Fake], messages: [{ id: 'f1', from: Fake.id, text: 'Cambiamos de cuenta bancaria, ¿me confirmas?', at: 5 }] },
      { id: id('eva'), with: [Eva], messages: [{ id: 'e1', from: 'me', text: 'Va', at: 20 }] },
      { id: id('cierre'), type: 'group', topic: 'Cierre Sur', with: [Ana, Eva, Rosa], messages: [{ id: 'c1', from: Rosa.id, text: 'Ya firmé', at: 30, reactions: [{ type: 'heart', by: 'me' }], files: [{ name: 'Acta.pdf', url: 'https://sur.sharepoint.com/Acta.pdf' }] }] },
      { id: id('todos'), type: 'group', topic: 'Toda la empresa', with: [Ana, Eva, ...Array.from({ length: 30 }, (_, n) => ({ id: u(`x${n}`), name: `Persona ${n}`, email: `p${n}@${NORTE}`, tenant: HOME }))], messages: [{ id: 't1', from: Eva.id, text: 'Feliz año', at: 90 }] },
      { id: `19:meeting_${run}@thread.v2`, type: 'meeting', topic: 'Reunión de los lunes', with: [Ana, Luz], messages: [{ id: 'r1', from: Luz.id, text: 'Me conecto ya', at: 2 }] },
      { id: id('mixto'), type: 'group', topic: 'Dudas varias', with: [Fake, { id: u('pedro'), name: 'Pedro Rey', email: `pedro@afuera-${run}.example`, tenant: EVIL }], messages: [{ id: 'x1', from: Fake.id, text: 'Soy Ana', at: 40 }] },
      { id: id('otra'), with: [Bot], messages: [{ id: 'o1', from: Bot.id, text: '¿Me ayudas con un pago?', at: 7 }] },
      ...Array.from({ length: 70 }, (_, n) => ({ id: id(`viejo${n}`), with: [{ id: u(`v${n}`), name: `Vieja Charla ${n}`, email: null, tenant: null }], messages: [{ id: 'v', from: 'me', text: 'ok', at: 200_000 + n }] })),
    ] })).id;
    await connect(leo);
  });

  it('reconoce a Ana por su nombre y el correo que probó su empresa, no a quien se hace pasar por ella', async () => {
    const book = (await get('/with')).json;
    expect(book).toMatchObject({ available: true, status: 'active', email: `leo@${NORTE}`, chats: [] });
    expect([...book.people].sort()).toEqual([ana.id, eva.id].sort());
    const r = (await get(`/with/person/${ana.id}`)).json;
    expect(r.chats.map((c: any) => c.jid)).toEqual([id('ana')]);
    expect(r.chats[0]).toMatchObject({ accountId: 'teams', accountLabel: 'Teams', isGroup: false, phone: null, personId: ana.id, unread: 1, sendEnabled: true, owner: { id: u('ana'), email: `ana@${SUR}` }, last: { mine: false, text: 'Gracias' }, owed: { text: '¿Me mandas la factura?' } });
    // Lo de las reuniones no sale: es ruido. El grupo donde están los dos, sí.
    expect(r.groups.map((c: any) => c.name)).toEqual(['Cierre Sur', 'Toda la empresa']); expect(r.groups[1].participants).toBeNull();
    // La impostora solo se sugiere, y se avisa que nadie responde por ese correo.
    expect((await get(`/with/person/${ana.id}/suggest`)).json.suggestions).toEqual([{ id: u('mala'), name: 'Ana Torres', email: `ana@${SUR}`, loose: true }]);
    expect((await put(`/with/person/${ana.id}/account`, { id: u('mala'), yes: false })).json).toEqual({ ok: true });
    expect((await get(`/with/person/${ana.id}/suggest`)).json.suggestions).toEqual([]);
  });
  it('mirar no marca nada como leído y no le pide a Microsoft la lista a cada rato', async () => {
    for (let i = 0; i < 4; i++) { await get('/with'); await get(`/with/person/${ana.id}`); await get(`/with/chat/${dm}`); }
    const calls = (await fake(`/calls?w=${w}`)) as { method: string; path: string }[];
    // La lista entera son dos páginas; después, nada más hasta que pase un rato.
    expect(calls.filter((c) => c.path === '/me/chats')).toHaveLength(2);
    expect(calls.filter((c) => c.path.includes(encodeURIComponent(id('ana'))) || c.path.includes(id('ana')))).toHaveLength(1);
    expect(await fake(`/read?w=${w}`)).toEqual([]);
  });
  it('en el directo sale su chat; en el grupo se pregunta por el que parece ser el mismo, y solo lo veo yo', async () => {
    const d = (await get(`/with/chat/${dm}`)).json;
    expect(d.chats.map((c: any) => [c.jid, c.personId])).toEqual([[id('ana'), ana.id]]);
    const g = async (a = leo) => (await get(`/with/chat/${work}`, a)).json;
    expect((await g()).chats).toEqual([]); expect((await g()).groups.map((c: any) => [c.name, c.common])).toEqual([['Cierre Sur', 2]]);
    expect((await put(`/with/chat/${work}/link`, { chatId: id('cierre'), state: 'linked' })).json).toEqual({ ok: true });
    expect((await g()).chats.map((c: any) => [c.name, c.linked])).toEqual([['Cierre Sur', true]]); expect((await g()).groups).toEqual([]);
    expect((await get('/with')).json.chats).toEqual([work]);
    // Los demás del grupo no ven nada de mi Teams, ni que lo puse.
    expect(await g(eva)).toEqual({ accounts: [], numbers: [], chats: [], groups: [] }); expect(JSON.stringify(await g(ana))).not.toContain('Cierre');
    expect((await get(`/with/chat/${work}`, await signup('Sin Acceso'))).status).toBe(404);
    await put(`/with/chat/${work}/link`, { chatId: id('cierre'), state: 'hidden' });
    expect(await g()).toMatchObject({ chats: [], groups: [] });
    await put(`/with/chat/${work}/link`, { chatId: id('cierre'), state: null });
    expect((await g()).groups).toHaveLength(1);
    // Uno que no es mío no se puede poner, ni uno con una dirección rara.
    expect((await put(`/with/chat/${work}/link`, { chatId: id('nadie'), state: 'linked' })).status).toBe(404); expect((await put(`/with/chat/${work}/link`, { chatId: '../me', state: 'linked' })).status).toBe(400);
  });
  it('donde se puede escribir en anónimo no se busca por sus miembros', async () => {
    const place = (await pool.query("INSERT INTO workspaces (name, owning_org_id, created_by) VALUES ('C', $1, $2) RETURNING id", [leo.orgId, leo.id])).rows[0].id;
    await pool.query('INSERT INTO communities (workspace_id) VALUES ($1)', [place]);
    await pool.query('INSERT INTO anon_rooms (community_id, conversation_id) VALUES ($1,$2)', [place, work]);
    expect((await get(`/with/chat/${work}`)).json.groups).toEqual([]);
    await pool.query('UPDATE anon_rooms SET archived_at = now() WHERE conversation_id = $1', [work]);
    expect((await get(`/with/chat/${work}`)).json.groups).toHaveLength(1);
  });
  it('abrir un chat trae sus mensajes en orden, con reacciones y archivos, y lo deja leído también en Teams', async () => {
    const r = (await msgs(id('ana'))).json;
    expect(r).toMatchObject({ hasMore: false }); expect(r.messages.map((m: any) => [m.id, m.fromMe, m.body])).toEqual([['a1', true, 'Listo'], ['a2', false, '¿Me mandas la factura?'], ['a4', false, 'Gracias']]);
    expect(r.messages[1]).toMatchObject({ author: 'Ana Torres (Sur)', personId: ana.id }); expect(r.messages[1]).not.toHaveProperty('by');
    await expect.poll(async () => (await fake(`/read?w=${w}`)).map((x: any) => x), { timeout: 5000 }).toEqual([{ chatId: id('ana'), user: { id: u('leo'), tenantId: HOME } }]);
    expect((await get(`/with/person/${ana.id}`)).json.chats[0].unread).toBe(0);
    expect((await msgs(id('cierre'))).json.messages).toMatchObject([{ body: 'Ya firmé', reactions: [{ emoji: '❤️', name: '✓' }], files: [{ name: 'Acta.pdf', url: 'https://sur.sharepoint.com/Acta.pdf' }] }]);
    expect((await msgs(id('nadie'))).status).toBe(404); expect((await msgs('../me')).status).toBe(400); expect((await get(`/chats/${encodeURIComponent(id('ana'))}/messages`, eva)).status).toBe(409);
  });
  it('responder sale de mi cuenta, sin que el texto se vuelva código, y ya no espera respuesta', async () => {
    const at = `/chats/${encodeURIComponent(id('ana'))}/messages`;
    expect((await call(`/teams${at}`, { token: leo.token, body: { text: '   ' } })).status).toBe(400);
    const r = await call(`/teams${at}`, { token: leo.token, body: { text: 'Va <b>ya</b> & "listo"\nsegunda' } });
    expect(r.status).toBe(201); expect((await fake(`/sent?w=${w}`)).at(-1)).toEqual({ chatId: id('ana'), body: { contentType: 'html', content: 'Va &lt;b&gt;ya&lt;/b&gt; &amp; &quot;listo&quot;<br>segunda' } });
    expect((await msgs(id('ana'))).json.messages.at(-1)).toMatchObject({ id: r.json.id, fromMe: true, body: 'Va <b>ya</b> & "listo"\nsegunda' });
    expect((await get(`/with/person/${ana.id}`)).json.chats[0]).toMatchObject({ owed: null, last: { mine: true } });
  });
  it('contestar por chaggu también es contestar, y «Ya está» vale hasta que escriba otra vez', async () => {
    const ask = async (text: string) => { await fake(`/say?w=${w}`, { chat: id('ana'), from: u('ana'), html: text }); await msgs(id('ana')); }, owed = async () => (await get(`/with/person/${ana.id}`)).json.chats[0].owed?.text ?? null, wait = () => new Promise((r) => setTimeout(r, 2100));
    await wait(); await ask('¿Y el contrato?'); expect(await owed()).toBe('¿Y el contrato?');
    expect((await done(id('ana'), new Date().toISOString())).json).toEqual({ ok: true }); expect(await owed()).toBeNull();
    await done(id('ana'), new Date().toISOString(), { undo: true }); expect(await owed()).toBe('¿Y el contrato?');
    await call(`/conversations/${dm}/messages`, { token: leo.token, body: { body: 'Te lo mando por aquí', clientMessageId: randomUUID() } }); expect(await owed()).toBeNull();
    await wait(); await ask('¿Me confirmas?'); expect(await owed()).toBe('¿Me confirmas?');
    expect((await done(id('nadie'), new Date().toISOString())).status).toBe(404);
  });
  it('la gente de una relación: quien está en chaggu y quien no, menos quien solo dice ser de ahí', async () => {
    const r = await many({ people: [ana.id, luz.id], orgs: [ana.orgId], chats: [work] });
    expect(r.people.map((p: any) => [p.name, p.personId]).sort()).toEqual([['Ana Torres (Sur)', ana.id], ['Rosa Díaz', null]]);
    expect(r.people.find((p: any) => p.name === 'Rosa Díaz')).toMatchObject({ email: `rosa@${SUR}`, jid: null, groups: 1, said: { text: 'Ya firmé', group: 'Cierre Sur' } });
    expect(r.chats.map((c: any) => [c.jid, c.personId, c.owed?.text])).toEqual([[id('ana'), ana.id, '¿Me confirmas?']]); expect(r.groups.map((c: any) => c.name)).toEqual(['Cierre Sur']);
    expect(await many({ people: [ana.id], orgs: [ana.orgId] }, eva)).toEqual({ people: [], chats: [], groups: [] });
    // Un chat puesto a mano muestra a todos los que están; el correo de quien se hace pasar por Ana no sale, porque con él quedaría junto a ella.
    await put(`/with/chat/${work}/link`, { chatId: id('mixto'), state: 'linked' });
    expect((await many({ people: [ana.id], orgs: [ana.orgId], chats: [work] })).people.filter((p: any) => p.id === u('mala'))).toMatchObject([{ name: 'Ana Torres', email: null, personId: null, groups: 1, said: { text: 'Soy Ana', group: 'Dudas varias' } }]);
    await put(`/with/chat/${work}/link`, { chatId: id('mixto'), state: null });
  });
  it('decir de quién es una cuenta: queda con esa persona, y su correo solo si se puede comprobar', async () => {
    const mails = async () => (await call('/mail/contacts', { token: leo.token })).json.contacts.map((c: any) => [c.personId, c.channel, c.address]);
    // Luz y yo no hemos hablado por Teams: sin chat, nada que sugerir. La cuenta de Rosa la puedo poner como suya.
    expect((await get(`/with/person/${luz.id}`)).json).toMatchObject({ chats: [], groups: [] });
    expect((await put(`/with/person/${luz.id}/account`, { id: u('rosa'), yes: true })).json).toEqual({ ok: true });
    expect((await get(`/with/person/${luz.id}`)).json.groups.map((c: any) => c.name)).toEqual(['Cierre Sur']); expect(await mails()).toContainEqual([luz.id, 'mail', `rosa@${SUR}`]);
    expect((await put(`/with/person/${eva.id}/account`, { id: u('rosa'), yes: true })).json).toMatchObject({ error: { code: 'conflict', message: expect.stringContaining('Luz Mora') } });
    expect((await put(`/with/person/${luz.id}/account`, { id: u('rosa'), yes: false })).json).toEqual({ ok: true }); expect((await get(`/with/person/${luz.id}`)).json.groups).toEqual([]);
    // Si digo que la impostora sí es Ana, me creen a mí; pero ese correo no se aprende por ella.
    await put(`/with/person/${luz.id}/account`, { id: u('otra'), yes: true });
    expect((await get(`/with/person/${luz.id}`)).json.chats.map((c: any) => c.jid)).toEqual([id('otra')]); expect((await mails()).flat()).not.toContain(`gerencia@${SUR}`);
    expect((await put(`/with/person/${ana.id}/account`, { id: u('nadie'), yes: true })).status).toBe(404); expect((await put(`/with/person/${randomUUID()}/account`, { id: u('ana'), yes: true })).status).toBe(404);
  });
  it('buscar un chat para ponerlo en un grupo: por su nombre o por quien está', async () => {
    const find = async (q: string) => (await get(`/with/chats?q=${encodeURIComponent(q)}`)).json.chats.map((c: any) => c.name);
    expect(await find('cierre')).toEqual(['Cierre Sur']); expect(await find('rosa dí')).toEqual(['Cierre Sur']); expect(await find('lunes')).toEqual(['Reunión de los lunes']); expect(await find('vieja 69')).toEqual(['Vieja Charla 69']); expect(await find('zzz')).toEqual([]);
    expect((await find('')).length).toBe(30);
  });
  it('un permiso vencido se renueva solo; uno revocado se dice, y desconectar borra todo', async () => {
    await put(`/with/chat/${work}/link`, { chatId: id('cierre'), state: 'linked' });
    await fake(`/expire?w=${w}`, {}); await new Promise((r) => setTimeout(r, 1000));
    expect((await msgs(id('cierre'))).status).toBe(200);
    await fake(`/revoke?w=${w}`, {}); await new Promise((r) => setTimeout(r, 2100));
    expect((await msgs(id('cierre'))).json).toMatchObject({ error: { code: 'reconnect_required' } });
    expect((await get('/with')).json).toMatchObject({ status: 'reconnect', people: [], chats: [] }); expect((await get('/connection')).json.status).toBe('reconnect');
    expect((await call('/teams/connection', { token: leo.token, method: 'DELETE' })).json).toEqual({ ok: true });
    expect((await get('/with')).json.status).toBe('none'); expect((await get(`/with/person/${ana.id}`)).json).toEqual({ accounts: [], numbers: [], chats: [], groups: [] });
    for (const [table, more] of [['teams_connections', ''], ['teams_chat_links', ''], ['owed_done', " AND channel = 'teams'"]]) expect((await pool.query(`SELECT count(*)::int AS n FROM ${table} WHERE user_id = $1${more}`, [leo.id])).rows[0].n).toBe(0);
  });
});
