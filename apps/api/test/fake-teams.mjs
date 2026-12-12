// PROVEEDOR FALSO (MOCK) de Microsoft Teams (login de Entra + Graph /me/chats) para probar docs/TEAMS.md.
// No habla con Microsoft: probar con esto NO demuestra que OAuth o los permisos reales funcionen.
//   node test/fake-teams.mjs 59398
// En el entorno del API (además de MICROSOFT_CLIENT_ID y _SECRET de mentira y TEAMS_ENABLED=true):
//   TEAMS_MS_AUTH=http://localhost:59398/auth TEAMS_MS_TOKEN=http://localhost:59398/token TEAMS_MS_API=http://localhost:59398/graph
// GET /sent lista lo «enviado»; GET /read lista los chats marcados como leídos; POST /expire hace que el próximo token venza (401).
import http from 'node:http';
import { randomUUID } from 'node:crypto';

const port = Number(process.argv[2] ?? 59398);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const ME = { id: 'u-me', displayName: 'Xertify Pruebas', mail: 'pruebas@xertify.example' };
const JAMES = { id: 'u-james', displayName: 'James Quintero Olaya' };
const ANA = { id: 'u-ana', displayName: 'Ana Forero' };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
const sent = [];
const read = [];
let expired = false;

const member = (u) => ({ '@odata.type': '#microsoft.graph.aadUserConversationMember', userId: u.id, displayName: u.displayName });
const CHATS = [
  { id: '19:james_me@unq.gbl.spaces', chatType: 'oneOnOne', topic: null, members: [member(ME), member(JAMES)], webUrl: 'https://teams.microsoft.com/l/chat/19%3Ajames_me%40unq.gbl.spaces/0',
    viewpoint: { isHidden: false, lastMessageReadDateTime: iso(now - 3600_000) } },
  { id: '19:grupo@thread.v2', chatType: 'group', topic: 'Comité credenciales', members: [member(ME), member(JAMES), member(ANA)], webUrl: null,
    viewpoint: { isHidden: false, lastMessageReadDateTime: iso(now) } },
];
const MESSAGES = {
  '19:james_me@unq.gbl.spaces': [
    { id: 'm1', messageType: 'message', createdDateTime: iso(now - 2 * 86400_000), from: { user: ME }, body: { contentType: 'html', content: '<p>James hola</p>' } },
    { id: 'm2', messageType: 'message', createdDateTime: iso(now - 2 * 86400_000 + 60_000), from: { user: ME }, body: { contentType: 'html', content: '<p>aqui haciendo una prueba de concepto</p>' } },
    { id: 'm3', messageType: 'systemEventMessage', createdDateTime: iso(now - 86400_000), from: null, body: { contentType: 'html', content: '<systemEventMessage/>' } },
    { id: 'm4', messageType: 'message', createdDateTime: iso(now - 600_000), from: { user: JAMES }, body: { contentType: 'html', content: '<p>Hola <img src="x"> &amp; <b>bienvenido</b></p>' },
      attachments: [{ contentType: 'reference', name: 'Propuesta.pdf', contentUrl: 'https://xertify.sharepoint.com/Propuesta.pdf' }] },
  ],
  '19:grupo@thread.v2': [
    { id: 'g1', messageType: 'message', createdDateTime: iso(now - 7200_000), from: { user: ANA }, body: { contentType: 'text', content: 'Listo el comité' }, deletedDateTime: null },
    { id: 'g2', messageType: 'message', createdDateTime: iso(now - 7100_000), from: { user: JAMES }, body: { contentType: 'html', content: '' }, deletedDateTime: iso(now - 7000_000) },
  ],
};
const preview = (chatId) => {
  const list = MESSAGES[chatId].filter((m) => m.messageType === 'message');
  const m = list[list.length - 1];
  return m ? { id: m.id, createdDateTime: m.createdDateTime, isDeleted: !!m.deletedDateTime, messageType: m.messageType, body: m.body, from: m.from } : null;
};

