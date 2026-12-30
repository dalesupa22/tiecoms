/**
 * Hilos de correo como chat (CH140, docs/CORREO.md). Como mailbox.test.ts: necesita el API (API_URL) apuntando a test/fake-mail.mjs
 * (FAKE_MAIL). Pasar con el proveedor falso NO demuestra que las búsquedas funcionen igual en Gmail y en Outlook de verdad.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import '../src/modules/messages.ts'; // Primero: mailbox.ts y whatsapp.ts se importan en círculo y por otro lado no cargan.
import { cleanBody, gmailWho, graphWho, quoteBelow, trailBelow } from '../src/modules/mailbox.ts';
import { byHeaders, byIndex } from '../src/modules/mail-parents.ts';
import { quotedIn, sameName } from '@tiecoms/contracts';

const API = process.env.API_URL ?? 'http://localhost:3097', FAKE = process.env.FAKE_MAIL ?? 'http://localhost:59397', run = randomUUID().slice(0, 8);
interface Actor { token: string; id: string; orgId: string }
const hash = (s: string) => createHash('sha256').update(s).digest('base64url');
async function call(path: string, o: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, { method: o.method ?? (o.body ? 'POST' : 'GET'), headers: { ...(o.body ? { 'content-type': 'application/json' } : {}), ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  const buf = Buffer.from(await res.arrayBuffer()); let json: any = {}; try { json = JSON.parse(buf.toString()); } catch {}
  return { status: res.status, json, buf };
}
const fake = (path: string, body: unknown) => fetch(`${FAKE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const sentOut = async (): Promise<any[]> => (await (await fetch(`${FAKE}/sent`)).json()) as any[];
/** Nora les escribe a todos y después sigue sin Luz. */
async function sinLuz(n: string) {
  const resto = 'Beto Cano <beto@oriente.example>, Mercadeo <marketing@oriente.example>', put = (id: string, more: object) => fake('/__mail', { id: `${id}-${n}`, thread: `th-sin${n}`, from: 'Nora Sanz <nora@oriente.example>', to: 'Leo Ruiz <leo@norte.example>', box: 'leo@norte.example', subject: 'Traslado', ...more });
  await put('w1', { cc: `${resto}, Luz Mora <luz@oriente.example>`, text: '¿Cuándo hacemos el traslado?', at: Date.now() - 5 * 3600_000 });
  await put('w2', { cc: resto, text: 'Luz sale del proyecto. Sigamos los demás.', at: Date.now() - 4 * 3600_000, re: `w1-${n}` });
}
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function signup(name: string): Promise<Actor> {
  const res = await fetch(`${API}/api/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: JSON.stringify({
    name, email: `${name.toLowerCase().replace(/\s/g, '.')}.th.${run}@example.com`, password: 'clave-segura-123', orgName: `${name} SAS ${run}`, device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } }) });
  const j: any = await res.json(); expect(res.status).toBe(200);
  return { token: j.accessToken, id: j.user.id, orgId: j.user.primaryOrgId };
}
async function connect(a: Actor, provider: 'google' | 'microsoft', email: string) {
  const verifier = randomBytes(32).toString('base64url');
  const start = await call(`/mail/connect/${provider}`, { token: a.token, body: { platform: 'web', proofChallenge: hash(verifier) } });
  await fake('/__account', { email });
  const cb = await fetch((await fetch(start.json.url, { redirect: 'manual' })).headers.get('location')!, { redirect: 'manual' });
  const receipt = new URL(cb.headers.get('location')!).searchParams.get('receipt')!;
  expect((await call('/mail/connect/confirm', { token: a.token, body: { receipt, proofVerifier: verifier } })).json).toEqual({ ok: true, provider });
}
const save = (a: Actor, personId: string, address: string, more = {}) => call('/mail/contacts', { token: a.token, body: { personId, address, ...more } });
/** Enviar con archivos: `mail` en JSON y cada archivo aparte, como lo hace la app. */
async function sendForm(path: string, token: string, mail: object, files: { name: string; type?: string; data: string | Uint8Array<ArrayBuffer> }[]) {
  const form = new FormData(); form.set('mail', JSON.stringify(mail));
  for (const f of files) form.append('file', new Blob([f.data], { type: f.type ?? 'application/octet-stream' }), f.name);
  const res = await fetch(`${API}/api/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
  return { status: res.status, json: await res.json() as any };
}
const mega = (n: number) => { const b = new Uint8Array(Math.round(n * 1024 * 1024)); for (let i = 0; i < b.length; i += 997) b[i] = i % 251; return b; };
const subjects = (r: any) => r.json.threads.map((t: any) => t.subject);

describe('sin API', () => {
  it('la consulta de un grupo pide a dos personas juntas; con muchas se pide ancho', () => {
    expect(gmailWho({ people: [['a@x.co']], together: false })).toBe('{from:a@x.co to:a@x.co cc:a@x.co} -in:drafts -in:chats');
    expect(graphWho({ people: [['a@x.co', 'a2@x.co'], ['b@x.co']], together: true })).toBe('((participants:a@x.co OR participants:a2@x.co) AND participants:b@x.co)');
    expect(graphWho({ people: [['a"@x.co) OR (x']], together: false })).toBe('participants:a@x.coORx');
    expect(graphWho({ people: Array.from({ length: 7 }, (_, i) => [`p${i}@x.co`]), together: true })).not.toContain('AND');
  });
  // A quién se responde y qué va aparte lo decide contracts/mail-tree.ts (apps/web/test/mail-tree.test.ts). Aquí, a cuál contesta cada uno.
  it('Gmail: el correo al que contesta sale de sus encabezados; si nombra uno que no tengo, el más cercano', () => {
    const x = (id: string, inReplyTo: string | null, references: string | null = null) => ({ id, internetId: `<${id}@x>`, inReplyTo, references });
    const r = byHeaders([x('1', null), x('2', '<1@x>'), x('3', null, '<1@x> <2@x>'), x('4', '<otro@x>', '<1@x>\r\n <2@x> <otro@x>'), x('5', '<nada@x>'), { ...x('6', 'texto suelto'), internetId: null }]);
    expect([...r.values()]).toEqual([{ parent: null, orphan: false }, { parent: '1', orphan: false }, { parent: '2', orphan: false }, { parent: '2', orphan: true }, { parent: null, orphan: true }, { parent: null, orphan: false }]);
  });
  it('Outlook: su índice es el del correo al que contesta con cinco bytes más', () => {
    const root = Buffer.alloc(22, 7), step = (...n: number[]) => Buffer.concat([root, ...n.map((k) => Buffer.alloc(5, k))]).toString('base64');
    const r = byIndex([{ id: '1', index: root.toString('base64') }, { id: '2', index: step(1) }, { id: '3', index: step(1, 2) }, { id: '4', index: step(1, 9, 3) }, { id: '5', index: Buffer.alloc(22, 5).toString('base64') }, { id: '6', index: null }]);
    expect([...r.values()]).toEqual([{ parent: null, orphan: false }, { parent: '1', orphan: false }, { parent: '2', orphan: false }, { parent: '2', orphan: true }, { parent: null, orphan: false }, { parent: null, orphan: false }]);
  });
  it('mismo nombre: hace falta el nombre y otro más', () => {
    expect(sameName('Ana Torres', 'Torres, Ana María')).toBe(true);
    expect(sameName('Ana Torres', 'Ana Gómez')).toBe(false);
    expect(sameName('Ana', 'Ana Gómez')).toBe(false);
  });
  it('al llevar un correo al chat se corta lo citado aunque Gmail parta el encabezado', () => {
    expect(cleanBody('Listo, va hoy.\n\nEl mié, 2 dic 2026 a la(s) 12:54 p.m., Ana Torres (ana@sur.example)\nescribió:\n\n> Hola').text).toBe('Listo, va hoy.');
    expect(cleanBody('El lun, 1 dic 2026, Ana escribió:\n> ¿Cuántos son?\n\nSon doce.\n\n> ¿Cuándo?\n\nEl viernes.').text.replace(/\n+/g, '|')).toBe('Son doce.|El viernes.');
  });
  it('lo que se cita al contestar se vuelve a leer igual: quién, cuándo y qué, en español y en inglés', () => {
    const m = { from: { email: 'ana@sur.example', name: 'Ana Torres' }, date: '2026-12-02T17:54:00.000Z', body: '¿Cuántos son?\n\n> Lo de antes\n\nGracias.\n' };
    expect(quoteBelow(m, 'es', 'America/Bogota')).toMatch(/^El mié, 2 (?:de )?dic (?:de )?2026 a las 12:54, Ana Torres <ana@sur\.example> escribió:\n> ¿Cuántos son\?\n> \n>> Lo de antes\n> \n> Gracias\.$/);
    for (const [lang, zone, at] of [['es', 'America/Bogota', '2026-12-02T12:54'], ['en', 'America/Bogota', '2026-12-02T12:54'], ['es', 'Asia/Tokyo', '2026-12-03T02:54'], ['es', 'No/Existe', '2026-12-02T12:54']] as const) {
      const all = `Son doce.\n\n${quoteBelow(m, lang, zone)}`;
      expect(cleanBody(all).text).toBe('Son doce.'); expect(quotedIn(all).at(-1)).toMatchObject({ from: { email: 'ana@sur.example', name: 'Ana Torres' }, at, text: expect.stringContaining('¿Cuántos son?') });
    }
    // De quien no se sabe el nombre, su dirección.
    expect(cleanBody(`Va.\n\n${quoteBelow({ ...m, from: { email: 'ana@sur.example', name: null } })}`).text).toBe('Va.');
  });
  it('a quien entra le llega lo que venían hablando: hasta un correo que ya lo traiga citado y sin pasarse de largo', () => {
    const m = (id: string, name: string, body: string, more = {}) => ({ id, from: { email: `${name.toLowerCase()}@sur.example`, name }, date: `2026-12-0${id}T15:00:00.000Z`, subject: 'Bodega', body, ...more }) as any;
    const said = (l: any[]) => quotedIn(`Va.\n\n${trailBelow(l)}`).map((q) => [q.from?.name, q.text]);
    const [a, b, c] = [m('1', 'Ana', '¿Les sirve?'), m('2', 'Leo', 'Sí, desde enero.'), m('3', 'Ana', 'Queda para enero.')];
    expect(said([a, b, c])).toEqual([['Ana', '¿Les sirve?'], ['Leo', 'Sí, desde enero.'], ['Ana', 'Queda para enero.']]);
    // El de Leo ya trae debajo el de Ana: no se repite.
    expect(said([a, { ...b, body: `Sí, desde enero.\n\n${quoteBelow(a)}` }, c])).toEqual([['Ana', '¿Les sirve?'], ['Leo', 'Sí, desde enero.'], ['Ana', 'Queda para enero.']]);
    // Lo más viejo se queda afuera antes que lo reciente; el que se contesta va siempre.
    expect(said([a, { ...b, body: 'x'.repeat(70_000) }, c])).toEqual([['Ana', 'Queda para enero.']]); expect(said([a, { ...c, body: 'y '.repeat(40_000) }]).length).toBe(1);
  });
});

describe('hilos con el API', () => {
  let leo: Actor, ana: Actor, eva: Actor, luz: Actor, dm: string, group: string;
  beforeAll(async () => {
    leo = await signup('Leo Ruiz'); ana = await signup('Ana Torres'); eva = await signup('Eva Paz'); luz = await signup('Luz Mora');
    const { pool } = await import('../src/db.ts');
    // Todos se conocen: comparten un chat. Eva es de la empresa de Leo.
    await pool.query('UPDATE users SET primary_org_id = $2 WHERE id = $1', [eva.id, leo.orgId]);
    await pool.query("INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1,$2,'member') ON CONFLICT DO NOTHING", [leo.orgId, eva.id]);
    const made = randomUUID();
    await pool.query("INSERT INTO conversations (id, kind, name, created_by) VALUES ($1,'multi',$2,$3)", [made, `Cobros ${run}`, leo.id]);
    for (const u of [leo, ana, eva]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [made, u.id]);
    group = made; dm = randomUUID();
    await pool.query("INSERT INTO conversations (id, kind, dm_key, created_by) VALUES ($1,'direct',$2,$3)", [dm, [leo.id, ana.id].sort().join(':'), leo.id]);
    for (const u of [leo, ana]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [dm, u.id]);
    await connect(leo, 'google', 'leo@norte.example');
  });

  it('sin direcciones guardadas no se busca nada; la sugerencia sale de mi buzón y se pregunta', async () => {
    const r = await call(`/mail/with/person/${ana.id}`, { token: leo.token });
    expect(r.json).toMatchObject({ threads: [], known: 0, accounts: 1 });
    expect((await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' })).json).toEqual({ added: [], suggestions: [{ name: 'Ana Torres', email: 'ana@sur.example' }] });
    // Luz no comparte nada con Leo: ni se busca ni se guarda.
    expect((await call(`/mail/with/person/${luz.id}`, { token: leo.token })).status).toBe(404);
    expect((await save(leo, luz.id, 'luz@sur.example')).status).toBe(404);
  });
  it('la libreta es privada, una dirección es de una sola persona y no puede ser la mía', async () => {
    const r = await save(leo, ana.id, 'Ana@Sur.example');
    expect(r.status).toBe(201); expect(r.json).toMatchObject({ address: 'ana@sur.example', label: 'work' });
    expect((await call('/mail/contacts', { token: ana.token })).json.contacts).toEqual([]);
    expect((await call(`/mail/contacts/${r.json.id}`, { token: ana.token, method: 'DELETE' })).status).toBe(404);
    expect((await save(leo, eva.id, 'ana@sur.example')).status).toBe(409);
    expect((await save(leo, ana.id, 'leo@norte.example')).status).toBe(400);
    expect((await call(`/mail/with/person/${ana.id}/suggest`, { token: leo.token, method: 'POST' })).json.suggestions).toEqual([]);
  });
  it('con una persona: sus hilos, sin los que solo se parecen; en el chat directo sale lo mismo', async () => {
    const r = await call(`/mail/with/person/${ana.id}`, { token: leo.token });
    expect(subjects(r)).toEqual(['Cobro de noviembre', 'Almuerzo']);
    expect(r.json.threads[0]).toMatchObject({ mails: 4, unread: true, last: { mine: false, from: { email: 'ana@sur.example' } } });
    expect(r.json.threads[0].people.map((p: any) => p.email)).not.toContain('leo@norte.example');
    expect(subjects(await call(`/mail/with/chat/${dm}`, { token: leo.token }))).toEqual(['Cobro de noviembre', 'Almuerzo']);
    // Ana, en ese mismo chat, no ve nada de lo de Leo.
    expect((await call(`/mail/with/chat/${dm}`, { token: ana.token })).json).toMatchObject({ threads: [], accounts: 0 });
    expect((await call(`/mail/with/chat/${dm}`, { token: luz.token })).status).toBeGreaterThanOrEqual(403);
  });
  it('con un grupo: donde hay dos del grupo y alguno de afuera; se pueden poner y quitar a mano', async () => {
    expect((await call(`/mail/with/chat/${group}`, { token: leo.token })).json).toMatchObject({ threads: [], known: 1, others: 2 });
    await save(leo, eva.id, 'eva@norte.example');
    const link = (threadId: string, state: string | null) => call(`/mail/with/chat/${group}/link`, { token: leo.token, method: 'PUT', body: { provider: 'google', threadId, state } });
    expect(subjects(await call(`/mail/with/chat/${group}`, { token: leo.token }))).toEqual(['Cobro de noviembre']);
    expect((await link('th-luz', 'linked')).status).toBe(200);
    const r = await call(`/mail/with/chat/${group}`, { token: leo.token });
    expect(r.json.threads.map((t: any) => [t.subject, !!t.linked])).toEqual([['Cobro de noviembre', false], ['Contrato', true]]);
    expect((await call('/mail/contacts', { token: leo.token })).json).toMatchObject({ accounts: 1, chats: [group] });
    await link('th-cobro', 'hidden'); await link('th-luz', null);
    expect(subjects(await call(`/mail/with/chat/${group}`, { token: leo.token }))).toEqual([]);
    await link('th-cobro', null);
    expect(subjects(await call(`/mail/with/chat/${group}`, { token: leo.token }))).toEqual(['Cobro de noviembre']);
  });
  it('donde se puede escribir en anónimo no se busca por sus miembros', async () => {
    const { pool } = await import('../src/db.ts');
    const place = (await pool.query("INSERT INTO workspaces (name, owning_org_id, created_by) VALUES ('C', $1, $2) RETURNING id", [leo.orgId, leo.id])).rows[0].id;
    await pool.query('INSERT INTO communities (workspace_id) VALUES ($1)', [place]);
    await pool.query('INSERT INTO anon_rooms (community_id, conversation_id) VALUES ($1,$2)', [place, group]);
    expect((await call(`/mail/with/chat/${group}`, { token: leo.token })).json).toMatchObject({ threads: [], known: 0, others: 0 });
    await pool.query('UPDATE anon_rooms SET archived_at = now() WHERE conversation_id = $1', [group]);
  });
  it('un hilo como chat: sin borradores, citas ni firmas, con quién entró y sus archivos', async () => {
    const t = (await call('/mail/threads/google/th-cobro', { token: leo.token })).json;
    expect(t.items.map((i: any) => i.text)).toEqual(['Hola Leo,\n\n¿Nos ayudas con el cobro?', 'Claro, sumo a Eva.', 'Va adjunto.', 'Gracias, ya lo paso a pago.']);
    expect(t.items.map((i: any) => [i.mine, i.ours])).toEqual([[false, false], [true, false], [false, true], [false, false]]);
    expect(t.items[1].added.map((p: any) => p.name)).toEqual(['Eva Paz']);
    expect(t).toMatchObject({ mails: 4, cut: false, lastId: 'h4', reply: { to: [{ email: 'ana@sur.example' }], cc: [{ email: 'eva@norte.example' }] } });
    // Con qué cargo firma cada quien de afuera. Lo mío no hace falta.
    expect(t.signs).toEqual({ 'ana@sur.example': { role: 'Coordinadora', phones: [] } });
    const f = await call('/mail/messages/google/h3/files/0', { token: leo.token });
    expect(f.buf.toString()).toBe('%PDF-1.4 cobro');
    expect((await call('/mail/messages/google/h3', { token: leo.token })).json.threadId).toBe('th-cobro');
    expect((await call('/mail/messages/google/h3/files/1', { token: leo.token })).status).toBe(404);
    expect((await call('/mail/threads/google/th-cobro', { token: ana.token })).status).toBe(409);
  });
  it('llevar el hilo al chat: lo que se vio, con sus archivos, y nada de lo que llegue después', async () => {
    const r = await call('/mail/share', { token: leo.token, body: { provider: 'google', messageId: 'h3', threadId: 'th-cobro', conversationIds: [group], comment: 'Miren' } });
    expect(r.status).toBe(201);
    const id = r.json.emails[0].id;
    const card = (await call(`/mail/shared/${id}`, { token: ana.token })).json;
    expect(card.thread).toMatchObject({ mails: 3, count: 3 }); expect(card.thread.items).toBeUndefined(); expect(card.thread.last).toHaveLength(2);
    const full = (await call(`/mail/shared/${id}?full=1`, { token: ana.token })).json;
    // Lo que se lee en una firma es para quien mira su buzón: no va en la tarjeta.
    expect(JSON.stringify([card, full, r.json])).not.toMatch(/Coordinadora|signs/);
    expect(full.thread.items.map((i: any) => [i.text, i.out])).toEqual([['Hola Leo,\n\n¿Nos ayudas con el cobro?', false], ['Claro, sumo a Eva.', true], ['Va adjunto.', true]]);
    expect((await call(`/mail/shared/${id}/attachments/${full.thread.items[2].files[0].id}`, { token: ana.token })).buf.toString()).toBe('%PDF-1.4 cobro');
    const ev = (await call(`/conversations/${group}/events?after=0&limit=500`, { token: ana.token })).json.events.filter((e: any) => e.type === 'mail.updated' && e.email.id === id);
    expect(ev.length).toBeGreaterThan(0); expect(JSON.stringify(ev)).not.toContain('sumo a Eva');
    // Reenviar la tarjeta lleva el mismo hilo.
    const fw = await call(`/mail/shared/${id}/forward`, { token: leo.token, body: { conversationIds: [dm] } });
    expect(fw.json.emails[0].thread.count).toBe(3);
    // Un correo de otro hilo no entra.
    expect((await call('/mail/share', { token: leo.token, body: { provider: 'google', messageId: 'l1', threadId: 'th-cobro', conversationIds: [group] } })).status).toBe(404);
  });
  it('responder: a los que se mostraron; si alguien entró mientras tanto, no sale', async () => {
    const before = (await sentOut()).length, send = (recipients: string[]) => call('/mail/threads/google/th-cobro/reply', { token: leo.token, body: { body: 'Perfecto.', recipients } });
    expect((await send(['ana@sur.example'])).json.code ?? (await send(['ana@sur.example'])).json.error?.code).toBe('recipients_changed');
    expect((await sentOut()).length).toBe(before);
    expect((await send(['ana@sur.example', 'eva@norte.example'])).status).toBe(200);
    const out = (await sentOut()).slice(before);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ threadId: 'th-cobro', inReplyTo: '<h4@mock>' });
    expect(out[0].to).toContain('ana@sur.example'); expect(out[0].cc).toContain('eva@norte.example'); expect(`${out[0].to}${out[0].cc}`).not.toContain('leo@');
    // Queda en el hilo de una vez.
    expect((await call('/mail/threads/google/th-cobro', { token: leo.token })).json.items.at(-1)).toMatchObject({ text: 'Perfecto.', mine: true });
    await fake('/__mail', { id: `n${run}`, thread: 'th-cobro', from: 'Ana Torres <ana@sur.example>', to: 'Leo Ruiz <leo@norte.example>', cc: 'Eva Paz <eva@norte.example>, Jefe <jefe@sur.example>', subject: 'Re: Cobro de noviembre', text: 'Sumo a mi jefe', box: 'leo@norte.example' });
    expect((await send(['ana@sur.example', 'eva@norte.example'])).status).toBe(409);
    expect((await sentOut()).length).toBe(before + 1);
  });
  it('un hilo que empezó con un reenvío: la respuesta sale con el asunto que se mostró, y se dice quién volvió con otra dirección', async () => {
    const put = (id: string, more: object) => fake('/__mail', { id, thread: 'th-fwd', from: 'Rosa Vela <rosa.vela@andina.example>', to: 'Leo Ruiz <leo@norte.example>', box: 'leo@norte.example', alt: true, ...more });
    await put('fw1', { subject: 'Fwd: Factura 12', text: 'Va la factura.', at: Date.now() - 7200_000 });
    await put('fw2', { from: 'Rosa Vela <rosa.vela@andina-dev.example>', subject: 'Re: Factura 12', text: 'Les escribo desde este correo.', at: Date.now() - 3600_000 });
    const t = (await call('/mail/threads/google/th-fwd', { token: leo.token })).json, before = (await sentOut()).length;
    expect(t).toMatchObject({ subject: 'Fwd: Factura 12', reply: { to: [{ email: 'rosa.vela@andina-dev.example' }], subject: 'Re: Factura 12' } });
    expect(t.items.map((i: any) => [i.text, i.added, i.again])).toEqual([['Va la factura.', [], undefined], ['Les escribo desde este correo.', [], [{ email: 'rosa.vela@andina-dev.example', name: 'Rosa Vela' }]]]);
    expect((await call('/mail/threads/google/th-fwd/reply', { token: leo.token, body: { body: 'Recibido.', recipients: [...t.reply.to, ...t.reply.cc].map((p: any) => p.email) } })).status).toBe(200);
    expect((await sentOut())[before].subject).toBe(t.reply.subject);
  });
  it('un hilo con ramas: cada quien en lo suyo, y lo que se conteste le llega solo a quien toca', async () => {
    const t = (await call('/mail/threads/google/th-arbol', { token: leo.token })).json, mails = (l: any[]) => l.map((p) => p.email);
    expect(t.items.map((i: any) => [i.id, i.aside ?? null, i.text])).toEqual([['a1', null, '¿Nos mandan la propuesta esta semana?'], ['a2', 'a2', 'Rosa, ¿alcanzamos?'], ['a3', 'a2', 'Alcanzamos, pero no bajes el precio.'], ['a4', null, 'Claro, sale el jueves.'], ['a5', 'a5', 'Entre nos: ¿hay descuento por volumen?']]);
    // El reenvío señala el correo que ya está en el hilo, sin repetirlo.
    expect(t.items.map((i: any) => i.re ?? null)).toEqual([null, 'a1', 'a2', 'a1', 'a4']);
    expect(t.items[1]).toMatchObject({ fwd: true, quoted: [{ id: 'a1', text: '', from: { email: 'nora@oriente.example' } }], added: [] });
    expect(t.circles.map((c: any) => [c.id, c.of, !!c.fwd, mails(c.reply.to), mails(c.reply.cc), c.owed, c.lastId])).toEqual([
      [null, null, false, ['nora@oriente.example'], ['beto@oriente.example', 'iris@norte.example'], false, 'a4'], ['a2', 'a1', true, ['rosa@norte.example'], [], false, 'a3'], ['a5', 'a4', false, ['beto@oriente.example'], [], true, 'a5']]);
    // Si no escojo, a quien me escribió de último: solo a Beto.
    expect(t).toMatchObject({ front: 'a5', lastId: 'a4', owed: true, reply: { to: [{ email: 'beto@oriente.example' }], cc: [] } });
    const say = (body: string, on: string | null | undefined, recipients: string[]) => call('/mail/threads/google/th-arbol/reply', { token: leo.token, body: { body, recipients, ...(on === undefined ? {} : { on }) } }), before = (await sentOut()).length;
    // Se mostró que iba a uno y ahí están todos: no sale.
    expect((await say('No.', null, ['beto@oriente.example'])).status).toBe(409);
    // De un correo que ya no está en el hilo no se sabe a quiénes: tampoco sale.
    expect((await say('No.', 'l1', ['beto@oriente.example'])).status).toBe(409);
    expect((await sentOut()).length).toBe(before);
    expect((await say('Sí, desde cien.', undefined, ['beto@oriente.example'])).status).toBe(200);
    expect((await say('Va adjunta.', null, ['nora@oriente.example', 'beto@oriente.example', 'iris@norte.example'])).status).toBe(200);
    // Con el id de cualquiera de sus correos.
    expect((await say('Listo, Rosa.', 'a3', ['rosa@norte.example'])).status).toBe(200);
    const out = (await sentOut()).slice(before);
    expect(out.map((o) => [o.to, o.cc, o.inReplyTo])).toEqual([['Beto Cano <beto@oriente.example>', null, '<a5@mock>'], ['Nora Sanz <nora@oriente.example>', 'Beto Cano <beto@oriente.example>, Iris Pardo <iris@norte.example>', '<a4@mock>'], ['Rosa Vela <rosa@norte.example>', null, '<a3@mock>']]);
    const now = (await call('/mail/threads/google/th-arbol', { token: leo.token })).json;
    expect(now.items.slice(5).map((i: any) => [i.text, i.aside ?? null])).toEqual([['Sí, desde cien.', 'a5'], ['Va adjunta.', null], ['Listo, Rosa.', 'a2']]);
    expect(now.owed).toBe(false);
  });
  it('quien entra al contestar recibe también el correo que se contesta; si no entra nadie, no se repite', async () => {
    const put = (id: string, more: object) => fake('/__mail', { id, thread: 'th-suma', box: 'leo@norte.example', subject: 'Bodega', ...more }), hora = 3600_000;
    await put('s1', { from: 'Nora Sanz <nora@oriente.example>', to: 'Leo Ruiz <leo@norte.example>', cc: 'Beto Cano <beto@oriente.example>', text: '¿Les sirve la bodega del centro?', at: Date.now() - 5 * hora });
    await put('s2', { from: 'Nora Sanz <nora@oriente.example>', to: 'Leo Ruiz <leo@norte.example>', text: 'Entre nos: la del norte es más barata.', at: Date.now() - 4 * hora, re: 's1' });
    const say = async (body: object) => { const n = (await sentOut()).length, r = await call('/mail/threads/google/th-suma/reply', { token: leo.token, body: { body: 'Nos sirve.', timezone: 'America/Bogota', ...body } }); expect(r.status).toBe(200); return (await sentOut())[n]; };
    const todos = ['nora@oriente.example', 'beto@oriente.example'];
    expect((await say({ on: null, recipients: todos })).text).toBe('Nos sirve.');
    // A menos gente tampoco: ya lo tienen.
    expect((await say({ on: null, recipients: todos, to: ['beto@oriente.example'], cc: [] })).text).toBe('Nos sirve.');
    // Entra Iris, en copia oculta o en copia: le llega lo que vieron todos, y nunca lo que Nora escribió aparte.
    for (const more of [{ bcc: ['iris@norte.example'] }, { to: ['nora@oriente.example'], cc: ['beto@oriente.example', 'iris@norte.example'] }]) {
      const { text } = await say({ on: null, recipients: todos, ...more });
      // Lo último lo escribí yo desde chaggu, sin citar nada: igual le llega la pregunta de Nora.
      expect(text).toMatch(/^Nos sirve\.\n\nEl .+, leo@norte\.example escribió:\n> Nos sirve\./); expect(text).toMatch(/\n>+ .+, Nora Sanz <nora@oriente\.example> escribió:\n>+ ¿Les sirve la bodega del centro\?$/); expect(text).not.toContain('Entre nos');
    }
    // Y se lee como siempre: sin repetir lo citado, y con Iris adentro desde ahí.
    const t = (await call('/mail/threads/google/th-suma', { token: leo.token })).json;
    expect(t.items.at(-1)).toMatchObject({ text: 'Nos sirve.', added: [{ email: 'iris@norte.example' }] });
    // A Rosa solo le mandé uno aparte: si ahí sumo a Eva, no se les cita lo que hablé con Nora.
    await put('s3', { from: 'Leo Ruiz <leo@norte.example>', to: 'Rosa Vela <rosa@norte.example>', subject: 'Fwd: Bodega', text: 'Rosa, ¿la vemos el lunes?', re: t.lastId });
    expect((await say({ on: 's3', recipients: ['rosa@norte.example'], cc: ['eva@norte.example'] })).text).toMatch(/^Nos sirve\.\n\nEl .+ escribió:\n> Rosa, ¿la vemos el lunes\?$/);
    // Sumar a alguien a un aparte le muestra ese aparte: la app lo avisa antes de enviar.
    expect((await say({ on: 's2', recipients: ['nora@oriente.example'], to: ['nora@oriente.example'], cc: ['iris@norte.example'], lang: 'en' })).text).toMatch(/^Nos sirve\.\n\nOn .+, Nora Sanz <nora@oriente\.example> wrote:\n> Entre nos: la del norte es más barata\.\n> \n> On .+, Nora Sanz <nora@oriente\.example> wrote:\n>> ¿Les sirve la bodega del centro\?$/);
  });
  it('siguieron sin alguien: si le vuelvo a escribir no se le cita lo que dijeron después; y el buzón de un área sigue en lo de todos', async () => {
    await sinLuz('1'); await sinLuz('2');
    const t = (await call('/mail/threads/google/th-sin1', { token: leo.token })).json, todos = [...t.reply.to, ...t.reply.cc].map((p: any) => p.email);
    expect(todos).toEqual(['nora@oriente.example', 'beto@oriente.example', 'marketing@oriente.example']); expect(t.items[1]).toMatchObject({ left: [{ email: 'luz@oriente.example' }] });
    const say = async (n: string, body: object) => { const was = (await sentOut()).length, r = await call(`/mail/threads/google/th-sin${n}/reply`, { token: leo.token, body: { body: 'El martes.', timezone: 'America/Bogota', recipients: todos, on: null, ...body } }); expect(r.status).toBe(200); return (await sentOut())[was]; };
    // Se contesta el último, aunque Luz no lo tenga: solo que no se le cita.
    expect(await say('1', { to: ['luz@oriente.example'], cc: [] })).toMatchObject({ text: 'El martes.', inReplyTo: '<w2-1@mock>' });
    // Entra Iris y vuelve Luz: a Iris le llega lo de antes, pero solo lo que Luz ya tenía.
    const { text, inReplyTo } = await say('2', { cc: [...todos.slice(1), 'luz@oriente.example', 'iris@norte.example'] });
    expect(inReplyTo).toBe('<w2-2@mock>'); expect(text).toMatch(/> ¿Cuándo hacemos el traslado\?$/); expect(text).not.toContain('Luz sale');
    // Y el hilo sigue siendo uno, con las dos, y ya no me toca responder.
    const luego = (await call('/mail/threads/google/th-sin2?fresh=1', { token: leo.token })).json;
    expect(luego).toMatchObject({ owed: false, mails: 3 }); expect(luego.circles).toBeUndefined(); expect(luego.items[2].added.map((p: any) => p.email)).toEqual(['luz@oriente.example', 'iris@norte.example']);
    expect([...luego.reply.to, ...luego.reply.cc].map((p: any) => p.email).sort()).toEqual([...todos, 'iris@norte.example', 'luz@oriente.example'].sort());
  });
  it('en la lista, cada quien ve lo suyo: lo que le reenvié a otra persona no tapa lo que me preguntaron', async () => {
    const put = (id: string, more: object) => fake('/__mail', { id, thread: 'th-pend', box: 'leo@norte.example', ...more }), hora = 3600_000;
    await put('q1', { from: 'Beto Cano <beto@oriente.example>', to: 'Leo Ruiz <leo@norte.example>', subject: 'Póliza', text: '¿Me mandas la póliza?', at: Date.now() - 5 * hora });
    await put('q2', { from: 'Leo Ruiz <leo@norte.example>', to: 'Rosa Vela <rosa@norte.example>', subject: 'Fwd: Póliza', text: 'Rosa, ¿la tienes?', at: Date.now() - 4 * hora, labels: ['SENT'], re: 'q1' });
    const de = async (email: string) => (await call('/mail/with/many', { token: leo.token, body: { emails: [email] } })).json.threads.find((t: any) => t.subject === 'Póliza');
    expect(await de('beto@oriente.example')).toMatchObject({ mails: 2, owed: true, last: { from: { email: 'beto@oriente.example' }, snippet: '¿Me mandas la póliza?', mine: false } });
    expect((await de('beto@oriente.example')).here).toEqual([null]);
    const rosa = await de('rosa@norte.example');
    expect(rosa.here).toEqual(['q2']);
    // Y con el hilo abierto se sabe dónde está Rosa aunque alguien haya escrito después de pedir la lista.
    expect(rosa.near).toEqual({ people: [['rosa@norte.example']], need: 1 });
    expect(rosa).toMatchObject({ owed: false, last: { mine: true, snippet: 'Rosa, ¿la tienes?' } });
    expect(rosa.ask).toBeUndefined();
    // «Ya está» es de todo el hilo.
    expect((await call('/people/done', { token: leo.token, body: { at: new Date().toISOString(), of: { channel: 'mail', provider: 'google', threadId: 'th-pend' } } })).status).toBe(200);
    expect(await de('beto@oriente.example')).toMatchObject({ owed: false });
  });
  it('llevar al chat un hilo con ramas: lo de todos no trae lo que va aparte; un aparte, solo si se escoge', async () => {
    const llevar = async (messageId: string) => { const r = await call('/mail/share', { token: leo.token, body: { provider: 'google', messageId, threadId: 'th-arbol', conversationIds: [group] } }); expect(r.status).toBe(201); return (await call(`/mail/shared/${r.json.emails[0].id}?full=1`, { token: ana.token })).json; };
    const todos = await llevar('a4');
    expect(todos.thread.items.map((i: any) => i.text)).toEqual(['¿Nos mandan la propuesta esta semana?', 'Claro, sale el jueves.']);
    expect(todos.thread).toMatchObject({ mails: 2 }); expect(todos.thread.people.map((p: any) => p.email)).not.toContain('rosa@norte.example');
    expect(JSON.stringify(todos)).not.toMatch(/Entre nos|no bajes|aside/);
    const aparte = await llevar('a5');
    expect(aparte.thread.items.map((i: any) => i.text)).toEqual(['¿Nos mandan la propuesta esta semana?', 'Claro, sale el jueves.', 'Entre nos: ¿hay descuento por volumen?']);
    expect(JSON.stringify(aparte)).not.toMatch(/no bajes|aside/);
  });
  it('un correo nuevo sale desde mi cuenta, y un asunto no puede meter otro destinatario', async () => {
    const send = (body: object, a = leo) => call('/mail/send', { token: a.token, body: { provider: 'google', to: ['Ana@Sur.example', 'ana@sur.example'], subject: 'Reunión del martes\r\nBcc: otro@x.example', body: '¿Te sirve a las 3?', ...body } });
    const ok = (await send({})).json;
    expect(ok).toEqual({ ok: true, threadId: expect.any(String) });
    // Queda en lo hablado con esa persona, y con lo que devuelve se abre de una vez.
    expect((await call(`/mail/threads/google/${ok.threadId}`, { token: leo.token })).json.items).toMatchObject([{ text: '¿Te sirve a las 3?', mine: true }]);
    expect((await call(`/mail/with/person/${ana.id}`, { token: leo.token })).json.threads[0]).toMatchObject({ id: ok.threadId, last: { mine: true }, unread: false, owed: false });
    const last = (await sentOut()).at(-1);
    expect(last).toMatchObject({ provider: 'google', threadId: null, to: 'Ana Torres <ana@sur.example>', cc: null, inReplyTo: null });
    expect(Buffer.from(/=\?UTF-8\?B\?(.+)\?=/.exec(last.subject)![1]!, 'base64').toString('utf8')).toBe('Reunión del martes Bcc: otro@x.example');
    expect((await send({ to: ['nada'] })).status).toBe(400); expect((await send({ body: '  ' })).status).toBe(400);
    // Sin buzón conectado, o con la cuenta de otro, no sale nada.
    expect((await send({}, ana)).status).toBe(409); expect((await send({ account: randomUUID() })).status).toBe(409);
  });
  it('dos cuentas de Gmail a la vez: se ven juntas, y cada correo se abre en la suya', async () => {
    await connect(leo, 'google', 'leo.ruiz@correo.example');
    const c = (await call('/mail/connections', { token: leo.token })).json.connections[0];
    expect(c.accountEmail).toBe('leo@norte.example'); expect(c.accounts.map((a: any) => a.email)).toEqual(['leo@norte.example', 'leo.ruiz@correo.example']);
    const other = (await call('/mail/send', { token: leo.token, body: { provider: 'google', account: c.accounts[1].id, to: ['beto@otro.example'], subject: 'Desde la otra', body: 'Hola' } })).json.threadId;
    expect(other.startsWith(`${c.accounts[1].id}~`)).toBe(true); expect((await call(`/mail/threads/google/${encodeURIComponent(other)}`, { token: leo.token })).json).toMatchObject({ id: other, accountEmail: 'leo.ruiz@correo.example' });
    const t = (await call(`/mail/with/person/${ana.id}`, { token: leo.token })).json.threads.find((x: any) => x.subject === 'Fotos del paseo');
    expect(t.id).toBe(`${c.accounts[1].id}~th-otra`);
    const full = (await call(`/mail/threads/google/${encodeURIComponent(t.id)}`, { token: leo.token })).json;
    // Abierto suelto (un cuadro fijado, un enlace) también dice de qué conversación es, en su cuenta.
    expect((await call(`/mail/messages/google/${encodeURIComponent(`${c.accounts[1].id}~p1`)}`, { token: leo.token })).json).toMatchObject({ id: `${c.accounts[1].id}~p1`, threadId: t.id });
    expect(full.items[0].text).toBe('Mira las fotos'); expect(full.items[0].id).toBe(`${c.accounts[1].id}~p1`);
    expect((await call(`/mail/messages?provider=google&box=inbox&account=${c.accounts[1].id}`, { token: leo.token })).json.items.map((i: any) => [i.id, i.threadId])).toEqual([[`${c.accounts[1].id}~p1`, `${c.accounts[1].id}~th-otra`]]);
    const shared = (await call('/mail/share', { token: leo.token, body: { provider: 'google', messageId: `${c.accounts[1].id}~p1`, conversationIds: [group] } })).json.emails[0];
    expect((await call(`/mail/shared/${shared.id}/original`, { token: ana.token })).json.body).toBe('Mira las fotos');
    // Volver a conectar la misma no la repite; quitar una deja la otra. La cuenta de otra persona no sirve.
    await connect(leo, 'google', 'leo.ruiz@correo.example');
    expect((await call('/mail/connections', { token: leo.token })).json.connections[0].accounts).toHaveLength(2);
    expect((await call(`/mail/threads/google/${encodeURIComponent(t.id)}`, { token: ana.token })).status).toBe(409);
    await call(`/mail/connections/google?account=${c.accounts[1].id}`, { token: leo.token, method: 'DELETE' });
    expect((await call('/mail/connections', { token: leo.token })).json.connections[0].accounts.map((a: any) => a.email)).toEqual(['leo@norte.example']);
  });
  it('el mismo hilo en dos cuentas mías sale una vez, desde la que toca responder; si lo quito de un grupo no vuelve por la otra', async () => {
    await connect(leo, 'google', 'leo.ruiz@correo.example');
    const [one, two] = (await call('/mail/connections', { token: leo.token })).json.connections[0].accounts.map((a: any) => a.id), at = Date.now() - 3600_000;
    const put = (box: string, thread: string, more: object = {}) => fake('/__mail', { id: `${thread}-${box[4]}`, thread, from: 'Ana Torres <ana@sur.example>', to: 'Leo Ruiz <leo@norte.example>', cc: 'Leo Ruiz <leo.ruiz@correo.example>, Eva Paz <eva@norte.example>', subject: 'Visita a la planta', text: '¿Vienes el sábado?', box, at, ...more });
    await put('leo@norte.example', 'tw-a'); await put('leo.ruiz@correo.example', 'tw-b', { subject: 'Fwd: Visita a la planta', at: at + 20_000 });
    // Otro con el mismo asunto y otra hora no es el mismo; tampoco uno de la misma hora que dice otra cosa.
    await put('leo.ruiz@correo.example', 'tw-c', { at: at - 5 * 86400_000, text: 'La visita pasada.' });
    await put('leo@norte.example', 'tw-d', { at: at - 5 * 86400_000, text: 'La visita de la otra sede.' });
    const seen = async (path: string) => (await call(path, { token: leo.token })).json.threads.filter((t: any) => /Visita/.test(t.subject)).map((t: any) => t.id);
    expect((await seen(`/mail/with/person/${ana.id}?fresh=1`)).sort()).toEqual([`${two}~tw-c`, 'tw-a', 'tw-d'].sort());
    // Le contesté desde la segunda: ese buzón va más adelante y es el que se muestra.
    await put('leo.ruiz@correo.example', 'tw-b', { id: 'tw-b2', from: 'Leo Ruiz <leo.ruiz@correo.example>', to: 'Ana Torres <ana@sur.example>', cc: '', subject: 'Re: Visita a la planta', text: 'Sí, allá nos vemos.', at: at + 600_000 });
    expect((await seen(`/mail/with/person/${ana.id}?fresh=1`)).sort()).toEqual([`${two}~tw-b`, `${two}~tw-c`, 'tw-d'].sort());
    expect((await seen(`/mail/with/chat/${group}?fresh=1`))[0]).toBe(`${two}~tw-b`);
    expect((await call(`/mail/with/chat/${group}/link`, { method: 'PUT', token: leo.token, body: { provider: 'google', threadId: `${two}~tw-b`, state: 'hidden' } })).status).toBe(200);
    expect(await seen(`/mail/with/chat/${group}?fresh=1`)).not.toContain('tw-a');
    await call(`/mail/connections/google?account=${two}`, { token: leo.token, method: 'DELETE' });
    expect(one).not.toBe(two);
  });
  it('Outlook: lo mismo', async () => {
    await connect(eva, 'microsoft', 'leo@norte.example');
    await save(eva, ana.id, 'ana@sur.example');
    const r = await call(`/mail/with/person/${ana.id}`, { token: eva.token });
    expect(subjects(r).filter((x: string) => !/Visita/.test(x))).toEqual(['Reunión del martes Bcc: otro@x.example', 'Cobro de noviembre', 'Almuerzo']); expect(r.json.threads[0].mails).toBeNull();
    // Sale por un borrador: así también Outlook dice en qué hilo quedó, y se puede abrir de una vez.
    const made = (await call('/mail/send', { token: eva.token, body: { provider: 'microsoft', to: ['ana@sur.example'], subject: 'Desde Outlook', body: 'Hola, Ana.' } })).json;
    expect(made).toEqual({ ok: true, threadId: expect.any(String) });
    expect((await call(`/mail/threads/microsoft/${made.threadId}`, { token: eva.token })).json.items).toMatchObject([{ text: 'Hola, Ana.', mine: true }]);
    expect((await call(`/mail/with/person/${ana.id}`, { token: eva.token })).json.threads[0]).toMatchObject({ provider: 'microsoft', subject: 'Desde Outlook', last: { mine: true, snippet: 'Hola, Ana.' } });
    // Los ids de Outlook pasan de 100 letras: llegan al buzón (404: no existe), no se quedan en la ruta (414).
    for (const path of [`/mail/threads/microsoft/${'A'.repeat(152)}`, `/mail/messages/microsoft/${'A'.repeat(480)}`]) expect((await call(path, { token: eva.token })).status).toBe(404);
    const t = (await call('/mail/threads/microsoft/th-cobro', { token: eva.token })).json;
    expect(t.items[0].text).toBe('Hola Leo,\n\n¿Nos ayudas con el cobro?'); expect(JSON.stringify(t)).not.toContain('Borrador que no ha salido');
    expect(t.items[2].files.map((f: any) => f.name)).toEqual(['cobro.pdf']);
    const before = (await sentOut()).length;
    expect((await call('/mail/threads/microsoft/th-solo/reply', { token: eva.token, body: { body: '¡Vamos!', recipients: ['ana@sur.example'] } })).status).toBe(200);
    expect((await sentOut()).slice(before)[0]).toMatchObject({ provider: 'microsoft', id: 'ms-s1', to: 'ana@sur.example' });
    // Un hilo con ramas. Outlook cita debajo el correo que se contesta: a todos nunca se les contesta sobre uno que va aparte.
    const ramas = (await call('/mail/threads/microsoft/th-arbol', { token: eva.token })).json, todos = ramas.circles[0], de = (texto: string) => ramas.items.find((i: any) => i.text === texto);
    expect(ramas.circles.map((c: any) => c.people.map((p: any) => p.name).sort())).toEqual([['Beto Cano', 'Iris Pardo', 'Nora Sanz'], ['Rosa Vela'], ['Beto Cano']]);
    const a = async (on: string | null, l: any) => { const n = (await sentOut()).length; expect((await call('/mail/threads/microsoft/th-arbol/reply', { token: eva.token, body: { body: 'Va.', on, recipients: [...l.to, ...l.cc].map((p: any) => p.email) } })).status).toBe(200); return (await sentOut())[n]; };
    expect(await a(null, todos.reply)).toMatchObject({ id: todos.lastId, to: 'nora@oriente.example' });
    expect(await a(de('Alcanzamos, pero no bajes el precio.').id, ramas.circles[1].reply)).toMatchObject({ to: 'rosa@norte.example', cc: null });
    const luego = (await call('/mail/threads/microsoft/th-arbol', { token: eva.token })).json.items.slice(-2);
    expect(luego.map((i: any) => [i.text, i.aside ?? null])).toEqual([['Va.', null], ['Va.', ramas.circles[1].id]]);
  });
  it('Outlook cita solo el correo que se contesta: que lo tengan todos los que van o, si no hay uno, ninguno', async () => {
    // Outlook no dice en la lista cuáles partes tiene el hilo: dice quiénes del chat están, y se mira al abrirlo.
    const row = (await call('/mail/with/many', { token: eva.token, body: { emails: ['rosa@norte.example'] } })).json.threads.find((x: any) => x.id === 'th-arbol');
    expect(row).toMatchObject({ mails: null, near: { people: [['rosa@norte.example']], need: 1 } }); expect(row.here).toBeUndefined();
    const say = async (thread: string, body: object) => { const n = (await sentOut()).length, r = await call(`/mail/threads/microsoft/${thread}/reply`, { token: eva.token, body: { body: 'El martes.', ...body } }); expect(r.status).toBe(200); return (await sentOut())[n]; };
    const todos = ['nora@oriente.example', 'beto@oriente.example', 'marketing@oriente.example'];
    await sinLuz('3'); await sinLuz('4');
    const uno = await say('th-sin3', { on: null, recipients: todos }), vuelve = await say('th-sin4', { on: null, recipients: todos, cc: ['luz@oriente.example', 'iris@norte.example'] });
    expect(uno).toMatchObject({ id: 'ms-w2-3', comment: 'El martes.' }); expect(uno.bare).toBeUndefined();
    // Vuelve Luz y entra Iris: lo que Outlook citaría Luz no lo tiene. Se quita y va solo lo que tienen todos.
    expect(vuelve).toMatchObject({ id: 'ms-w2-4', bare: true, cc: 'luz@oriente.example, iris@norte.example' }); expect(vuelve.comment).toMatch(/^El martes\.[^]*> ¿Cuándo hacemos el traslado\?$/); expect(vuelve.comment).not.toContain('Luz sale');
    // Lo que hablé aparte con Rosa trae una imagen, y Nora nunca lo vio: ni el correo ni la imagen le llegan.
    await fake('/__mail', { id: 'z1', thread: 'th-imagen', from: 'Nora Sanz <nora@oriente.example>', to: 'Leo Ruiz <leo@norte.example>', box: 'leo@norte.example', subject: 'Plano', text: '¿Cómo va el plano?', at: Date.now() - 7200_000 });
    await fake('/__mail', { id: 'z2', thread: 'th-imagen', from: 'Rosa Vela <rosa@norte.example>', to: 'Leo Ruiz <leo@norte.example>', box: 'leo@norte.example', subject: 'Re: Plano', text: 'No le digas, pero va tarde.', at: Date.now() - 3600_000, re: 'z1', files: [{ id: 'fz', name: 'captura.png', type: 'image/png', data: 'png', inline: true }] });
    const t = (await call('/mail/threads/microsoft/th-imagen', { token: eva.token })).json, on = t.items[1].id; expect(t.items[1].aside).toBe(on);
    expect(await say('th-imagen', { on, recipients: ['rosa@norte.example'] })).toMatchObject({ id: 'ms-z2', attachments: [] });
    const los2 = await say('th-imagen', { on, recipients: ['rosa@norte.example'], cc: ['nora@oriente.example'] });
    expect(los2).toMatchObject({ bare: true, comment: 'El martes.', attachments: [], to: 'rosa@norte.example', cc: 'nora@oriente.example' });
    const con = await sendForm('/mail/threads/microsoft/th-imagen/reply', eva.token, { body: 'Va.', on, recipients: ['rosa@norte.example'], cc: ['nora@oriente.example'] }, [{ name: 'plano.pdf', type: 'application/pdf', data: 'pdf' }]);
    expect(con.status).toBe(200); expect((await sentOut()).at(-1)).toMatchObject({ bare: true, attachments: ['plano.pdf'] });
    // Si algo falla, no queda un borrador guardado.
    expect(await (await fetch(`${FAKE}/drafts`)).json()).toEqual([]);
  });
  it('copia oculta y archivos: salen con su nombre, y la copia oculta solo la veo yo', async () => {
    const files = [{ name: 'Acta, versión final "2".pdf', type: 'application/pdf', data: '%PDF-1.4 acta' }, { name: 'foto.png', type: 'image/png', data: 'png' }];
    const ok = await sendForm('/mail/send', leo.token, { provider: 'google', to: ['ana@sur.example'], cc: ['Eva@Norte.example', 'ana@sur.example'], bcc: ['jefe@norte.example', 'eva@norte.example'], subject: 'Acta, versión final', body: 'Va el acta.' }, files);
    expect(ok.status).toBe(200);
    const last = (await sentOut()).at(-1);
    // Nadie va dos veces: quien ya está en Para o en Cc no va también oculto. A quien tengo en la libreta le sale con su nombre.
    expect(last).toMatchObject({ to: 'Ana Torres <ana@sur.example>', cc: 'Eva Paz <eva@norte.example>', bcc: 'jefe@norte.example', big: false, files: [{ name: "Acta, versión final '2'.pdf", type: 'application/pdf', size: 13 }, { name: 'foto.png', type: 'image/png', size: 3 }] });
    const t = (await call(`/mail/threads/google/${ok.json.threadId}`, { token: leo.token })).json, item = t.items[0];
    expect(t.subject).toBe('Acta, versión final');
    expect(item.bcc).toEqual([{ name: null, email: 'jefe@norte.example' }]); expect(item.files.map((f: any) => [f.name, f.n])).toEqual([["Acta, versión final '2'.pdf", 0], ['foto.png', 1]]);
    expect((await call(`/mail/messages/google/${item.id}/files/0`, { token: leo.token })).buf.toString()).toBe('%PDF-1.4 acta');
    // Al responder a todos no se delata, y al llevarlo a un chat tampoco.
    expect(JSON.stringify(t.reply)).not.toContain('jefe@'); expect(JSON.stringify(t.people)).not.toContain('jefe@');
    const card = (await call('/mail/share', { token: leo.token, body: { provider: 'google', messageId: item.id, threadId: ok.json.threadId, conversationIds: [group] } })).json.emails[0];
    expect(JSON.stringify((await call(`/mail/shared/${card.id}?full=1`, { token: leo.token })).json)).not.toContain('jefe@');
    const { pool } = await import('../src/db.ts');
    expect(JSON.stringify((await pool.query('SELECT * FROM shared_emails WHERE id = $1', [card.id])).rows[0])).not.toContain('jefe@');
    // Un asunto simple con coma sale tal cual, sin comillas.
    await call('/mail/send', { token: leo.token, body: { provider: 'google', to: ['ana@sur.example'], subject: 'Cobro, noviembre', body: 'Hola' } });
    expect((await sentOut()).at(-1).subject).toBe('Cobro, noviembre');
  });
  it('un archivo solo también es un correo; sin nada, o con más de 25 MB, no sale', async () => {
    const send = (mail: object, files: any[]) => sendForm('/mail/send', leo.token, { provider: 'google', to: ['ana@sur.example'], subject: 'Archivo', body: '', ...mail }, files), before = (await sentOut()).length;
    expect((await send({}, [])).status).toBe(400);
    const heavy = await send({}, [{ name: 'a.bin', data: mega(13) }, { name: 'b.bin', data: mega(12.5) }]);
    expect(heavy.status).toBe(413); expect((await sentOut()).length).toBe(before);
    expect((await send({}, Array.from({ length: 21 }, (_, i) => ({ name: `${i}.txt`, data: 'x' })))).status).toBe(400);
    expect((await send({}, [{ name: 'nota.txt', type: 'text/plain', data: 'hola' }])).status).toBe(200);
    // Lo que pasa de 5 MB entra por la puerta de subidas de Gmail, completo.
    expect((await send({ body: 'Va el plano.' }, [{ name: 'plano.dwg', data: mega(6) }])).status).toBe(200);
    expect((await sentOut()).at(-1)).toMatchObject({ big: true, files: [{ name: 'plano.dwg', size: 6 * 1024 * 1024 }] });
  });
  it('responder a menos gente, con copia oculta y un archivo', async () => {
    const t = (await call('/mail/threads/google/th-solo', { token: leo.token })).json, recipients = [...t.reply.to, ...t.reply.cc].map((p: any) => p.email);
    expect(recipients).toEqual(['ana@sur.example']);
    const r = await sendForm('/mail/threads/google/th-solo/reply', leo.token, { body: 'Dale.', recipients, to: ['ana@sur.example'], cc: ['eva@norte.example'], bcc: ['jefe@norte.example'] }, [{ name: 'menu.pdf', type: 'application/pdf', data: 'pdf' }]);
    expect(r.status).toBe(200);
    expect((await sentOut()).at(-1)).toMatchObject({ threadId: 'th-solo', to: 'Ana Torres <ana@sur.example>', cc: 'Eva Paz <eva@norte.example>', bcc: 'jefe@norte.example', files: [{ name: 'menu.pdf' }] });
    expect((await call('/mail/threads/google/th-solo', { token: leo.token })).json.items.at(-1)).toMatchObject({ mine: true, text: 'Dale.', bcc: [{ email: 'jefe@norte.example' }], files: [{ name: 'menu.pdf', n: 0 }] });
  });
  it('Outlook con archivos: el liviano va en la petición, el pesado se sube por partes, y si falla no queda un borrador', async () => {
    const send = (files: any[], mail: object = {}) => sendForm('/mail/send', eva.token, { provider: 'microsoft', to: ['ana@sur.example'], bcc: ['jefe@norte.example'], subject: 'Planos', body: 'Van.', ...mail }, files);
    expect((await send([{ name: 'a.txt', type: 'text/plain', data: 'hola' }])).status).toBe(200);
    expect((await sentOut()).at(-1)).toMatchObject({ provider: 'microsoft', new: true, bcc: 'jefe@norte.example', files: [{ name: 'a.txt', type: 'text/plain', size: 4 }] });
    const big = await send([{ name: 'plano.dwg', data: mega(7.5) }, { name: 'b.txt', type: 'text/plain', data: 'b' }]);
    expect(big.status).toBe(200); expect((await sentOut()).at(-1).files.map((f: any) => [f.name, f.size]).sort()).toEqual([['b.txt', 1], ['plano.dwg', 7.5 * 1024 * 1024]]);
    expect((await call(`/mail/threads/microsoft/${big.json.threadId}`, { token: eva.token })).json.items[0]).toMatchObject({ text: 'Van.', bcc: [{ email: 'jefe@norte.example' }] });
    const all = (await call('/mail/threads/microsoft/th-solo', { token: eva.token })).json.reply, recipients = [...all.to, ...all.cc].map((p: any) => p.email);
    const reply = (files: any[]) => sendForm('/mail/threads/microsoft/th-solo/reply', eva.token, { body: 'Va <esto>.', recipients, bcc: ['jefe@norte.example'] }, files);
    expect((await reply([{ name: 'plano.dwg', data: mega(3.5) }])).status).toBe(200);
    expect((await sentOut()).at(-1)).toMatchObject({ provider: 'microsoft', comment: 'Va &lt;esto&gt;.', bcc: 'jefe@norte.example', files: [{ name: 'plano.dwg' }] });
    const before = (await sentOut()).length;
    await fake('/__fail', { status: 413, at: 'attach' });
    const no = await send([{ name: 'plano.dwg', data: mega(3.5) }]);
    expect(no.status).toBe(413); expect((await sentOut()).length).toBe(before); expect((await (await fetch(`${FAKE}/drafts`)).json())).toEqual([]);
    await fake('/__fail', { status: 400, at: 'send' });
    expect((await send([])).json.error?.code ?? '').toBe('mail_rejected'); expect((await (await fetch(`${FAKE}/drafts`)).json())).toEqual([]);
  });
  it('los logos de una firma no son adjuntos; una captura pegada sí', async () => {
    const html = (more: string) => `<p>Mira la captura</p>${more}<img src="cid:logo1"><img src="cid:banner">`, logo = { id: 'logo1', name: 'image001.png', type: 'image/png', data: 'x'.repeat(4000), inline: true }, banner = { id: 'banner', name: 'banner.png', type: 'image/png', data: 'x'.repeat(90_000), inline: true };
    const put = (id: string, more: object) => fake('/__mail', { id, thread: 'th-firma', from: 'Ana Torres <ana@sur.example>', to: 'Leo Ruiz <leo@norte.example>', subject: 'Captura', box: 'leo@norte.example', ...more });
    await put('fi1', { html: html('<img src="cid:cap">'), files: [logo, { id: 'cap', name: 'captura.png', type: 'image/png', data: 'y'.repeat(60_000), inline: true }, banner, { id: 'doc', name: 'acta.pdf', type: 'application/pdf', data: 'pdf' }] });
    await put('fi2', { html: html(''), files: [logo, banner], at: Date.now() + 1000 });
    for (const [a, provider, pre] of [[leo, 'google', ''], [eva, 'microsoft', 'ms-']] as const) {
      const t = (await call(`/mail/threads/${provider}/th-firma?fresh=1`, { token: a.token })).json;
      expect(t.items.map((i: any) => i.files.map((f: any) => f.name))).toEqual([['captura.png', 'acta.pdf'], []]);
      const doc = t.items[0].files[1];
      expect((await call(`/mail/messages/${provider}/${pre}fi1/files/${doc.n}`, { token: a.token })).buf.toString()).toBe('pdf');
    }
  });
  it('al renovar el permiso se sigue en el mismo buzón', async () => {
    const { pool } = await import('../src/db.ts');
    await pool.query("UPDATE mail_connections SET expires_at = now() - interval '1 hour' WHERE user_id = ANY($1::uuid[])", [[leo.id, eva.id]]);
    expect((await call('/mail/threads/google/th-cobro?fresh=1', { token: leo.token })).status).toBe(200);
    expect((await call('/mail/threads/microsoft/th-cobro?fresh=1', { token: eva.token })).status).toBe(200);
  });
  it('cada quien va con el nombre que vi antes de enviar, y un nombre no puede meter otro destinatario', async () => {
    const names = { 'Ana@Sur.example': 'Ana T. Núñez', 'nueva@x.example': 'Nueva, "Persona"\r\nBcc: otro@x.example' }, bcc = ['nueva@x.example'], secret = '"Nueva, Persona Bcc: otro@x.example" <nueva@x.example>';
    const ok = await call('/mail/send', { token: leo.token, body: { provider: 'google', to: ['ana@sur.example'], bcc, names, subject: 'Con nombre', body: 'Hola' } });
    expect(ok.status).toBe(200); expect((await sentOut()).at(-1)).toMatchObject({ to: expect.stringMatching(/^=\?UTF-8\?B\?\S+\?= <ana@sur\.example>$/), bcc: secret });
    const re = await call(`/mail/threads/google/${ok.json.threadId}/reply`, { token: leo.token, body: { body: 'Y esto.', recipients: ['ana@sur.example'], bcc, names } });
    expect(re.status).toBe(200); expect((await sentOut()).at(-1)).toMatchObject({ bcc: secret });
    // Al leerlo, los nombres salen como se escribieron.
    const last = (await call(`/mail/threads/google/${ok.json.threadId}`, { token: leo.token })).json;
    expect(last.items.at(-1).bcc).toEqual([{ name: 'Nueva, Persona Bcc: otro@x.example', email: 'nueva@x.example' }]); expect(last.people).toContainEqual({ name: 'Ana T. Núñez', email: 'ana@sur.example' });
  });
});

describe('al eliminar la cuenta', () => {
  it('se van sus conexiones con las credenciales y lo que anotó; en la libreta de los demás queda como alguien de fuera', async () => {
    const { pool } = await import('../src/db.ts');
    const [eva, rita] = [await signup('Eva Elimina'), await signup('Rita Recuerda')], box = `eva.${run}@sur.example`, chat = randomUUID(), number = '573009876543';
    await pool.query("INSERT INTO conversations (id, kind, name, created_by) VALUES ($1,'multi','Cierre',$2)", [chat, eva.id]);
    for (const u of [eva, rita]) await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [chat, u.id]);
    await connect(eva, 'google', box);
    await pool.query("INSERT INTO meeting_connections (user_id, provider, refresh_token_enc) VALUES ($1,'microsoft','x')", [eva.id]);
    await pool.query("INSERT INTO teams_connections (user_id, ms_user_id, refresh_token_enc) VALUES ($1,'ms-eva','x')", [eva.id]);
    await pool.query("INSERT INTO teams_chat_links (user_id, conversation_id, chat_id, state) VALUES ($1,$2,'19:x','linked')", [eva.id, chat]);
    await pool.query("INSERT INTO mail_pins (user_id, provider, thread_key, message_id, subject) VALUES ($1,'google','h1','m1','Asunto privado')", [eva.id]);
    await pool.query("INSERT INTO owed_done (user_id, channel, ref, until) VALUES ($1,'mail','x|y',now())", [eva.id]);
    await pool.query("INSERT INTO people_left (user_id, key, state) VALUES ($1,$2,'gone'), ($3,$4,'gone')", [eva.id, `p:${rita.id}`, rita.id, `p:${eva.id}`]);
    expect((await save(eva, rita.id, 'rita@sur.example')).status).toBe(201);
    // Rita tiene de Eva un correo, un número, su cuenta de Teams y un correo que dijo que no era suyo.
    expect((await save(rita, eva.id, box)).status).toBe(201);
    expect((await call('/mail/contacts', { token: rita.token, body: { personId: eva.id, channel: 'whatsapp', address: number } })).status).toBe(201);
    await pool.query("INSERT INTO contact_addresses (user_id, person_id, channel, address, rejected) VALUES ($1,$2,'teams','ms-eva',false), ($1,$2,'mail','otra@sur.example',true)", [rita.id, eva.id]);

    const email = `eva.elimina.th.${run}@example.com`;
    expect((await call('/account', { method: 'DELETE', token: eva.token, body: { confirmEmail: email, password: 'clave-segura-123' } })).status).toBe(200);
    // Toda tabla que guarde credenciales de una persona, también las que se agreguen después.
    const secret = (await pool.query("SELECT DISTINCT a.table_name AS t FROM information_schema.columns a JOIN information_schema.columns b USING (table_schema, table_name) WHERE table_schema = current_schema() AND a.column_name LIKE '%\\_enc' AND b.column_name = 'user_id'")).rows.map((r) => r.t);
    expect(secret).toEqual(expect.arrayContaining(['mail_connections', 'meeting_connections', 'teams_connections']));
    for (const table of [...secret, 'contact_addresses', 'people_left', 'owed_done', 'mail_pins', 'mail_thread_links', 'teams_chat_links', 'wa_chat_links', 'wa_org_marks'])
      expect([table, (await pool.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, [eva.id])).rowCount]).toEqual([table, 0]);
    expect(await (await fetch(`${FAKE}/__revoked`)).json()).toContain(box);

    const book = async () => (await pool.query('SELECT person_id, outside, channel, address FROM contact_addresses WHERE user_id = $1 ORDER BY channel', [rita.id])).rows;
    expect(await book()).toEqual([{ person_id: null, outside: `m:${box}`, channel: 'mail', address: box }, { person_id: null, outside: `m:${box}`, channel: 'whatsapp', address: number }]);
    expect((await pool.query('SELECT 1 FROM people_left WHERE key = $1', [`p:${eva.id}`])).rowCount).toBe(0);
    // Vuelve con otra cuenta: guardar uno de sus datos le devuelve los dos.
    const back = await signup('Eva Regresa');
    await pool.query('INSERT INTO conversation_memberships (conversation_id, user_id) VALUES ($1,$2)', [chat, back.id]);
    expect((await save(rita, back.id, box)).status).toBe(201);
    expect(await book()).toEqual([{ person_id: back.id, outside: null, channel: 'mail', address: box }, { person_id: back.id, outside: null, channel: 'whatsapp', address: number }]);
  });
});
