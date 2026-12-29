// PROVEEDOR FALSO (MOCK) de Microsoft Teams (login de Entra + los chats de Graph) para probar docs/TEAMS.md.
// No habla con Microsoft: probar con esto NO demuestra que OAuth o los permisos reales funcionen. Sí es igual de estricto que Graph en lo
// que dice su documentación: tope de 50 por página, un solo orden, el filtro solo por la misma fecha, y una petición por segundo.
//   node test/fake-teams.mjs 59398
// En el entorno del API (además de MICROSOFT_CLIENT_ID y _SECRET de mentira y TEAMS_ENABLED=true):
//   TEAMS_MS_AUTH=http://localhost:59398/auth TEAMS_MS_TOKEN=http://localhost:59398/token TEAMS_MS_API=http://localhost:59398/graph TEAMS_MS_LOGIN=http://localhost:59398/login
// Cada cuenta es un «mundo». POST /world lo cambia para quien conecte después: {me, tenant, domains: {dominio: organización}, chats: [{id,
//   type, topic, with: [{id, name, email, tenant}], readAt, messages: [{id, from, html, at, files, reactions, deleted, event}]}]}.
//   `from` es el id de alguien del chat, o 'me'. `at`: minutos hacia atrás, o una fecha.
// Todo lo que sigue es de un mundo (?w=<id>, o el último): GET /sent lo «enviado» · GET /read los chats marcados como leídos · GET /calls lo
//   que pidió el API · POST /say {chat, from, html} alguien escribe · POST /expire los permisos dejan de servir (401) · POST /revoke tampoco se renuevan.
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const port = Number(process.argv[2] ?? 59398);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const HOME = '11111111-1111-4111-8111-111111111111', OUT = '22222222-2222-4222-8222-222222222222';
const when = (at) => new Date(typeof at === 'number' ? Date.now() - at * 60_000 : at ?? Date.now()).toISOString();
const worlds = new Map(), codes = new Map(), tokens = new Map(), domains = new Map(), LIMITS = process.env.FAKE_TEAMS_LIMITS !== '0';
let next = null;

function world(spec) {
  const w = { id: randomUUID().slice(0, 8), me: { id: 'u-me', name: 'Xertify Pruebas', email: 'pruebas@xertify.example', ...spec.me }, tenant: spec.tenant ?? HOME, chats: [], sent: [], read: [], calls: [], revoked: false, last: new Map() };
  for (const [d, t] of Object.entries(spec.domains ?? {})) domains.set(d, t);
  for (const c of spec.chats ?? []) {
    const folks = [{ ...w.me, tenant: w.tenant }, ...(c.with ?? [])], user = (id) => { const u = folks.find((x) => x.id === (id === 'me' ? w.me.id : id)); return u ? { id: u.id, displayName: u.name, userIdentityType: 'aadUser' } : { id, displayName: 'Alguien que salió' }; };
    const message = (m, i) => ({
      id: String(m.id ?? 1_700_000_000_000 + i), messageType: m.event ? 'systemEventMessage' : 'message', createdDateTime: when(m.at), deletedDateTime: m.deleted ? when(m.at) : null, from: m.event ? null : { user: user(m.from) },
      body: { contentType: m.text != null ? 'text' : 'html', content: m.deleted ? '' : m.text ?? m.html ?? '<systemEventMessage/>' }, attachments: (m.files ?? []).map((f) => ({ id: randomUUID(), contentType: 'reference', name: f.name, contentUrl: f.url })),
      reactions: (m.reactions ?? []).map((r) => ({ reactionType: r.type, createdDateTime: when(m.at), user: { user: { id: r.by === 'me' ? w.me.id : r.by } } })),
    });
    w.chats.push({ id: c.id, chatType: c.type ?? 'oneOnOne', topic: c.topic ?? null, webUrl: c.webUrl ?? `https://teams.microsoft.com/l/chat/${encodeURIComponent(c.id)}/0`, readAt: c.readAt === undefined ? 0 : c.readAt, folks, user, message, messages: (c.messages ?? []).map(message).sort((a, b) => a.createdDateTime.localeCompare(b.createdDateTime)) });
  }
  worlds.set(w.id, w); next = w;
  return w;
}
const JAMES = { id: 'u-james', name: 'James Quintero Olaya', email: 'james@xertify.example', tenant: HOME }, ANA = { id: 'u-ana', name: 'Ana Forero', email: 'ana.forero@cliente.example', tenant: OUT };
world({ domains: { 'xertify.example': HOME, 'cliente.example': OUT }, chats: [
  { id: '19:james_me@unq.gbl.spaces', with: [JAMES], readAt: 60, messages: [
    { id: 'm1', from: 'me', html: '<p>James hola</p>', at: 2880 }, { id: 'm2', from: 'me', html: '<p>aqui haciendo una prueba de concepto</p>', at: 2879 }, { id: 'm3', event: true, at: 1440 },
    { id: 'm4', from: 'u-james', html: '<p>Hola <img src="x"> &amp; <b>bienvenido</b></p>', at: 10, files: [{ name: 'Propuesta.pdf', url: 'https://xertify.sharepoint.com/Propuesta.pdf' }] }] },
  { id: '19:grupo@thread.v2', type: 'group', topic: 'Comité credenciales', with: [JAMES, ANA], messages: [{ id: 'g1', from: 'u-ana', text: 'Listo el comité', at: 120 }, { id: 'g2', from: 'u-james', html: '', deleted: true, at: 119 }] },
] });

