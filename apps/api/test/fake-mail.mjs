// PROVEEDOR FALSO (MOCK) de Gmail y Outlook (Graph) para probar el correo en el chat (docs/CORREO.md).
// No habla con Google ni con Microsoft: probar con esto NO demuestra que OAuth o los permisos reales funcionen.
//   node test/fake-mail.mjs 59397
// En el entorno del API (además de GOOGLE_/MICROSOFT_CLIENT_ID y _SECRET de mentira y MAIL_ENABLED=true):
//   MAIL_GOOGLE_AUTH=http://localhost:59397/google/auth MAIL_GOOGLE_TOKEN=http://localhost:59397/google/token MAIL_GOOGLE_API=http://localhost:59397/gmail
//   MAIL_GOOGLE_REVOKE=http://localhost:59397/google/revoke MAIL_GOOGLE_BATCH=http://localhost:59397/batch/gmail/v1
//   MAIL_MS_AUTH=http://localhost:59397/ms/auth MAIL_MS_TOKEN=http://localhost:59397/ms/token MAIL_MS_API=http://localhost:59397/graph
//   DEEPSEEK_URL=http://localhost:59397/llm DEEPSEEK_API_KEY=fake
// GET /sent lista lo que se «envió» (para comprobar destinatarios, asunto y adjuntos). GET /stats cuenta peticiones por ruta.
import http from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const port = Number(process.argv[2] ?? 59397);
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (email) => `${b64({ alg: 'none' })}.${b64({ email })}.`;
const sent = [];
let llmNext = null, llmLast = null, llmSticky = false;
const stats = { batch: 0, gmailGet: 0, gmailList: 0, graphGet: 0, graphAttachments: 0 };
const day = 86_400_000;
const now = Date.now();

