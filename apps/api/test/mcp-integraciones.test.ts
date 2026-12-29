/**
 * MCP para integraciones (docs/MCP.md): permisos por token, doble llave de WhatsApp (número y chat), lectura
 * incremental, teléfono, grupos, búsqueda, envío idempotente a número nuevo, borradores, avisos y bitácora.
 * Necesita el API (API_URL) con INTEGRATIONS_ALLOW_LOCAL=true y la misma base (DATABASE_URL).
 */
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import { storeAliases, storeGroupMembers, storeMessages, upsertChats, type MsgRow, type Session } from '../src/modules/wa-sync.ts';
import { queueWaWebhooks } from '../src/modules/mcp-wa.ts';

const API = process.env.API_URL ?? 'http://localhost:3020';
const run = randomUUID().slice(0, 8);

async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const mail = (n: string) => `${n.toLowerCase()}.int.${run}@example.com`;
async function signup(name: string) {
  const r = await call('/api/v1/auth/signup', { body: { name, orgName: `${name} SAS ${run}`, email: mail(name), password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } } });
  expect(r.status).toBe(200);
  return { token: r.json.accessToken as string, id: r.json.user.id as string };
}
let rpcId = 0;
const rpc = (token: string, method: string, params?: unknown) => call('/api/mcp', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } });
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args });
  expect(r.status).toBe(200);
  return r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] };
};
const mkToken = async (user: { token: string }, body: object) => (await call('/api/v1/me/mcp-tokens', { token: user.token, body })).json.token as string;

async function waAccount(user: { token: string; id: string }, label: string, kind: 'personal' | 'business') {
  const acc = (await call('/api/v1/whatsapp/accounts', { token: user.token, body: { label, kind } })).json.id as string;
  await pool.query(`UPDATE wa_accounts SET status='connected', send_enabled=true, privacy_synced_at=now(), lease_owner='fixture', lease_until=now()+interval '1 hour' WHERE id=$1`, [acc]);
  const s: Session = { id: acc, userId: user.id, kind, pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, me: null, notifyTimer: null };
  return { id: acc, s };
}
const msg = (chat: string, body: string, opts: Partial<MsgRow> = {}): MsgRow => ({
  chat, id: `m-${randomUUID().slice(0, 12)}`, fromMe: false, authorJid: chat.endsWith('@g.us') ? '573150000001@s.whatsapp.net' : chat, authorName: 'Cliente', kind: 'text', body, sentAt: new Date(), ...opts,
});

const BIZ_CLIENT = '573001110001@s.whatsapp.net';
const LID_CLIENT = '99887766554433@lid';
const LID_PHONE = '573234418536';
const GROUP = '120363000000000001@g.us';
const MOM = '573009990000@s.whatsapp.net';

let danny: Awaited<ReturnType<typeof signup>>, eva: typeof danny;
let biz: Awaited<ReturnType<typeof waAccount>>, personal: typeof biz, evaBiz: typeof biz;