async function body(req) {
  let d = ''; for await (const c of req) d += c;
  if ((req.headers['content-type'] ?? '').includes('json')) { try { return JSON.parse(d || '{}'); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(d));
}
const send = (res, status, json, headers = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...headers }); res.end(status === 204 ? undefined : JSON.stringify(json)); };
const bad = (res, message) => send(res, 400, { error: { code: 'BadRequest', message } });
const dto = (w, c) => { const l = c.messages.at(-1); return {
  id: c.id, chatType: c.chatType, topic: c.topic, webUrl: c.webUrl, tenantId: w.tenant, viewpoint: { isHidden: false, lastMessageReadDateTime: c.readAt === null ? null : when(c.readAt) },
  members: c.folks.slice(0, 25).map((u) => ({ '@odata.type': '#microsoft.graph.aadUserConversationMember', id: randomUUID(), roles: ['owner'], userId: u.id, displayName: u.name, email: u.email ?? null, tenantId: u.tenant ?? w.tenant })),
  lastMessagePreview: l ? { id: l.id, createdDateTime: l.createdDateTime, isDeleted: !!l.deletedDateTime, messageType: l.messageType, body: l.body, from: l.from } : null }; };
/** Una petición por segundo a la misma cosa, como dicen los topes de Graph. */
const tooSoon = (w, key) => { const was = w.last.get(key) ?? 0, now = Date.now(); if (LIMITS && now - was < 900) return true; w.last.set(key, now); return false; };