// Buzón de muestra: correos de hoy, de hace semanas y de hace más de un año (para probar filtros de fecha).
const MAILS = [
  { id: 'g1', thread: 't1', from: 'Jorge Ramírez <jorge.ramirez@uniandes.edu.co>', to: 'Danny Suárez <mock.google@example.com>', cc: 'Óscar Zambrano <oscar@uniandes.edu.co>',
    subject: 'Solicitud de presentación para el comité del jueves', at: now - 2 * 3600_000, labels: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL'],
    text: 'Buenos días, Danny.\n\nPara el comité de la Facultad de Administración del jueves necesitamos una presentación corta de la plataforma, con precios por volumen y el cronograma.\n\nQuedo atento, Jorge.',
    files: [{ id: 'a1', name: 'Requisitos_comite.pdf', type: 'application/pdf', data: '%PDF-1.4 fake' }, { id: 'a2', name: 'Formato_precios.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: 'xlsx' }] },
  { id: 'g2', thread: 't2', from: 'Banco Ejemplo <avisos@banco.example>', to: 'mock.google@example.com', subject: 'Recibiste un pago de $4.200.000', at: now - 5 * 3600_000,
    labels: ['INBOX', 'CATEGORY_UPDATES'], html: '<p>Hola,</p><p>Recibiste un <b>pago</b> de Uniandes por $4.200.000 &amp; ya está en tu cuenta.</p>' },
  { id: 'g3', thread: 't3', from: 'Tienda <ofertas@tienda.example>', to: 'mock.google@example.com', subject: '50% en todo', at: now - 8 * 3600_000, labels: ['INBOX', 'CATEGORY_PROMOTIONS'], text: 'Promo' },
  { id: 'g4', thread: 't4', from: 'Danny Suárez <mock.google@example.com>', to: 'Ana María Forero <ana@uniandes.edu.co>', subject: 'Propuesta credenciales', at: now - 20 * day, labels: ['SENT'], text: 'Te envío la propuesta.' },
  { id: 'g6', thread: 't6', from: 'Ana María Forero <ana@uniandes.edu.co>', to: 'mock.google@example.com', subject: 'RE: Recarga de créditos', at: now - 30 * 3600_000, labels: ['INBOX', 'CATEGORY_PERSONAL'],
    text: 'Confirmo que ya aparecen en la cuenta de la facultad.\n\n-- \nAna María Forero\nCoordinadora\n\nEl mar, 8 jul 2025 a las 10:53, Lorena Tapias escribió:\n> Hola Ana,\n> ya repusimos los 209 créditos.' },
  { id: 'g5', thread: 't5', from: 'Jorge Ramírez <jorge.ramirez@uniandes.edu.co>', to: 'mock.google@example.com', subject: 'Presentación piloto 2025', at: now - 400 * day, labels: ['INBOX', 'CATEGORY_PERSONAL'], text: 'La presentación del piloto quedó muy bien.' },
];
/**
 * Hilos (mail-threads.test.ts). `box`: el buzón donde están; sin él, los de siempre. `live`: lo que se responda queda en el hilo.
 * `re`: el id del correo al que contesta; sin él, ni los encabezados de Gmail ni el índice de Outlook dicen nada.
 * FAKE_MAIL_THREADS=archivo.json agrega otros con la misma forma (para verlo en local con un hilo largo).
 */
const LEO = 'Leo Ruiz <leo@norte.example>', ANA = 'Ana Torres <ana@sur.example>', EVA = 'Eva Paz <eva@norte.example>', LUZ = 'Luz Mora <luz@sur.example>', NORA = 'Nora Sanz <nora@oriente.example>', BETO = 'Beto Cano <beto@oriente.example>', IRIS = 'Iris Pardo <iris@norte.example>', ROSA = 'Rosa Vela <rosa@norte.example>';
const T = (id, thread, from, to, cc, subject, ago, text, more = {}) => ({ id, thread, from, to, cc, subject, at: now - ago, labels: from === LEO ? ['SENT'] : ['INBOX'], text, box: 'leo@norte.example', live: true, ...more });
MAILS.push(
  T('h1', 'th-cobro', ANA, LEO, '', 'Cobro de noviembre', 5 * day, 'Hola Leo,\n\n¿Nos ayudas con el cobro?\n\nSaludos,\n\nAna Torres\nCoordinadora'),
  T('h2', 'th-cobro', LEO, ANA, EVA, 'Re: Cobro de noviembre', 4 * day, 'Claro, sumo a Eva.\n\nEl mié, 2 dic 2026 a la(s) 12:54 p.m., Ana Torres (ana@sur.example)\nescribió:\n\n> Hola Leo,\n> ¿Nos ayudas con el cobro?'),
  T('h3', 'th-cobro', EVA, ANA, LEO, 'Re: Cobro de noviembre', 3 * day, 'Va adjunto.', { files: [{ id: 'f1', name: 'cobro.pdf', type: 'application/pdf', data: '%PDF-1.4 cobro' }] }),
  T('h4', 'th-cobro', ANA, LEO, EVA, 'Re: Cobro de noviembre', 2 * day, 'Gracias, ya lo paso a pago.', { labels: ['INBOX', 'UNREAD'] }),
  // Un hilo con ramas: Leo se lo reenvía a Rosa, Beto le contesta solo a Leo, y a todos se les sigue escribiendo.
  T('a1', 'th-arbol', NORA, LEO, `${BETO}, ${IRIS}`, 'Propuesta', 6 * day, '¿Nos mandan la propuesta esta semana?'),
  T('a2', 'th-arbol', LEO, ROSA, '', 'Fwd: Propuesta', 5.5 * day, `Rosa, ¿alcanzamos?\n\n---------- Forwarded message ---------\nDe: Nora Sanz <nora@oriente.example>\nDate: mié, 2 dic 2026 a la(s) 10:12\nSubject: Propuesta\nTo: Leo Ruiz <leo@norte.example>\n\n¿Nos mandan la propuesta esta semana?`, { re: 'a1' }),
  T('a3', 'th-arbol', ROSA, LEO, '', 'Re: Fwd: Propuesta', 5 * day, 'Alcanzamos, pero no bajes el precio.', { re: 'a2' }),
  T('a4', 'th-arbol', LEO, NORA, `${BETO}, ${IRIS}`, 'Re: Propuesta', 4.5 * day, 'Claro, sale el jueves.', { re: 'a1' }),
  T('a5', 'th-arbol', BETO, LEO, '', 'Re: Propuesta', 4 * day, 'Entre nos: ¿hay descuento por volumen?', { re: 'a4' }),
  T('h5', 'th-cobro', LEO, ANA, '', 'Re: Cobro de noviembre', day, 'Borrador que no ha salido', { labels: ['DRAFT'] }),
  T('i1', 'th-interno', EVA, LEO, '', 'Vacaciones', 6 * day, 'Me voy el lunes.'),
  T('s1', 'th-solo', ANA, LEO, '', 'Almuerzo', 7 * day, '¿Almorzamos?'),
  T('z1', 'th-parecido', 'Mariana <mariana@sur.example>', LEO, '', 'Otra Ana', 8 * day, 'No soy Ana Torres, pero hablo de ana@sur.example'),
  T('l1', 'th-luz', LUZ, LEO, '', 'Contrato', 9 * day, 'Va el contrato.'),
  T('p1', 'th-otra', ANA, 'Leo Ruiz <leo.ruiz@correo.example>', '', 'Fotos del paseo', 1.5 * day, 'Mira las fotos', { box: 'leo.ruiz@correo.example' }),
);
if (process.env.FAKE_MAIL_THREADS) MAILS.push(...JSON.parse(readFileSync(process.env.FAKE_MAIL_THREADS, 'utf8')).map((m) => ({ ...m, live: true })));
/** De qué buzón es cada token (también el de renovar). La próxima cuenta que se conecte es la que diga POST /__account. */
const boxes = new Map(); let nextAccount = null, nextScope = null;
/** Google devuelve los permisos que la persona marcó, uno por casilla. */
const ticked = (p) => (p === 'google' ? 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly' : 'mock');
/** Outlook: borradores que todavía no salen y archivos que se están subiendo por partes. */
const drafts = new Map(), uploads = new Map();
/** De qué buzones se retiró el permiso (GET /__revoked). */
const revoked = [];
/** Lo que falla la próxima vez que se envíe: { status, at: 'send' | 'attach' } (POST /__fail). */
let failNext = null;

const bytesOf = async (req) => { const l = []; for await (const c of req) l.push(c); return Buffer.concat(l); };
async function body(req) {
  const d = (await bytesOf(req)).toString('utf8');
  if ((req.headers['content-type'] ?? '').includes('json')) { try { return JSON.parse(d || '{}'); } catch { return {}; } }
  return Object.fromEntries(new URLSearchParams(d));
}
const send = (res, status, json) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(json)); };
const bu = (s) => Buffer.from(s, 'utf8').toString('base64url');
const upOf = (m) => { const p = m.re && MAILS.find((x) => x.id === m.re); return p ? [...upOf(p), m.re] : m.re ? [m.re] : []; };
/** Como Outlook: 22 bytes del hilo y 5 más por cada respuesta. */
const indexOf = (m) => { const cut = (x, n) => createHash('sha256').update(x).digest().subarray(0, n), all = [...upOf(m), m.id]; return Buffer.concat([cut(all[0], 22), ...all.slice(1).map((x) => cut(x, 5))]).toString('base64'); };
const hdr = (m) => [['From', m.from], ['To', m.to], ...(m.cc ? [['Cc', m.cc]] : []), ...(m.bcc ? [['Bcc', m.bcc]] : []), ['Subject', m.subject], ['Date', new Date(m.at).toUTCString()], ['Message-ID', `<${m.id}@mock>`], ...(m.re ? [['In-Reply-To', `<${m.re}@mock>`], ['References', upOf(m).map((x) => `<${x}@mock>`).join(' ')]] : [])].map(([name, value]) => ({ name, value }));
function gmailMsg(m, full) {
  const payload = { mimeType: m.files ? 'multipart/mixed' : m.html ? 'text/html' : 'text/plain', headers: hdr(m) };
  if (full) {
    const plain = { mimeType: 'text/plain', body: { data: bu(m.text ?? '') } }, rich = { mimeType: 'text/html', body: { data: bu(m.html ?? '') } };
    // Con `alt` van las dos versiones, como las manda Gmail de verdad.
    payload.parts = [m.alt ? { mimeType: 'multipart/alternative', parts: [plain, rich] } : m.html ? rich : plain,
      ...(m.files ?? []).map((f) => ({ mimeType: f.type, filename: f.name, ...(f.inline ? { headers: [{ name: 'Content-Disposition', value: 'inline' }, { name: 'Content-ID', value: `<${f.id}>` }] } : {}), body: { attachmentId: f.id, size: f.data.length } }))];
  }
  // Gmail manda unas 200 letras en una sola línea; Outlook, 255.
  return { id: m.id, threadId: m.thread, labelIds: m.labels, snippet: (m.text ?? m.html ?? '').replace(/\s+/g, ' ').slice(0, 200), internalDate: String(m.at), payload };
}
/** Subconjunto de la sintaxis de Gmail: in:, category:, from:, to:, after:, before:, has:attachment, is:unread y palabras. */
function gmailMatch(m, q) {
  // {a b} = alguna; (a b) = todas. Se resuelve de adentro hacia afuera.
  for (let n = 0; n < 200 && /[({]/.test(q); n++) q = q.replace(/\{([^{}()]*)\}|\(([^{}()]*)\)/, (_, any, all) => ((any != null ? any.trim().split(/\s+/).some((t) => gmailMatch(m, t)) : gmailMatch(m, all)) ? '__si__' : '__no__'));
  if (/__no__/.test(q)) return false;
  q = q.replace(/__si__/g, '').replace(/-in:(drafts|chats)/g, '');
  for (const tok of q.match(/"[^"]*"|\S+/g) ?? []) {
    const [k, ...rest] = tok.split(':'); const v = rest.join(':').replace(/"/g, '').toLowerCase();
    if (!rest.length) { const w = tok.replace(/"/g, '').toLowerCase(); if (![m.subject, m.text, m.html, m.from].join(' ').toLowerCase().includes(w)) return false; continue; }
    if (k === 'in' && v === 'inbox' && !m.labels.includes('INBOX')) return false;
    if (k === 'in' && v === 'sent' && !m.labels.includes('SENT')) return false;
    if (k === 'category' && !m.labels.includes(`CATEGORY_${v === 'primary' ? 'PERSONAL' : v.toUpperCase()}`)) return false;
    if (k === 'from' && !m.from.toLowerCase().includes(v)) return false;
    if (k === 'to' && !m.to.toLowerCase().includes(v)) return false;
    if (k === 'cc' && !(m.cc ?? '').toLowerCase().includes(v)) return false;
    if (k === 'after' && m.at < Date.parse(v.replace(/\//g, '-'))) return false;
    if (k === 'before' && m.at >= Date.parse(v.replace(/\//g, '-'))) return false;
    if (k === 'has' && v === 'attachment' && !m.files) return false;
    if (k === 'is' && v === 'unread' && !m.labels.includes('UNREAD')) return false;
  }
  return true;
}
const gmailThread = (id, list, full) => ({ id, messages: list.filter((m) => m.thread === id).sort((a, b) => a.at - b.at).map((m) => gmailMsg(m, full)) });
const people = (s) => (s ? s.split(', ').map((x) => ({ emailAddress: { name: x.split(' <')[0], address: x.match(/<([^>]+)>/)?.[1] ?? x } })) : []);
/** KQL de personas: (participants:a OR participants:b) AND …; busca por parecido, como el de verdad. */
function kql(m, q) {
  const all = [m.from, m.to, m.cc, m.text].join(' ').toLowerCase();
  let s = q.replace(/participants:([^\s()]+)/gi, (_, e) => (all.includes(e.toLowerCase()) ? '1' : '0'));
  s = s.replace(/\bAND\b/gi, '&').replace(/\bOR\b/gi, '|');
  if (!/^[01&|()\s]*$/.test(s)) return false;
  return !!Function(`return (${s})`)();
}
const graphMsg = (m) => ({
  id: `ms-${m.id}`, conversationId: m.thread, subject: m.subject, bodyPreview: (m.text ?? '').slice(0, 255),
  from: { emailAddress: { name: m.from.split(' <')[0], address: (m.from.match(/<([^>]+)>/)?.[1] ?? m.from) } },
  toRecipients: [{ emailAddress: { address: m.to.match(/<([^>]+)>/)?.[1] ?? m.to } }], receivedDateTime: new Date(m.at).toISOString(),
  isRead: !m.labels.includes('UNREAD'), hasAttachments: !!m.files, inferenceClassification: m.labels.includes('CATEGORY_PERSONAL') ? 'focused' : 'other',
  internetMessageId: `<${m.id}@mock>`, ...(m.re || MAILS.some((x) => x.re === m.id) ? { conversationIndex: indexOf(m) } : {}), isDraft: m.labels.includes('DRAFT'), parentFolderId: m.labels.includes('TRASH') ? 'trash' : 'inbox',
  ...(m.box ? { toRecipients: people(m.to), ccRecipients: people(m.cc), bccRecipients: people(m.bcc) } : {}),
});
const plain = (s) => (s ?? '').replace(/\?=\s+=\?/g, '?==?').replace(/=\?UTF-8\?B\?(.+?)\?=/g, (_, x) => Buffer.from(x, 'base64').toString('utf8'));
/** Un correo como sale de chaggu (MIME): quiénes, asunto, texto y archivos con su contenido. */
function mimeOf(raw) {
  const cutAt = (t) => { const i = t.indexOf('\r\n\r\n'); return [t.slice(0, i).replace(/\r\n[ \t]+/g, ' '), t.slice(i + 4)]; };
  const [head, rest] = cutAt(raw), h = (name, from = head) => from.match(new RegExp(`^${name}: (.*)$`, 'mi'))?.[1] ?? null;
  const b = h('Content-Type')?.match(/boundary="([^"]+)"/)?.[1], from64 = (x) => Buffer.from(x.replace(/\s/g, ''), 'base64');
  const parts = b ? raw.split(`--${b}`).slice(1, -1).map((p) => cutAt(p.replace(/^\r\n/, ''))) : [[head, rest]];
  const files = b ? parts.slice(1).map(([ph, data], i) => ({ id: `up${Date.now()}-${i}`, name: plain(h('Content-Disposition', ph)?.match(/filename="(.*)"/)?.[1]), type: h('Content-Type', ph)?.split(';')[0], data: from64(data) })) : [];
  return { h, text: from64(parts[0][1]).toString('utf8'), files };
}
const shortFiles = (files) => files.map((f) => ({ name: f.name, type: f.type, size: f.data.length }));

http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://localhost:${port}`);
  const parts = u.pathname.split('/').filter(Boolean);
  if (u.pathname === '/sent') return send(res, 200, sent);
  if (u.pathname === '/drafts') return send(res, 200, [...drafts.keys()]);
  // Lo que «responde la IA» la próxima vez (gg-actions.test.ts); sin esto, el texto fijo de siempre. También guarda el último prompt.
  if (u.pathname === '/__revoked') return send(res, 200, revoked);
  if (u.pathname === '/__llm' && req.method === 'POST') { const b = await body(req); llmNext = b.content ?? null; llmSticky = b.sticky === true; return send(res, 200, {}); }
  if (u.pathname === '/__llm' && req.method === 'GET') return send(res, 200, { last: llmLast });
  if (u.pathname === '/__fail' && req.method === 'POST') { const b = await body(req); failNext = b.status ? b : null; return send(res, 200, {}); }
  const fails = (at) => { if (failNext?.at !== at) return false; const how = failNext, s = how.status; failNext = null; send(res, s, { error: how.error ?? { code: 'mock', message: 'mock' } }); return true; };
  if (u.pathname === '/__account' && req.method === 'POST') { nextAccount = (await body(req)).email ?? null; return send(res, 200, {}); }
  if (u.pathname === '/__scope' && req.method === 'POST') { nextScope = (await body(req)).scope ?? null; return send(res, 200, {}); }
  // Llega un correo nuevo: { id, thread, from, to, cc, subject, text, box }.
  if (u.pathname === '/__mail' && req.method === 'POST') { MAILS.push({ at: Date.now(), labels: ['INBOX'], live: true, ...(await body(req)) }); return send(res, 200, {}); }
  const box = boxes.get((req.headers.authorization ?? '').replace('Bearer ', ''));
  const MINE = MAILS.filter((m) => (box ? m.box === box : !m.box));
  if (u.pathname === '/stats') return send(res, 200, stats);
  // Lote de Gmail: multipart/mixed con «GET /gmail/v1/users/me/messages/<id>?…» por parte.
  if (u.pathname === '/batch/gmail/v1' && req.method === 'POST') {
    if (!(req.headers.authorization ?? '').startsWith('Bearer at-')) return send(res, 401, {});
    stats.batch++;
    let d = ''; for await (const c of req) d += c;
    const rb = 'batch_resp';
    const out = [...d.matchAll(/Content-ID: <([^>]+)>\r\n\r\nGET (\S+)/g)].map(([, cid, path]) => {
      const id = decodeURIComponent(path.split('?')[0].split('/').pop());
      const th = path.includes('/threads/'), m = MINE.find((x) => (th ? x.thread : x.id) === id);
      const json = m && th ? gmailThread(id, MINE, false) : m ? gmailMsg(m, false) : { error: { code: 404 } };
      return `--${rb}\r\nContent-Type: application/http\r\nContent-ID: <response-${cid}>\r\n\r\nHTTP/1.1 ${m ? '200 OK' : '404 Not Found'}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(json)}\r\n`;
    }).join('') + `--${rb}--`;
    res.writeHead(200, { 'content-type': `multipart/mixed; boundary=${rb}` }); return res.end(out);
  }
  if (parts[1] === 'auth') {
    const to = new URL(u.searchParams.get('redirect_uri'));
    to.searchParams.set('state', u.searchParams.get('state') ?? '');
    to.searchParams.set('code', `code-${parts[0]}-${randomUUID()}`);
    res.writeHead(302, { location: to.toString() }); return res.end();
  }
  if (parts[1] === 'token') {
    // Al renovar, el token nuevo sigue siendo del mismo buzón.
    const b = await body(req), renews = b.grant_type === 'refresh_token', at = `at-${parts[0]}-${randomUUID()}`, email = renews ? boxes.get(b.refresh_token) : nextAccount;
    const scope = (!renews && nextScope) || ticked(parts[0]);
    if (!renews) nextAccount = nextScope = null;
    if (email) { const rt = `rt-${randomUUID()}`; boxes.set(at, email); boxes.set(rt, email); return send(res, 200, { access_token: at, refresh_token: rt, expires_in: 3600, scope, id_token: idToken(email) }); }
    return send(res, 200, { access_token: at, refresh_token: `rt-${randomUUID()}`, expires_in: 3600, scope, id_token: idToken(`mock.${parts[0]}@example.com`) });
  }
  if (parts[1] === 'revoke') { revoked.push(boxes.get(u.searchParams.get('token')) ?? null); return send(res, 200, {}); }
  if (parts[0] === 'llm' && llmNext != null) { llmLast = await body(req).catch(() => null); const content = llmNext; if (!llmSticky) llmNext = null; return send(res, 200, { choices: [{ message: { content } }] }); }
  if (parts[0] === 'llm') return send(res, 200, { choices: [{ message: { content: 'Hola, Jorge. Te adjunto la presentación con los precios por volumen.\n\nSaludos, Danny' } }] });
  if (parts[0] === 'up' && req.method === 'PUT') {
    const s = uploads.get(parts[1]), part = await bytesOf(req), [, from, to, all] = (req.headers['content-range'] ?? '').match(/^bytes (\d+)-(\d+)\/(\d+)$/) ?? [];
    const had = s?.got.reduce((n, x) => n + x.length, 0);
    if (!s || req.headers.authorization || part.length > 4 * 1024 * 1024 || Number(from) !== had || Number(to) !== had + part.length - 1 || Number(all) !== s.a.size) return send(res, 400, { error: { code: 'mock_bad_part' } });
    s.got.push(part);
    if (had + part.length < s.a.size) return send(res, 200, { nextExpectedRanges: [`${had + part.length}-`] });
    s.draft.files.push({ id: parts[1], name: s.a.name, type: s.a.contentType, data: Buffer.concat(s.got) }); uploads.delete(parts[1]);
    res.writeHead(201); return res.end();
  }
  if (!(req.headers.authorization ?? '').startsWith('Bearer at-')) return send(res, 401, { error: { code: 'unauthorized' } });
  // Gmail: /gmail/users/me/messages[/id[/attachments/aid]] y /gmail/users/me/messages/send
  // Lo que se envía queda en Enviados y se puede leer, con su copia oculta y sus archivos, como en los de verdad.
  const keep = (thread, id, o, text, files) => { if (box) MAILS.push({ id, thread, from: box, to: o.to, cc: o.cc ?? '', bcc: o.bcc ?? '', subject: plain(o.subject), at: Date.now(), labels: ['SENT'], text, box, live: true, ...(o.re ? { re: o.re } : {}), ...(files.length ? { files } : {}) }); return thread; };
  const started = (o, text, files = []) => { const t = `nt${sent.length}`; return keep(t, `n${t}`, o, text, files); };
  const answered = (threadId, o, text, files = []) => { if (MINE.find((m) => m.thread === threadId)?.live) keep(threadId, `r${sent.length}`, o, text, files); return threadId; };
  const gmailSent = (raw, threadId, big) => {
    const { h, text, files } = mimeOf(raw);
    sent.push({ provider: 'google', threadId: threadId ?? null, to: h('To'), cc: h('Cc'), bcc: h('Bcc'), subject: h('Subject'), inReplyTo: h('In-Reply-To'), attachments: files.map((f) => f.name), files: shortFiles(files), big, text });
    const o = sent.at(-1);
    return { id: `sent-${sent.length}`, threadId: threadId ? answered(threadId, { ...o, re: /<(.+)@mock>/.exec(o.inReplyTo ?? '')?.[1] }, text, files) : started(o, text, files) };
  };
  // Lo que pesa más de 5 MB entra por la puerta de subidas: multipart/related con los datos en JSON y el correo entero.
  if (parts[0] === 'upload' && parts[1] === 'gmail' && req.method === 'POST') {
    if (fails('send')) return;
    const all = (await bytesOf(req)).toString('utf8'), b = (req.headers['content-type'] ?? '').match(/^multipart\/related; boundary=(\S+)$/)?.[1];
    if (u.searchParams.get('uploadType') !== 'multipart' || !b) return send(res, 400, { error: { code: 400 } });
    const [meta, mail] = all.split(`--${b}`).slice(1, 3).map((p) => p.slice(p.indexOf('\r\n\r\n') + 4).replace(/\r\n$/, ''));
    return send(res, 200, gmailSent(mail, JSON.parse(meta).threadId, true));
  }
  if (parts[0] === 'gmail' && parts[3] === 'threads') {
    const id = parts[4] && decodeURIComponent(parts[4]);
    if (id) return MINE.some((m) => m.thread === id) ? send(res, 200, gmailThread(id, MINE, u.searchParams.get('format') === 'full')) : send(res, 404, { error: { code: 404 } });
    const q = u.searchParams.get('q') ?? '', max = Number(u.searchParams.get('maxResults') ?? 100), from = Number(u.searchParams.get('pageToken') ?? 0);
    const ids = [...new Set(MINE.filter((m) => !m.labels.includes('DRAFT') && gmailMatch(m, q)).sort((a, b) => b.at - a.at).map((m) => m.thread))];
    return send(res, 200, { threads: ids.slice(from, from + max).map((x) => ({ id: x })), ...(ids.length > from + max ? { nextPageToken: String(from + max) } : {}) });
  }
  if (parts[0] === 'gmail') {
    const [, , , , id, sub, aid] = parts;
    if (id === 'send' && req.method === 'POST') {
      if (fails('send')) return;
      const b = await body(req);
      return send(res, 200, gmailSent(Buffer.from(b.raw, 'base64url').toString('utf8'), b.threadId, false));
    }
    if (!id) {
      if (fails('list')) return;
      stats.gmailList++;
      const q = u.searchParams.get('q') ?? '';
      const list = MINE.filter((m) => gmailMatch(m, q)).sort((a, b) => b.at - a.at);
      return send(res, 200, { messages: list.map((m) => ({ id: m.id, threadId: m.thread })), resultSizeEstimate: list.length });
    }
    const m = MINE.find((x) => x.id === id);
    if (!m) return send(res, 404, { error: { code: 404 } });
    if (sub === 'attachments') { const f = m.files?.find((x) => x.id === aid); return f ? send(res, 200, { data: Buffer.from(f.data).toString('base64url'), size: f.data.length }) : send(res, 404, {}); }
    stats.gmailGet++;
    return send(res, 200, gmailMsg(m, u.searchParams.get('format') === 'full'));
  }
  // Graph: /graph/me/(mailFolders/x/)messages[/id[/attachments[/aid/$value]]|/reply]
  // Subir por partes: la dirección trae su permiso, y con el token de siempre se rechaza.
  const mails = (l) => (l ?? []).map((r) => r.emailAddress.address).join(', ') || null;
  const msFiles = (l) => (l ?? []).map((a, i) => ({ id: `ms${Date.now()}-${i}`, name: a.name, type: a.contentType, data: Buffer.from(a.contentBytes, 'base64') }));
  if (parts[0] === 'graph' && parts[1] === 'me' && parts[2] === 'messages' && req.method === 'POST' && !parts[3]) {
    const b = await body(req), id = `d-${randomUUID()}`;
    drafts.set(id, { box, thread: null, message: b, text: b.body?.content ?? '', files: msFiles(b.attachments) });
    return send(res, 201, { id, conversationId: `nt${sent.length + 1}`, isDraft: true });
  }
  const draft = parts[0] === 'graph' && parts[2] === 'messages' ? drafts.get(parts[3]) : null;
  if (draft && draft.box !== box) return send(res, 404, { error: { code: 'ErrorItemNotFound' } });
  if (draft && req.method === 'DELETE') { drafts.delete(parts[3]); res.writeHead(204); return res.end(); }
  // Cambiar el texto de un borrador quita lo que Outlook había citado debajo.
  if (draft && req.method === 'PATCH' && !parts[4]) { draft.text = String((await body(req)).body?.content ?? ''); draft.bare = true; return send(res, 200, { id: parts[3] }); }
  if (draft && parts[4] === 'attachments' && parts[5] === 'createUploadSession') {
    if (fails('attach')) return;
    const a = (await body(req)).AttachmentItem, key = randomUUID();
    if (a.size < 3 * 1024 * 1024) return send(res, 400, { error: { code: 'ErrorInvalidSize' } });
    uploads.set(key, { draft, a, got: [] });
    return send(res, 201, { uploadUrl: `http://localhost:${port}/up/${key}` });
  }
  if (draft && parts[4] === 'attachments' && req.method === 'GET') return send(res, 200, { value: draft.files.map((f) => ({ id: f.id, name: f.name, isInline: !!f.inline })) });
  if (draft && parts[4] === 'attachments' && req.method === 'DELETE') { draft.files = draft.files.filter((f) => f.id !== decodeURIComponent(parts[5])); res.writeHead(204); return res.end(); }
  if (draft && parts[4] === 'attachments' && req.method === 'POST') {
    if (fails('attach')) return;
    draft.files.push(...msFiles([await body(req)])); return send(res, 201, {});
  }
  if (draft && parts[4] === 'send') {
    if (fails('send')) return;
    const m = draft.message; drafts.delete(parts[3]);
    sent.push({ provider: 'microsoft', ...(draft.thread ? { id: draft.of } : { new: true }), ...(draft.bare ? { bare: true } : {}), to: mails(m.toRecipients), cc: mails(m.ccRecipients), bcc: mails(m.bccRecipients), subject: m.subject, ...(draft.thread ? { comment: draft.text } : { body: draft.text }), attachments: draft.files.map((f) => f.name), files: shortFiles(draft.files) });
    const o = sent.at(-1), text = draft.text.replace(/<br>/g, '\n'), put = () => (draft.thread ? answered(draft.thread, { ...o, re: draft.of.replace(/^ms-/, '') }, text, draft.files) : started(o, text, draft.files));
    // La búsqueda de Outlook se demora en encontrar lo que acaba de salir.
    const lag = Number(process.env.FAKE_MAIL_LAG ?? 0); if (lag) setTimeout(put, lag).unref(); else put();
    res.writeHead(202); return res.end();
  }
  if (parts[0] === 'graph' && parts[2] === 'mailFolders' && parts[3] === 'deleteditems') return send(res, 200, { id: 'trash' });
  if (parts[0] === 'graph') {
    const i = parts.indexOf('messages');
    const id = parts[i + 1]; const sub = parts[i + 2]; const aid = parts[i + 3];
    if (!id) {
      const folder = parts.includes('sentitems') ? 'SENT' : parts.includes('inbox') ? 'INBOX' : null;
      let list = MINE.filter((m) => !folder || m.labels.includes(folder));
      if ((u.searchParams.get('$search') ?? '').includes('participants:')) return send(res, 200, { value: list.filter((m) => kql(m, u.searchParams.get('$search').replace(/^"|"$/g, ''))).sort((a, b) => b.at - a.at).map(graphMsg) });
      const th = /^conversationId eq '(.*)'$/.exec(u.searchParams.get('$filter') ?? '')?.[1];
      if (th) return send(res, 200, { value: list.filter((m) => m.thread === th).map((m) => ({ ...graphMsg(m), body: { contentType: 'text', content: m.text ?? m.html } })) });
      const s = (u.searchParams.get('$search') ?? '').replace(/^"|"$/g, '').toLowerCase();
      for (const w of s.split(' and ').filter((x) => x && !x.includes(':') && !x.includes('>') && !x.includes('<'))) list = list.filter((m) => [m.subject, m.text].join(' ').toLowerCase().includes(w));
      const f = u.searchParams.get('$filter') ?? '';
      if (f.includes("'focused'")) list = list.filter((m) => graphMsg(m).inferenceClassification === 'focused');
      if (f.includes("'other'")) list = list.filter((m) => graphMsg(m).inferenceClassification === 'other');
      return send(res, 200, { value: list.sort((a, b) => b.at - a.at).map(graphMsg) });
    }
    const m = MINE.find((x) => `ms-${x.id}` === id);
    if (!m) return send(res, 404, { error: { code: 'ErrorItemNotFound' } });
    if (sub === 'createReply' && req.method === 'POST') {
      const b = await body(req), d = `d-${randomUUID()}`;
      // Trae citado el correo de antes, con sus imágenes.
      drafts.set(d, { box, thread: m.thread, of: id, message: { ...b.message, subject: m.subject }, text: String(b.comment ?? ''), files: [...(m.files ?? []).filter((f) => f.inline), ...msFiles(b.message?.attachments)] });
      return send(res, 201, { id: d, conversationId: m.thread, isDraft: true });
    }
    if (sub === 'reply' && req.method === 'POST') {
      if (fails('send')) return;
      const b = await body(req), files = msFiles(b.message.attachments);
      sent.push({ provider: 'microsoft', id, to: mails(b.message.toRecipients), cc: mails(b.message.ccRecipients), bcc: mails(b.message.bccRecipients), comment: b.comment, attachments: files.map((f) => f.name), files: shortFiles(files) });
      answered(m.thread, { ...sent.at(-1), subject: m.subject, re: m.id }, String(b.comment).replace(/<br>/g, '\n'), files);
      res.writeHead(202); return res.end();
    }
    if (sub === 'attachments' && aid) { const f = m.files?.find((x) => x.id === aid); if (!f) return send(res, 404, {}); res.writeHead(200, { 'content-type': f.type }); return res.end(f.data); }
    if (sub === 'attachments') stats.graphAttachments++;
    if (sub === 'attachments') return send(res, 200, { value: (m.files ?? []).map((f) => ({ id: f.id, name: f.name, size: f.data.length, contentType: f.type, isInline: !!f.inline, '@odata.type': '#microsoft.graph.fileAttachment' })) });
    stats.graphGet++;
    const exp = (u.searchParams.get('$expand') ?? '').startsWith('attachments');
    return send(res, 200, { ...graphMsg(m), ccRecipients: [], body: { contentType: 'text', content: m.text ?? m.html },
      ...(exp ? { attachments: (m.files ?? []).map((f) => ({ id: f.id, name: f.name, size: f.data.length, contentType: f.type, isInline: !!f.inline, '@odata.type': '#microsoft.graph.fileAttachment' })) } : {}) });
  }
  send(res, 404, {});
}).listen(port, () => console.log(`fake-mail en http://localhost:${port}`));