beforeAll(async () => {
  danny = await signup('Dan');
  eva = await signup('Eva');
  biz = await waAccount(danny, 'Xertify', 'business');
  personal = await waAccount(danny, 'Personal', 'personal');
  evaBiz = await waAccount(eva, 'Eva biz', 'business');
  await upsertChats(biz.s, [{ jid: BIZ_CLIENT, name: 'Coopcentral', isGroup: false }, { jid: LID_CLIENT, name: null, isGroup: false }, { jid: GROUP, name: 'Sember Xertify', isGroup: true, participants: 3 }]);
  // Como en el puente: al llegar el número, el chat que existía por LID se une al del número (103_wa_lid_merge.sql).
  await storeAliases(biz.s, [{ lid: LID_CLIENT, pn: `${LID_PHONE}@s.whatsapp.net` }]);
  await pool.query('INSERT INTO wa_contacts (account_id, jid, push_name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [biz.id, `${LID_PHONE}@s.whatsapp.net`, 'César Lead']);
  await storeMessages(biz.s, [
    msg(BIZ_CLIENT, 'Hola, sobre el convenio secretaría del trabajo', { sentAt: new Date(Date.now() - 3600_000) }),
    msg(BIZ_CLIENT, 'Le confirmo mañana', { fromMe: true, authorJid: null, authorName: null, sentAt: new Date(Date.now() - 1800_000) }),
    msg(BIZ_CLIENT, '🎤 Nota de voz', { kind: 'audio', id: `voz-${run}`, sentAt: new Date(Date.now() - 600_000) }),
    msg(LID_CLIENT, 'Buenas, me interesa', { sentAt: new Date(Date.now() - 500_000) }),
    msg(GROUP, 'Reunión el lunes', { sentAt: new Date(Date.now() - 400_000) }),
  ], true);
  await pool.query(`UPDATE wa_messages SET transcript = '{"status":"done","text":"necesito la propuesta del diplomado en IA"}' WHERE account_id = $1 AND id = $2`, [biz.id, `voz-${run}`]);
  await storeGroupMembers(biz.s, [{ id: GROUP, subject: 'Sember Xertify', participants: [
    { id: '573150000001@s.whatsapp.net', admin: 'admin' }, { id: '11122233344455@lid', phoneNumber: '573150000002@s.whatsapp.net' }, { id: '573150000003@s.whatsapp.net' },
  ] } as any]);
  await upsertChats(personal.s, [{ jid: MOM, name: 'Mamá', isGroup: false }]);
  await storeMessages(personal.s, [msg(MOM, 'Mijo, ¿vienes a almorzar?')], true);
  await upsertChats(evaBiz.s, [{ jid: '573005550000@s.whatsapp.net', name: 'Cliente de Eva', isGroup: false }]);
  await storeMessages(evaBiz.s, [msg('573005550000@s.whatsapp.net', `secreto de Eva ${run}`)], true);
});
afterAll(async () => { await pool.end(); });

describe('permisos por token', () => {
  it('solo whatsapp:read: no ve tareas en tools/list y enviar da forbidden_scope', async () => {
    const t = await mkToken(danny, { name: 'Semillero', scopes: ['whatsapp:read'] });
    const names = (await rpc(t, 'tools/list')).json.result.tools.map((x: any) => x.name);
    expect(names).toContain('read_whatsapp');
    expect(names).not.toContain('create_task');
    expect(names).not.toContain('send_whatsapp');
    const r = await tool(t, 'send_whatsapp', { chat: 'Coopcentral', text: 'hola' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.code).toBe('forbidden_scope');
    expect((await tool(t, 'list_whatsapp_numbers')).structuredContent.numbers).toEqual([
      expect.objectContaining({ account: biz.id, connected: true, privacyReady: true, canSend: false }),
    ]);
  });

  it('un token vencido da 401', async () => {
    const t = await mkToken(danny, { name: 'Viejo', expiresAt: new Date(Date.now() - 60_000).toISOString() });
    expect((await rpc(t, 'ping')).status).toBe(401);
  });
});

describe('doble llave de WhatsApp', () => {
  it('por defecto: el número de empresa sí, el personal no, y nunca los de otra persona', async () => {
    const t = await mkToken(danny, { name: 'Claude' });
    const list = (await tool(t, 'list_whatsapp_chats')).structuredContent;
    const names = list.chats.map((c: any) => c.name);
    expect(names).toEqual(expect.arrayContaining(['Coopcentral', 'Sember Xertify']));
    expect(names).not.toContain('Mamá');
    expect(names).not.toContain('Cliente de Eva');
    // 3. Sin vista previa salvo que se pida.
    expect(list.chats[0].preview).toBeUndefined();
    expect((await tool(t, 'list_whatsapp_chats', { include_preview: true })).structuredContent.chats[0].preview).toBeTruthy();
    expect((await tool(t, 'read_whatsapp', { chat: `${personal.id}|${MOM}` })).structuredContent.error.code).toBe('not_found');
    expect(JSON.stringify(await tool(t, 'search_whatsapp', { query: 'secreto de Eva' }))).not.toContain(run);
    expect(JSON.stringify(await tool(t, 'search_whatsapp', { query: 'almorzar' }))).not.toContain('Mamá');
  });

  it('compartir un chat suelto del personal lo hace visible; apagarlo lo oculta otra vez', async () => {
    const t = await mkToken(danny, { name: 'Claude 2' });
    const share = (on: boolean) => call(`/api/v1/whatsapp/chats/${personal.id}/${encodeURIComponent(MOM)}`, { method: 'PATCH', token: danny.token, body: { integrationsShared: on } });
    expect((await share(true)).status).toBe(200);
    expect((await tool(t, 'read_whatsapp', { chat: 'Mamá' })).structuredContent.messages[0].text).toContain('almorzar');
    await share(false);
    expect((await tool(t, 'read_whatsapp', { chat: 'Mamá' })).isError).toBe(true);
  });

  it('un token con números elegidos ve exactamente esos (el personal para encargos personales)', async () => {
    const t = await mkToken(danny, { name: 'ChatGPT', waAccountIds: [personal.id] });
    const names = (await tool(t, 'list_whatsapp_chats')).structuredContent.chats.map((c: any) => c.name);
    expect(names).toEqual(['Mamá']);
    // No puede elegir números de otra persona.
    const t2 = await mkToken(danny, { name: 'Trampa', waAccountIds: [evaBiz.id] });
    expect((await tool(t2, 'list_whatsapp_chats')).structuredContent.chats).toHaveLength(0);
  });

  it('apagar «Compartir con integraciones» en el número de empresa lo oculta', async () => {
    const t = await mkToken(danny, { name: 'Claude 3' });
    await call(`/api/v1/whatsapp/accounts/${biz.id}`, { method: 'PATCH', token: danny.token, body: { integrationsEnabled: false } });
    expect((await tool(t, 'list_whatsapp_chats')).structuredContent.chats).toHaveLength(0);
    const accounts = (await call('/api/v1/whatsapp/accounts', { token: danny.token })).json;
    expect((Array.isArray(accounts) ? accounts : accounts.accounts).find((a: any) => a.id === biz.id).integrationsEnabled).toBe(false);
    await call(`/api/v1/whatsapp/accounts/${biz.id}`, { method: 'PATCH', token: danny.token, body: { integrationsEnabled: true } });
  });
});

describe('datos completos', () => {
  let t: string;
  beforeAll(async () => { t = await mkToken(danny, { name: 'CRM' }); });

  it('read_whatsapp trae fromMe, kind, teléfono y transcripción; since devuelve solo lo nuevo', async () => {
    const r = (await tool(t, 'read_whatsapp', { chat: 'Coopcentral' })).structuredContent;
    expect(r.messages.map((m: any) => m.fromMe)).toEqual([false, true, false]);
    expect(r.messages[2].kind).toBe('audio');
    expect(r.messages[2].transcript).toContain('diplomado');
    expect(r.messages[2].text).toMatch(/^🎤 \(transcrito\)/);
    expect(r.messages[0].senderPhone).toBe('+573001110001');
    const since = (await tool(t, 'read_whatsapp', { chat: 'Coopcentral', since: new Date(Date.now() - 1000_000).toISOString() })).structuredContent;
    expect(since.messages).toHaveLength(1);
    expect(since.messages[0].kind).toBe('audio');
  });

  it('pagina por cursor y conserva fechas ISO para conectores con esquema anterior', async () => {
    const first = (await tool(t, 'read_whatsapp', { chat: 'Coopcentral', limit: 1 })).structuredContent;
    expect(first.nextBefore).toMatch(/^\d{4}-.*Z$/);
    expect(first.nextCursor).toMatch(/^wa1\./);
    const next = (await tool(t, 'read_whatsapp', { chat: 'Coopcentral', limit: 1, cursor: first.nextCursor })).structuredContent;
    const legacy = (await tool(t, 'read_whatsapp', { chat: 'Coopcentral', limit: 1, before: first.nextBefore })).structuredContent;
    expect(next.messages).toHaveLength(1);
    expect(next.messages[0].id).not.toBe(first.messages[0].id);
    expect(legacy.messages[0].id).toBe(next.messages[0].id);
  });

  it('lista con teléfono del 1 a 1, quién habló de último y paginación', async () => {
    const p1 = (await tool(t, 'list_whatsapp_chats', { limit: 2 })).structuredContent;
    expect(p1.hasMore).toBe(true);
    const p2 = (await tool(t, 'list_whatsapp_chats', { limit: 2, cursor: p1.nextCursor })).structuredContent;
    const all = [...p1.chats, ...p2.chats];
    expect(new Set(all.map((c: any) => c.chat)).size).toBe(3);
    const coop = all.find((c: any) => c.name === 'Coopcentral');
    expect(coop.phone).toBe('+573001110001');
    expect(coop.lastMessageKind).toBe('audio');
    expect(coop.lastMessageFromMe).toBe(false);
    expect(all.find((c: any) => c.chat.endsWith(`${LID_PHONE}@s.whatsapp.net`)).phone).toBe(`+${LID_PHONE}`);
    expect(all.some((c: any) => c.chat.endsWith(LID_CLIENT))).toBe(false);
    // Una referencia vieja por LID (guardada por una integración) sigue leyendo el mismo chat.
    const old = (await tool(t, 'read_whatsapp', { chat: `${biz.id}|${LID_CLIENT}` })).structuredContent;
    expect(old.messages.map((m: any) => m.text)).toContain('Buenas, me interesa');
  });

  it('find_whatsapp_chat encuentra un @lid por su teléfono con el nombre con que se presenta', async () => {
    const r = (await tool(t, 'find_whatsapp_chat', { phone: '+57 323 4418536' })).structuredContent;
    expect(r.chats).toHaveLength(1);
    expect(r.chats[0].pushName).toBe('César Lead');
  });

  it('get_whatsapp_group trae participantes con teléfono y admin', async () => {
    const r = (await tool(t, 'get_whatsapp_group', { chat: 'Sember Xertify' })).structuredContent;
    expect(r.members).toHaveLength(3);
    expect(r.members.map((m: any) => m.phone)).toEqual(expect.arrayContaining(['+573150000001', '+573150000002']));
    expect(r.members.some((m: any) => m.admin)).toBe(true);
  });

  it('search_whatsapp busca en texto y transcripciones', async () => {
    expect((await tool(t, 'search_whatsapp', { query: 'convenio secretaria' })).structuredContent.results[0].name).toBe('Coopcentral');
    expect((await tool(t, 'search_whatsapp', { query: 'diplomado en IA' })).structuredContent.results[0].snippet).toContain('transcrito');
  });
});

describe('lectura directa de WhatsApp por teléfono', () => {
  const phone = '+57 300 111 0001';
  let t: string;
  beforeAll(async () => {
    t = await mkToken(danny, { name: 'Lectura directa', scopes: ['whatsapp:read'], waAccountIds: [biz.id] });
  });
  const read = (args: object) => tool(t, 'read_whatsapp', args);

  it('devuelve las mismas páginas por ID o etiqueta de cuenta y conserva los mensajes sin leer', async () => {
    const unread = async () => (await pool.query('SELECT unread FROM wa_chats WHERE account_id = $1 AND jid = $2', [biz.id, BIZ_CLIENT])).rows[0].unread;
    const setUnread = (n: number) => pool.query('UPDATE wa_chats SET unread = $3 WHERE account_id = $1 AND jid = $2', [biz.id, BIZ_CLIENT, n]);
    const previous = await unread();
    await setUnread(3);
    try {
      const chat = `${biz.id}|${BIZ_CLIENT}`;
      const byChat = (await read({ chat, limit: 1 })).structuredContent;
      const first = (await read({ phone, account: biz.id, limit: 1 })).structuredContent;
      expect(first).toEqual(byChat);
      expect(first.hasMore).toBe(true);
      const next = (await read({ phone, account: 'Xertify', limit: 1, cursor: first.nextCursor })).structuredContent;
      expect(next).toEqual((await read({ chat, limit: 1, cursor: byChat.nextCursor })).structuredContent);
      expect(next.messages[0].id).not.toBe(first.messages[0].id);
      expect(await unread()).toBe(3);
    } finally {
      await setUnread(previous);
    }
  });

  it('no revela cuentas ajenas o no autorizadas ni crea chats para números desconocidos', async () => {
    const chats = async () => (await pool.query(
      'SELECT account_id, jid FROM wa_chats WHERE account_id = ANY($1) ORDER BY account_id, jid',
      [[biz.id, personal.id, evaBiz.id]])).rows;
    const before = await chats();
    for (const args of [
      { account: evaBiz.id, phone: '573005550000' },
      { account: personal.id, phone: '573009990000' },
      { account: personal.id, phone },
      { account: biz.id, phone: '573100001236' },
    ]) {
      expect(await read(args)).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
    }
    expect(await chats()).toEqual(before);
  });

  it('distingue privacidad pendiente de un contacto inexistente', async () => {
    await pool.query('UPDATE wa_accounts SET privacy_synced_at = NULL WHERE id = $1', [biz.id]);
    try {
      expect(await read({ phone, account: biz.id })).toMatchObject({
        isError: true, structuredContent: { error: { code: 'privacy_syncing' } },
      });
    } finally {
      await pool.query('UPDATE wa_accounts SET privacy_synced_at = now() WHERE id = $1', [biz.id]);
    }
  });

  it('rechaza chat y phone juntos y pide cuenta si dos cuentas autorizadas tienen el mismo contacto', async () => {
    const both = await mkToken(danny, { name: 'Lectura en dos cuentas', scopes: ['whatsapp:read'], waAccountIds: [biz.id, personal.id] });
    const badRequest = { isError: true, structuredContent: { error: { code: 'bad_request' } } };
    expect(await read({ chat: 'Coopcentral', phone })).toMatchObject(badRequest);
    await pool.query('INSERT INTO wa_chats (account_id, jid, is_group) VALUES ($1, $2, false)', [personal.id, BIZ_CLIENT]);
    try {
      expect(await tool(both, 'read_whatsapp', { phone })).toMatchObject(badRequest);
      expect((await tool(both, 'read_whatsapp', { phone, account: personal.id })).structuredContent.messages).toEqual([]);
      // Para el token de una sola cuenta el contacto sigue siendo inequívoco.
      expect((await read({ phone })).structuredContent.chat.chat).toBe(`${biz.id}|${BIZ_CLIENT}`);
    } finally {
      await pool.query('DELETE FROM wa_chats WHERE account_id = $1 AND jid = $2', [personal.id, BIZ_CLIENT]);
    }
  });
});

describe('enviar mejor', () => {
  it('send_whatsapp a un número nuevo con idempotency_key envía una sola vez', async () => {
    const t = await mkToken(danny, { name: 'ChatGPT ferreterías', waAccountIds: [personal.id] });
    const args = { phone: '+57 310 000 1234', text: 'Hola, quisiera una cotización de 10 bultos de cemento', idempotency_key: `ferre-${run}` };
    const a = await tool(t, 'send_whatsapp', args);
    expect(a.isError).toBeFalsy();
    expect(a.structuredContent.chat).toBe(`${personal.id}|573100001234@s.whatsapp.net`);
    const b = await tool(t, 'send_whatsapp', args);
    expect(b.structuredContent.duplicate).toBe(true);
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM wa_outbox WHERE account_id = $1 AND jid = '573100001234@s.whatsapp.net'", [personal.id]);
    expect(rows[0].n).toBe(1);
    expect((await tool(t, 'send_whatsapp', { ...args, text: 'otro texto' })).structuredContent.error.code).toBe('idempotency_mismatch');
    expect((await tool(t, 'send_whatsapp', { phone: '123456', text: 'x' })).structuredContent.error.code).toBe('invalid_phone');
  }, 40_000);

  it('send_whatsapp devuelve outboxId y, cuando sale, el messageId de WhatsApp', async () => {
    const t = await mkToken(danny, { name: 'Semillero ids' });
    const pending = tool(t, 'send_whatsapp', { chat: 'Coopcentral', text: `seguimiento ${run}` });
    // Hace de puente: toma el envío de la cola y lo marca enviado con el id que daría WhatsApp.
    let outbox: string | undefined;
    for (let i = 0; i < 40 && !outbox; i++) {
      outbox = (await pool.query("SELECT id FROM wa_outbox WHERE account_id = $1 AND body = $2 AND status = 'queued'", [biz.id, `seguimiento ${run}`])).rows[0]?.id;
      if (!outbox) await new Promise((r) => setTimeout(r, 100));
    }
    await pool.query("UPDATE wa_outbox SET status = 'sent', sent_at = now(), body = '', wa_message_id = $2 WHERE id = $1", [outbox, `3EB0${run}`]);
    const r = (await pending).structuredContent;
    expect(r.status).toBe('sent');
    expect(r.outboxId).toBe(outbox);
    expect(r.messageId).toBe(`3EB0${run}`);
  });

  it('send_disabled con código cuando el número es de solo lectura', async () => {
    await pool.query('UPDATE wa_accounts SET send_enabled = false WHERE id = $1', [biz.id]);
    const t = await mkToken(danny, { name: 'X' });
    expect((await tool(t, 'send_whatsapp', { chat: 'Coopcentral', text: 'hola' })).structuredContent.error.code).toBe('send_disabled');
    await pool.query('UPDATE wa_accounts SET send_enabled = true WHERE id = $1', [biz.id]);
  });

  it('borradores: la integración los crea, la persona los ve y descarta; el aviso lleva external_ref', async () => {
    const t = await mkToken(danny, { name: 'Semillero', scopes: ['whatsapp:read', 'whatsapp:draft'] });
    const hook = await tool(t, 'set_whatsapp_webhook', { url: 'http://127.0.0.1:59999/hook', chats: ['Coopcentral'] });
    expect(hook.structuredContent.secret).toMatch(/^whsec_/);
    const d = await tool(t, 'create_whatsapp_draft', { chat: 'Coopcentral', text: 'Seguimiento de la propuesta', external_ref: `crm-${run}` });
    expect(d.structuredContent.status).toBe('pending');
    const pending = (await call('/api/v1/whatsapp/drafts', { token: danny.token })).json.drafts;
    expect(pending.find((x: any) => x.id === d.structuredContent.draft).source).toBe('Semillero');
    expect((await call(`/api/v1/whatsapp/drafts/${d.structuredContent.draft}`, { method: 'DELETE', token: danny.token })).status).toBe(200);
    expect((await tool(t, 'list_whatsapp_drafts', { status: 'discarded' })).structuredContent.drafts[0].externalRef).toBe(`crm-${run}`);
    const ev = await pool.query("SELECT payload FROM mcp_webhook_deliveries d JOIN mcp_webhooks h ON h.id = d.webhook_id WHERE h.user_id = $1 AND d.event_type = 'whatsapp.draft.discarded'", [danny.id]);
    expect(ev.rows[0].payload.data.externalRef).toBe(`crm-${run}`);
  });

  it('avisos al instante solo de los chats listados', async () => {
    const t = await mkToken(danny, { name: 'Webhooks' });
    await tool(t, 'set_whatsapp_webhook', { url: 'http://127.0.0.1:59999/hook2', chats: ['Coopcentral'], events: ['whatsapp.message.received'] });
    const inCoop = msg(BIZ_CLIENT, 'nuevo en coop');
    const inGroup = msg(GROUP, 'nuevo en grupo');
    await storeMessages(biz.s, [inCoop, inGroup], true);
    await queueWaWebhooks(biz.id, [inCoop, inGroup]);
    const { rows } = await pool.query(
      `SELECT d.payload FROM mcp_webhook_deliveries d JOIN mcp_webhooks h ON h.id = d.webhook_id JOIN mcp_tokens tk ON tk.id = h.token_id
        WHERE tk.name = 'Webhooks' AND h.user_id = $1`, [danny.id]);
    expect(rows.map((r) => r.payload.data.message.text)).toEqual(['nuevo en coop']);
    expect(rows[0].payload.scope).toBeTruthy();
  });

  it('la bitácora muestra qué hizo cada app, sin contenido', async () => {
    const act = (await call('/api/v1/me/mcp-activity', { token: danny.token })).json.activity;
    expect(act.some((a: any) => a.app === 'ChatGPT ferreterías' && a.tool === 'send_whatsapp' && a.ok)).toBe(true);
    expect(act.some((a: any) => a.app === 'Semillero' && a.error === 'forbidden_scope')).toBe(true);
    expect(JSON.stringify(act)).not.toContain('cemento');
    const list = (await call('/api/v1/me/mcp-tokens', { token: danny.token })).json.tokens;
    expect(list.find((x: any) => x.name === 'ChatGPT ferreterías').whatsapp).toEqual({ mode: 'chosen', numbers: ['Personal'] });
  });
});

describe('envío directo de WhatsApp', () => {
  let t: string;
  beforeAll(async () => {
    t = await mkToken(danny, { name: 'Envío directo', waAccountIds: [personal.id, biz.id], scopes: ['whatsapp:read', 'whatsapp:send'] });
  });

  const setReady = (ready: boolean) => pool.query(
    'UPDATE wa_accounts SET privacy_synced_at = CASE WHEN $2 THEN now() END WHERE id = $1', [personal.id, ready]);
  const effects = async (jid: string) => (await pool.query(
    `SELECT (SELECT count(*) FROM wa_chats WHERE account_id = ANY($1) AND jid = $2) AS chats,
            (SELECT count(*) FROM wa_outbox WHERE account_id = ANY($1) AND jid = $2) AS sends,
            (SELECT count(*) FROM wa_drafts WHERE account_id = ANY($1) AND jid = $2) AS drafts`,
    [[personal.id, biz.id], jid])).rows[0];

  it('distingue la conexión de la sincronización de privacidad en los dos números', async () => {
    await setReady(false);
    try {
      const { numbers } = (await tool(t, 'list_whatsapp_numbers')).structuredContent;
      expect(numbers).toEqual(expect.arrayContaining([
        expect.objectContaining({ account: personal.id, connected: true, privacyReady: false, canSend: false }),
        expect.objectContaining({ account: biz.id, connected: true, privacyReady: true, canSend: true }),
      ]));
    } finally {
      await setReady(true);
    }
  });

  it('espera la privacidad del número elegido, libera la llave al fallar y actualiza el recibo sin duplicar', async () => {
    const jid = '573100001235@s.whatsapp.net';
    const args = { phone: '+57 310 000 1235', account: personal.id, text: `cotización ${run}`, idempotency_key: `directo-${run}` };
    const send = () => tool(t, 'send_whatsapp', args);
    await setReady(false);
    try {
      const initial = Date.now();
      expect(await send()).toMatchObject({ isError: true, structuredContent: { error: { code: 'privacy_syncing' } } });
      expect(Date.now() - initial).toBeLessThan(8_000);
      expect(await effects(jid)).toEqual({ chats: 0, sends: 0, drafts: 0 });

      // El puente recupera la privacidad durante el reintento. Dos llamadas simultáneas comparten llave.
      const started = Date.now();
      const [a, b] = await Promise.all([send(), send(), delay(350).then(() => setReady(true))]);
      expect(Date.now() - started).toBeLessThan(5_000);
      const [first, second] = a.isError || a.structuredContent.duplicate ? [b, a] : [a, b];
      expect(first.structuredContent).toMatchObject({
        chat: `${personal.id}|${jid}`, account: 'Personal', status: 'queued', outboxId: expect.any(String),
      });
      expect(first.structuredContent.messageId).toBeUndefined();
      const { outboxId } = first.structuredContent;
      if (second.isError) expect(second.structuredContent.error.code).toBe('in_progress');
      else expect(second.structuredContent).toMatchObject({ outboxId, duplicate: true });
      expect(await effects(jid)).toEqual({ chats: 1, sends: 1, drafts: 0 });

      // Solo la cola local de la cuenta correcta recibe la confirmación del puente simulado.
      const messageId = `FAKE-${run}`;
      const sent = await pool.query(
        `UPDATE wa_outbox SET status = 'sent', sent_at = now(), body = '', wa_message_id = $2
         WHERE id = $1 AND account_id = $3 AND jid = $4 AND status = 'queued' AND body = $5`,
        [outboxId, messageId, personal.id, jid, args.text]);
      expect(sent.rowCount).toBe(1);
      expect((await send()).structuredContent).toMatchObject({ status: 'sent', outboxId, messageId, duplicate: true });
      await setReady(false);
      const hidden = await send();
      expect(hidden.structuredContent.error.code).toBe('receipt_unavailable');
      expect(JSON.stringify(hidden)).not.toContain(messageId);
      expect(await effects(jid)).toEqual({ chats: 1, sends: 1, drafts: 0 });
    } finally {
      await setReady(true);
    }
  }, 20_000);

  it('un chat bloqueado queda oculto aunque la cuenta esté lista y exista otro emisor', async () => {
    // El alias ya está resuelto, por lo que el bloqueo afecta solo a este chat.
    const jid = `${LID_PHONE}@s.whatsapp.net`;
    const lock = (on: boolean) => pool.query('UPDATE wa_chats SET wa_locked = $3 WHERE account_id = $1 AND jid = $2', [biz.id, jid, on]);
    const { rowCount } = await lock(true);
    try {
      expect(rowCount).toBe(1);
      expect((await tool(t, 'list_whatsapp_numbers')).structuredContent.numbers).toContainEqual(
        expect.objectContaining({ account: biz.id, privacyReady: true, canSend: true }));
      const r = await tool(t, 'send_whatsapp', { phone: LID_PHONE, account: biz.id, text: `bloqueado ${run}` });
      expect(r).toMatchObject({ isError: true, structuredContent: { error: { code: 'not_found' } } });
      expect(await effects(jid)).toEqual({ chats: 1, sends: 0, drafts: 0 });
    } finally {
      await lock(false);
    }
  });

  it('rechaza chat y phone juntos antes de elegir un destino', async () => {
    const r = await tool(t, 'send_whatsapp', { chat: `${biz.id}|${BIZ_CLIENT}`, phone: LID_PHONE, text: `ambiguo ${run}` });
    expect(r).toMatchObject({ isError: true, structuredContent: { error: { code: 'bad_request' } } });
    expect((await pool.query('SELECT id FROM wa_outbox WHERE user_id = $1 AND body = $2', [danny.id, `ambiguo ${run}`])).rowCount).toBe(0);
  });
});

describe('chats ocultos de WhatsApp en MCP', () => {
  let t: string;
  beforeAll(async () => {
    t = await mkToken(danny, { name: 'Visibilidad', waAccountIds: [biz.id], scopes: ['whatsapp:read', 'whatsapp:send', 'whatsapp:draft'] });
  });
  const state = async () => (await pool.query(
    `SELECT (SELECT count(*) FROM wa_outbox WHERE user_id = $1) AS sends,
            (SELECT count(*) FROM wa_drafts WHERE user_id = $1) AS drafts,
            (SELECT jsonb_agg(jsonb_build_array(jid,hidden) ORDER BY jid) FROM wa_chats WHERE account_id = $2) AS chats`,
    [danny.id, biz.id])).rows[0];

  async function expectHidden(phone: string, query: string, ...aliases: string[]) {
    const before = await state();
    const refs = [`${phone}@s.whatsapp.net`, ...aliases].map(jid => `${biz.id}|${jid}`);
    const list = (await tool(t, 'list_whatsapp_chats')).structuredContent.chats;
    expect(list).toContainEqual(expect.objectContaining({ chat: `${biz.id}|${GROUP}` }));
    const denied = { isError: true, structuredContent: { error: { code: 'not_found' } } };
    for (const chat of refs) {
      expect(list).not.toContainEqual(expect.objectContaining({ chat }));
      expect(await tool(t, 'read_whatsapp', { chat })).toMatchObject(denied);
    }
    expect((await tool(t, 'find_whatsapp_chat', { phone })).structuredContent.chats).toEqual([]);
    expect((await tool(t, 'search_whatsapp', { query })).structuredContent.results).toEqual([]);
    const target = { phone, account: biz.id };
    expect(await tool(t, 'read_whatsapp', target)).toMatchObject(denied);
    for (const name of ['create_whatsapp_draft', 'send_whatsapp']) {
      expect(await tool(t, name, { ...target, text: `no entregar ${run}` })).toMatchObject(denied);
    }
    expect(await state()).toEqual(before);
  }

  it('ocultar un chat lo excluye de consultas, borradores y envíos aunque la cuenta esté compartida', async () => {
    const hide = (hidden: boolean) => pool.query('UPDATE wa_chats SET hidden = $3 WHERE account_id = $1 AND jid = $2', [biz.id, BIZ_CLIENT, hidden]);
    await hide(true);
    try {
      await expectHidden('573001110001', 'convenio secretaria');
    } finally {
      await hide(false);
    }
  });

  it('un LID oculto excluye al contacto completo aunque el chat del número siga visible', async () => {
    // El fixture ya conoce la equivalencia. Recreamos la fila LID que coexistiría antes de la fusión.
    expect((await tool(t, 'read_whatsapp', { account: biz.id, phone: LID_PHONE })).structuredContent.messages).toHaveLength(1);
    await pool.query('INSERT INTO wa_chats (account_id, jid, is_group, hidden) VALUES ($1, $2, false, true)', [biz.id, LID_CLIENT]);
    try {
      await expectHidden(LID_PHONE, 'me interesa', LID_CLIENT);
    } finally {
      await pool.query('DELETE FROM wa_chats WHERE account_id = $1 AND jid = $2', [biz.id, LID_CLIENT]);
    }
  });
});
