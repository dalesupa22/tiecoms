/**
 * CH125 Rol de cada persona en el grupo y globo del ícono contado por chats. Necesita el API (API_URL).
 * Con DATABASE_URL en una base local, además compara el globo que manda el servidor con lo que cuenta la web.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BootstrapDTO, ConversationDTO, MessageDTO } from '@tiecoms/contracts';
import { buildRows, countUnread } from '../../web/src/inbox.ts';

const API = process.env.API_URL ?? 'http://localhost:3020';
const run = randomUUID().slice(0, 8);
const localDb = !!process.env.DATABASE_URL && ['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname);

// Cada alta desde una IP distinta para no chocar con el límite por minuto.
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function call(path: string, opts: { method?: string; token?: string; body?: unknown; ip?: string } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}), ...(opts.ip ? { 'x-forwarded-for': opts.ip } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
const mail = (name: string) => `${name.toLowerCase()}.roles.${run}@example.com`;
interface Actor { token: string; id: string; orgId: string }
async function signup(name: string, orgInviteToken?: string): Promise<Actor> {
  const r = await call('/auth/signup', { ip: ip(), body: {
    name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), email: mail(name),
    password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' },
  } });
  expect(r.status).toBe(200);
  return { token: r.json.accessToken, id: r.json.user.id, orgId: r.json.user.primaryOrgId };
}
async function colleague(of: Actor, name: string): Promise<Actor> {
  const inv = await call(`/organizations/${of.orgId}/invitations`, { token: of.token, body: { email: mail(name), role: 'member' } });
  expect(inv.status).toBe(200);
  return signup(name, inv.json.token);
}
const boot = async (a: Actor) => (await call('/bootstrap', { token: a.token })).json as BootstrapDTO;
const chat = async (a: Actor, id: string) => (await boot(a)).conversations.find((c) => c.id === id)!;
const setTag = (by: Actor, conv: string, who: Actor, tag: unknown) => call(`/conversations/${conv}/members/${who.id}/tag`, { method: 'PUT', token: by.token, body: { tag } });
const send = async (a: Actor, conv: string, body: string, extra: object = {}) => {
  const r = await call(`/conversations/${conv}/messages`, { token: a.token, body: { clientMessageId: randomUUID(), body, ...extra } });
  expect(r.status).toBe(201);
  return r.json.message as MessageDTO;
};
const group = async (a: Actor, name: string, members: Actor[]) => {
  const r = await call('/groups', { token: a.token, body: { name, target: { kind: 'org' }, memberIds: members.map((m) => m.id) } });
  expect(r.status).toBe(200);
  return r.json.conversationId as string ?? r.json.id as string;
};

let ana: Actor, beto: Actor, caro: Actor, otto: Actor, obra: string;
beforeAll(async () => {
  ana = await signup('Ana');
  beto = await colleague(ana, 'Beto');
  caro = await colleague(ana, 'Caro');
  otto = await signup('Otto');
  obra = await group(ana, 'Obra', [beto, caro]);
});

describe('rol en el grupo', () => {
  it('cada quien pone el suyo y lo ven todos los del grupo', async () => {
    expect((await chat(beto, obra)).memberTags).toEqual({});
    const r = await setTag(beto, obra, beto, '  Cuentas   por\n pagar ');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ memberTags: { [beto.id]: 'Cuentas por pagar' } });
    for (const who of [ana, beto, caro]) expect((await chat(who, obra)).memberTags).toEqual({ [beto.id]: 'Cuentas por pagar' });
  });

  it('el de los demás solo lo cambia quien administra; nadie de fuera', async () => {
    expect((await setTag(caro, obra, beto, 'Otra cosa')).status).toBe(403);
    expect((await setTag(otto, obra, otto, 'Colado')).status).toBe(404);
    expect((await setTag(ana, obra, otto, 'No está')).status).toBe(404);
    expect((await setTag(ana, obra, caro, 'Líder de proyecto')).status).toBe(200);
    expect((await chat(caro, obra)).memberTags).toEqual({ [beto.id]: 'Cuentas por pagar', [caro.id]: 'Líder de proyecto' });
    // El rol no da permisos.
    expect((await chat(caro, obra)).canManage).toBe(false);
  });

  it('se recorta a 40 letras, sin marcas invisibles; vacío lo quita', async () => {
    expect((await setTag(caro, obra, caro, `a\u202Eb\u200B${'x'.repeat(90)}`)).json.memberTags[caro.id]).toBe(`ab${'x'.repeat(38)}`);
    expect((await setTag(caro, obra, caro, '😀'.repeat(60))).json.memberTags[caro.id]).toBe('😀'.repeat(40));
    expect((await setTag(caro, obra, caro, '   ')).json.memberTags).toEqual({ [beto.id]: 'Cuentas por pagar' });
    for (const bad of [undefined, 7, 'x'.repeat(401)]) expect((await setTag(caro, obra, caro, bad)).status).toBe(400);
  });

  it('en un hilo del grupo cada quien conserva su rol, y ahí puede poner otro; en una consulta aparte no se trae', async () => {
    const plan = await group(ana, 'Plan', [beto, caro]), m = await send(ana, plan, '¿Quién lleva esto?');
    await setTag(ana, plan, beto, 'Finanzas'); await setTag(ana, plan, caro, 'Compras');
    const hilo = (await call(`/conversations/${plan}/derive`, { token: ana.token, body: { messageId: m.id, kind: 'same', name: 'Quién lleva' } })).json.id as string;
    for (const who of [ana, beto]) expect((await chat(who, hilo)).memberTags).toEqual({ [beto.id]: 'Finanzas', [caro.id]: 'Compras' });
    expect((await setTag(beto, hilo, beto, 'Responsable')).json.memberTags).toEqual({ [beto.id]: 'Responsable', [caro.id]: 'Compras' });
    expect((await chat(ana, plan)).memberTags![beto.id]).toBe('Finanzas');
    expect((await setTag(beto, hilo, beto, '')).json.memberTags[beto.id]).toBe('Finanzas');
    // Quien ya no está en el grupo no deja su rol en el hilo.
    await call(`/conversations/${plan}/members/${caro.id}`, { method: 'DELETE', token: ana.token });
    expect((await chat(ana, plan)).memberTags).toEqual({ [beto.id]: 'Finanzas' });
    const aparte = await call(`/conversations/${plan}/side`, { token: ana.token, body: { messageId: m.id, userIds: [beto.id] } });
    expect(aparte.status).toBe(200);
    expect((await chat(ana, aparte.json.id)).memberTags).toEqual({});
  });

  it('a los demás les llega en vivo con el evento de miembros, y no deja aviso en el chat', async () => {
    const before = await chat(ana, obra);
    await setTag(ana, obra, ana, 'Dirección');
    const page = (await call(`/conversations/${obra}/events?after=${before.lastEventSeq}`, { token: beto.token })).json;
    expect(page.events.at(-1)).toMatchObject({ type: 'members.changed', conversationId: obra, memberTags: { [ana.id]: 'Dirección', [beto.id]: 'Cuentas por pagar' } });
    expect((await chat(ana, obra)).lastMessageSeq).toBe(before.lastMessageSeq);
    // Repetir el mismo rol no manda otro evento.
    const again = (await chat(ana, obra)).lastEventSeq;
    await setTag(ana, obra, ana, 'Dirección');
    expect((await chat(ana, obra)).lastEventSeq).toBe(again);
  });

  it('en un directo no hay roles', async () => {
    const dm = (await call('/chats', { token: ana.token, body: { userIds: [beto.id] } })).json.id as string;
    expect((await setTag(ana, dm, ana, 'Jefa')).status).toBe(400);
    expect((await chat(ana, dm)).memberTags).toBeUndefined();
  });

  it('al salir del grupo se borra: si vuelve, entra sin rol', async () => {
    expect((await call(`/conversations/${obra}/members/${beto.id}`, { method: 'DELETE', token: ana.token })).status).toBe(200);
    expect((await chat(ana, obra)).memberTags).toEqual({ [ana.id]: 'Dirección' });
    expect((await call(`/conversations/${obra}/members`, { token: ana.token, body: { userIds: [beto.id], history: 'now' } })).status).toBe(200);
    expect((await chat(beto, obra)).memberTags).toEqual({ [ana.id]: 'Dirección' });
  });
});

describe.skipIf(!localDb)('el globo del ícono dice lo mismo que la app', () => {
  let db: import('pg').Pool, badges: typeof import('../src/modules/push.ts').badges, end: () => Promise<void>;
  let dina: Actor;
  /** Lo que cuenta la web con lo que recibe esa persona al abrir. */
  const web = async (a: Actor) => {
    const d = await boot(a);
    return countUnread(buildRows(d.conversations, d.waInbox, (id) => !!d.conversations.find((c) => c.id === id)?.archived)).all;
  };
  const messages = (d: BootstrapDTO) => d.conversations.reduce((n: number, c: ConversationDTO) => n + (c.mutedUntil ? 0 : c.unread), 0);
  const check = async (chats: number) => {
    const [mine, d] = [(await badges([dina.id, ana.id])).get(dina.id)!, await boot(dina)];
    expect(mine).toEqual({ messages: messages(d), chats });
    expect(await web(dina)).toBe(chats);
  };
  const mute = async (conv: string) => {
    const r = await call(`/conversations/${conv}/prefs`, { method: 'PUT', token: dina.token, body: { mutedUntil: new Date(Date.now() + 3600_000).toISOString() } });
    expect(r.status).toBe(200);
  };
  const archive = async (ids: string[]) => {
    const r = await call('/me/personal-preferences', { method: 'PUT', token: dina.token, body: { sections: [], conversations: Object.fromEntries(ids.map((id) => [id, { archived: true }])) } });
    expect(r.status).toBe(200);
  };

  beforeAll(async () => {
    const pg = await import('pg');
    db = new pg.default.Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    ({ badges } = await import('../src/modules/push.ts'));
    const own = await import('../src/db.ts');
    end = () => own.pool.end();
    dina = await colleague(ana, 'Dina');
  });
  afterAll(async () => { await db?.end(); await end?.(); });

  it('cuenta chats, no mensajes; un hilo cuenta por su grupo', async () => {
    const start = (await badges([dina.id])).get(dina.id)!;
    expect(start).toEqual({ messages: messages(await boot(dina)), chats: await web(dina) });
    for (const c of (await boot(dina)).conversations) if (c.unread) await call(`/conversations/${c.id}/read`, { token: dina.token, body: { seq: c.lastMessageSeq } });
    await check(0);

    const ventas = await group(ana, 'Ventas', [dina]);
    const first = await send(ana, ventas, 'uno'); await send(ana, ventas, 'dos'); await send(ana, ventas, 'tres');
    await check(1);
    const hilo = (await call(`/conversations/${ventas}/derive`, { token: ana.token, body: { messageId: first.id, kind: 'same', name: 'Hilo de precios' } })).json.id as string;
    await send(ana, hilo, 'en el hilo');
    await check(1);
    // Leo el grupo: lo del hilo sigue por leer y sigue siendo un chat.
    await call(`/conversations/${ventas}/read`, { token: dina.token, body: { seq: (await chat(dina, ventas)).lastMessageSeq } });
    await check(1);

    const dm = (await call('/chats', { token: ana.token, body: { userIds: [dina.id] } })).json.id as string;
    await send(ana, dm, 'hola'); await send(ana, dm, '¿estás?');
    await check(2);

    // Un sidechat es una fila aparte.
    const side = (await call(`/conversations/${ventas}/side`, { token: ana.token, body: { messageId: first.id, userIds: [dina.id], body: '¿Qué opinas?' } })).json.id as string;
    expect(side).toBeTruthy();
    await check(3);

    // Silenciado no cuenta; si me mencionan, sí.
    const ruido = await group(ana, 'Ruido', [dina]);
    await send(ana, ruido, 'bla');
    await check(4);
    await mute(ruido);
    await check(3);
    await send(ana, ruido, '@Dina mira', { mentions: [{ userId: dina.id, start: 0, length: 5 }] });
    await check(4);

    // Archivado no cuenta. Si archivo el grupo y no su hilo, el hilo queda como fila propia.
    await archive([dm]);
    await check(3);
    expect((await chat(dina, dm)).archived).toBe(true);
    await send(ana, ventas, 'otra vez');
    await check(3);
    await archive([dm, ventas]);
    await check(3);
    await archive([dm, ventas, hilo]);
    await check(2);
  });

  it('suma los chats de WhatsApp de la bandeja, no los ocultos ni los que dejó fuera', async () => {
    const before = (await badges([dina.id])).get(dina.id)!.chats;
    const acc = (await db.query("INSERT INTO wa_accounts (user_id, label, kind, status) VALUES ($1, 'Personal', 'personal', 'connected') RETURNING id", [dina.id])).rows[0].id as string;
    const add = (jid: string, unread: number, place: string | null, hidden = false) =>
      db.query('INSERT INTO wa_chats (account_id, jid, name, unread, inbox_place, hidden, last_message_at) VALUES ($1,$2,$2,$3,$4,$5,now())', [acc, jid, unread, place, hidden]);
    await add('573001111111@s.whatsapp.net', 4, 'dms');
    await add('573002222222@s.whatsapp.net', 2, 'groups');
    await add('573003333333@s.whatsapp.net', 9, null);
    await add('573004444444@s.whatsapp.net', 5, 'dms', true);
    await add('573005555555@s.whatsapp.net', 0, 'dms');
    const n = (await badges([dina.id])).get(dina.id)!.chats;
    expect(await web(dina)).toBe(n);
    expect(n - before).toBe((await boot(dina)).waInbox!.filter((w) => w.unread > 0).length);
  });

  it('cada teléfono recibe la cuenta que entiende su versión', async () => {
    const reg = (body: object) => call('/push/token', { method: 'PUT', token: dina.token, body: { provider: 'apns', token: `apns-${run}`, ...body } });
    const flag = async () => (await db.query('SELECT badge_chats FROM push_subscriptions WHERE token = $1', [`apns-${run}`])).rows[0].badge_chats;
    expect((await reg({})).status).toBe(200);
    expect(await flag()).toBe(false);
    expect((await reg({ badge: 'chats' })).status).toBe(200);
    expect(await flag()).toBe(true);
    // Si vuelve a una versión anterior, vuelve a recibir mensajes.
    await reg({});
    expect(await flag()).toBe(false);
    expect((await reg({ badge: 'otra' })).status).toBe(400);
  });
});