async function body(req) {
  let d = ''; for await (const c of req) d += c;
  if ((req.headers['content-type'] ?? '').includes('json')) { try { return JSON.parse(d || '{}'); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(d));
}
const send = (res, status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };

http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${port}`);
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (u.pathname === '/sent') return send(res, 200, sent);
  if (u.pathname === '/read') return send(res, 200, read);
  if (u.pathname === '/expire' && req.method === 'POST') { expired = true; return send(res, 200, {}); }
  if (parts[0] === 'auth') {
    const to = new URL(u.searchParams.get('redirect_uri'));
    to.searchParams.set('state', u.searchParams.get('state') ?? '');
    if (u.searchParams.get('login_hint') === 'admin') { to.searchParams.set('error', 'access_denied'); to.searchParams.set('error_description', 'AADSTS90094: Admin consent required'); }
    else to.searchParams.set('code', `code-${randomUUID()}`);
    res.writeHead(302, { location: to.toString() }); return res.end();
  }
  if (parts[0] === 'token') {
    const b = await body(req);
    if (!b.client_secret || (!b.code && !b.refresh_token)) return send(res, 400, { error: 'invalid_request' });
    if (b.grant_type === 'authorization_code' && !b.code_verifier) return send(res, 400, { error: 'invalid_grant' });
    return send(res, 200, { access_token: `at-${randomUUID()}`, refresh_token: `rt-${randomUUID()}`, expires_in: expired ? 0 : 3600, scope: 'User.Read Chat.ReadWrite', id_token: `${b64({ alg: 'none' })}.${b64({ tid: 'tenant-x' })}.` });
  }
  if (!(req.headers.authorization ?? '').startsWith('Bearer at-')) return send(res, 401, { error: { code: 'InvalidAuthenticationToken' } });
  if (parts[0] !== 'graph') return send(res, 404, { error: { code: 'NotFound' } });
  // /graph/me
  if (parts[1] === 'me' && parts.length === 2) return send(res, 200, { id: ME.id, displayName: ME.displayName, mail: ME.mail, userPrincipalName: ME.mail });
  // /graph/me/chats
  if (parts[1] === 'me' && parts[2] === 'chats') {
    if (!/members/.test(u.searchParams.get('$expand') ?? '') || !/lastMessagePreview/.test(u.searchParams.get('$expand') ?? '')) return send(res, 400, { error: { code: 'BadRequest' } });
    const value = CHATS.map((c) => ({ ...c, lastMessagePreview: preview(c.id), lastUpdatedDateTime: preview(c.id)?.createdDateTime }))
      .sort((a, b) => Date.parse(b.lastMessagePreview?.createdDateTime ?? 0) - Date.parse(a.lastMessagePreview?.createdDateTime ?? 0));
    return send(res, 200, { value });
  }
  // /graph/chats/:id/messages y /graph/chats/:id/markChatReadForUser
  if (parts[1] === 'chats' && MESSAGES[parts[2]]) {
    const id = parts[2];
    if (parts[3] === 'messages' && req.method === 'GET') return send(res, 200, { value: [...MESSAGES[id]].reverse() });
    if (parts[3] === 'messages' && req.method === 'POST') {
      const b = await body(req);
      const m = { id: `new-${sent.length + 1}`, messageType: 'message', createdDateTime: new Date().toISOString(), from: { user: ME }, body: b.body };
      MESSAGES[id].push(m); sent.push({ chatId: id, body: b.body });
      return send(res, 201, m);
    }
    if (parts[3] === 'markChatReadForUser' && req.method === 'POST') {
      const b = await body(req); read.push({ chatId: id, user: b.user });
      const c = CHATS.find((x) => x.id === id); c.viewpoint.lastMessageReadDateTime = new Date().toISOString();
      return send(res, 204, {});
    }
  }
  return send(res, 404, { error: { code: 'NotFound' } });
}).listen(port, () => console.log(`fake-teams en :${port}`));