http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${port}`), parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent), mine = worlds.get(u.searchParams.get('w')) ?? next;
  if (u.pathname === '/world' && req.method === 'POST') return send(res, 200, { id: world(await body(req)).id });
  if (u.pathname === '/sent') return send(res, 200, mine.sent);
  if (u.pathname === '/read') return send(res, 200, mine.read);
  if (u.pathname === '/calls') return send(res, 200, mine.calls);
  if (u.pathname === '/say' && req.method === 'POST') { const b = await body(req), c = mine.chats.find((x) => x.id === b.chat); if (!c) return bad(res, 'chat'); const m = c.message({ id: `s-${randomUUID().slice(0, 8)}`, from: b.from, html: b.html }, 0); c.messages.push(m); return send(res, 200, { id: m.id }); }
  if (u.pathname === '/expire' && req.method === 'POST') { for (const [t, w] of tokens) if (w === mine && t.startsWith('at-')) tokens.delete(t); return send(res, 200, {}); }
  if (u.pathname === '/revoke' && req.method === 'POST') { for (const [t, w] of tokens) if (w === mine) tokens.delete(t); mine.revoked = true; return send(res, 200, {}); }
  // De quién es un dominio: https://login.microsoftonline.com/<dominio>/v2.0/.well-known/openid-configuration
  if (parts[0] === 'login') { const t = domains.get(parts[1]); return t ? send(res, 200, { issuer: `https://login.microsoftonline.com/${t}/v2.0` }) : send(res, 400, { error: 'invalid_tenant' }); }
  if (parts[0] === 'auth') {
    const to = new URL(u.searchParams.get('redirect_uri')), code = `code-${randomUUID()}`;
    codes.set(code, { w: mine, challenge: u.searchParams.get('code_challenge') });
    to.searchParams.set('state', u.searchParams.get('state') ?? ''); to.searchParams.set('code', code);
    res.writeHead(302, { location: to.toString() }); return res.end();
  }
  if (parts[0] === 'token') {
    const b = await body(req), from = codes.get(b.code), w = from?.w ?? tokens.get(b.refresh_token);
    if (!b.client_secret || (!b.code && !b.refresh_token)) return send(res, 400, { error: 'invalid_request' });
    if (!w || w.revoked || (b.grant_type === 'authorization_code' && !b.code_verifier)) return send(res, 400, { error: 'invalid_grant' });
    codes.delete(b.code);
    const at = `at-${randomUUID()}`, rt = `rt-${randomUUID()}`; tokens.set(at, w); tokens.set(rt, w);
    return send(res, 200, { access_token: at, refresh_token: rt, expires_in: 3600, scope: 'User.Read Chat.ReadWrite', id_token: `${b64({ alg: 'none' })}.${b64({ tid: w.tenant })}.` });
  }
  if (parts[0] !== 'graph') return send(res, 404, { error: { code: 'NotFound' } });
  const w = tokens.get((req.headers.authorization ?? '').replace(/^Bearer /, ''));
  if (!w) return send(res, 401, { error: { code: 'InvalidAuthenticationToken' } });
  w.calls.push({ method: req.method, path: u.pathname.slice('/graph'.length), at: Date.now() });
  if (parts[1] === 'me' && parts.length === 2) return send(res, 200, { id: w.me.id, displayName: w.me.name, mail: w.me.email, userPrincipalName: w.me.email });
  const q = (k) => u.searchParams.get(k), top = Number(q('$top') ?? 20), full = /members/.test(q('$expand') ?? '') && /lastMessagePreview/.test(q('$expand') ?? '');
  if (top > 50) return bad(res, 'The limit of \'50\' for Top query has been exceeded.');
  if (parts[1] === 'me' && parts[2] === 'chats') {
    if (!full) return bad(res, '$expand');
    if (q('$orderby') !== 'lastMessagePreview/createdDateTime desc') return bad(res, '$orderby');
    if (tooSoon(w, 'chats')) return send(res, 429, { error: { code: 'TooManyRequests' } }, { 'retry-after': '1' });
    const at = Number(q('$skiptoken') ?? 0), list = [...w.chats].sort((a, b) => (b.messages.at(-1)?.createdDateTime ?? '').localeCompare(a.messages.at(-1)?.createdDateTime ?? ''));
    const more = new URL(u); more.searchParams.set('$skiptoken', String(at + top));
    return send(res, 200, { value: list.slice(at, at + top).map((c) => dto(w, c)), ...(at + top < list.length ? { '@odata.nextLink': more.toString() } : {}) });
  }
  const c = parts[1] === 'chats' ? w.chats.find((x) => x.id === parts[2]) : null;
  if (!c) return send(res, 404, { error: { code: 'NotFound' } });
  if (parts.length === 3) return send(res, 200, dto(w, c));
  if (parts[3] === 'messages' && req.method === 'GET') {
    const order = q('$orderby') ?? 'lastModifiedDateTime desc', filter = q('$filter');
    if (!/^(createdDateTime|lastModifiedDateTime) desc$/.test(order)) return bad(res, '$orderby');
    if (tooSoon(w, c.id)) return send(res, 429, { error: { code: 'TooManyRequests' } }, { 'retry-after': '1' });
    const f = filter && /^(createdDateTime) lt (\S+)$/.exec(filter);
    if (filter && !f) return bad(res, '$filter');
    // Si el filtro y el orden no son por la misma fecha, Graph no hace caso del filtro.
    const list = [...c.messages].reverse().filter((m) => !f || !order.startsWith(f[1]) || Date.parse(m.createdDateTime) < Date.parse(f[2]));
    return send(res, 200, { value: list.slice(0, top), ...(list.length > top ? { '@odata.nextLink': `${u.origin}/graph/next` } : {}) });
  }
  if (parts[3] === 'messages' && req.method === 'POST') {
    const b = await body(req), m = { ...c.message({ id: `new-${w.sent.length + 1}`, from: 'me', html: b.body?.content }, 0), body: b.body };
    c.messages.push(m); w.sent.push({ chatId: c.id, body: b.body });
    return send(res, 201, m);
  }
  if (parts[3] === 'markChatReadForUser' && req.method === 'POST') { const b = await body(req); w.read.push({ chatId: c.id, user: b.user }); c.readAt = new Date().toISOString(); return send(res, 204); }
  return send(res, 404, { error: { code: 'NotFound' } });
}).listen(port, () => console.log(`fake-teams en :${port}`));
