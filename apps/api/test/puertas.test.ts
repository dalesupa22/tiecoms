/**
 * CH125 Las puertas que quedaban abiertas al sacar a alguien o suspenderlo. El número de cada prueba es el de docs/CH125-PUERTAS.md.
 * Necesita la base (DATABASE_URL) y el API (API_URL) con CALLS_PROVIDER=fake, su worker y fake-s3; lo de gg, fake-voice (FAKE_VOICE_URL); la transcripción,
 * CALLS_STT_PROVIDER=fake.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { PoolClient } from 'pg';
import { io } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BootstrapDTO, ConversationDTO, MessageDTO } from '@tiecoms/contracts';
import { workspaceAccess } from '../src/access.ts';
import { pool } from '../src/db.ts';
import { exitCalls } from '../src/modules/calls.ts';
import { resolveUser } from '../src/modules/sso.ts';

const API = process.env.API_URL ?? 'http://localhost:3020', FAKE_AI = process.env.FAKE_VOICE_URL, run = randomUUID().slice(0, 8);
const device = () => ({ deviceId: randomUUID(), name: 'vitest', platform: 'web' });
const sql = async (q: string, p: unknown[] = []) => (await pool.query(q, p)).rows;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
afterAll(async () => { await pool.end(); });

// Cada petición desde una IP distinta para no chocar con los límites por minuto.
const ip = () => `10.${[1, 1, 1].map(() => Math.floor(Math.random() * 250)).join('.')}`;
async function call(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(`${API}/api/v1${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'x-forwarded-for': ip(), ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
}
interface Actor { token: string; id: string; orgId: string; name: string }
const mail = (name: string, domain = 'example.com') => `${name.toLowerCase()}.puertas.${run}@${domain}`;
/** Registrarse con una invitación a la empresa. */
const join = (name: string, orgInviteToken?: string) => call('/auth/signup', { body: {
  name, ...(orgInviteToken ? { orgInviteToken } : { orgName: `${name} SAS ${run}` }), email: mail(name), password: 'clave-segura-123', device: device(),
} });
async function signup(name: string, orgInviteToken?: string): Promise<Actor> {
  const r = await join(name, orgInviteToken);
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return { token: r.json.accessToken, id: r.json.user.id, orgId: r.json.user.primaryOrgId, name };
}
/** Llama y exige que salga bien (o con el estado que se diga). */
async function ok<T = any>(a: Actor, path: string, body?: unknown, method?: string, status = 200): Promise<T> {
  const r = await call(path, { token: a.token, body, method });
  expect(r.status, `${method ?? (body ? 'POST' : 'GET')} ${path} → ${JSON.stringify(r.json).slice(0, 300)}`).toBe(status);
  return r.json as T;
}
const fails = (a: Actor, status: number, path: string, body?: unknown, method?: string) => ok<{ error: { code: string; message: string } }>(a, path, body, method, status);
const colleague = async (of: Actor, name: string) => signup(name, (await ok(of, `/organizations/${of.orgId}/invitations`, { email: mail(name), role: 'member' })).token);
const boot = (a: Actor) => ok<BootstrapDTO>(a, '/bootstrap');
const chat = async (a: Actor, id: string): Promise<ConversationDTO | undefined> => (await boot(a)).conversations.find((c) => c.id === id);
const send = async (a: Actor, conv: string, body: string, extra: object = {}): Promise<MessageDTO> =>
  (await ok(a, `/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body, ...extra }, 'POST', 201)).message;
const messages = async (a: Actor, conv: string): Promise<MessageDTO[]> => (await ok(a, `/conversations/${conv}/messages`)).messages;
const texts = async (a: Actor, conv: string) => (await messages(a, conv)).filter((m) => m.kind !== 'system').map((m) => m.body);
const people = async (a: Actor, conv: string) => [...(await chat(a, conv))!.memberIds].sort();
const ids = (who: Actor[]) => who.map((p) => p.id).sort();
const tail = (url: string) => url.split(/[/=]/).pop()!;

const group = async (a: Actor, name: string, members: Actor[]): Promise<string> => (await ok(a, '/groups', { name, target: { kind: 'org' }, memberIds: ids(members) })).conversationId;
/** Un grupo con un cliente, en su propio espacio, con enlace para varias personas. */
const client = async (a: Actor, name: string, members: Actor[] = []) => {
  const g = await ok(a, '/groups', { name, target: { kind: 'company', companyName: `Cliente ${name}` }, memberIds: ids(members), shareLink: true });
  return { ws: g.workspaceId as string, conv: g.conversationId as string, link: tail(g.inviteUrl) };
};
const inSpace = async (a: Actor, ws: string, name: string, members: Actor[]): Promise<string> => (await ok(a, '/groups', { name, target: { kind: 'workspace', workspaceId: ws }, memberIds: ids(members) })).conversationId;
/** Un enlace para varias personas: al espacio del grupo o a la empresa de quien lo hace. */
const spaceLink = async (a: Actor, ws: string, convs: string[], extra: object = {}): Promise<string> =>
  (await ok(a, `/workspaces/${ws}/invitations`, { role: 'member', conversationIds: convs, multiUse: true, history: 'all', ...extra })).token;
const orgLink = async (a: Actor, convs: string[], extra: object = {}): Promise<string> =>
  (await ok(a, `/organizations/${a.orgId}/invitations`, { role: 'member', conversationIds: convs, multiUse: true, history: 'all', ...extra })).token;
const enter = (a: Actor, token: string) => ok(a, `/invitations/${token}/accept`, {});
const dead = async (a: Actor, token: string) => expect((await fails(a, 409, `/invitations/${token}/accept`, {})).error.message).toBe('La invitación ya no es válida. Pide una nueva');
const valid = async (token: string) => (await call(`/invitations/${token}`)).json.valid;

const add = (a: Actor, conv: string, id: string, history = 'all') => ok(a, `/conversations/${conv}/members`, { userIds: [id], history });
/** Sacar a alguien; y si es quien llama, salir. */
const out = (a: Actor, conv: string, who: Actor) => ok(a, `/conversations/${conv}/members/${who.id}`, undefined, 'DELETE');
const role = (who: Actor, r: string) => ok(ana, `/organizations/${ana.orgId}/members/${who.id}/role`, { role: r }, 'PUT');
const suspend = (who: Actor) => ok(ana, `/organizations/${ana.orgId}/members/${who.id}/suspend`, {});
/** La suspende quien modera por SSH, por un reporte de `by`. */
const moderate = async (by: Actor, who: Actor) => {
  const [{ id }] = await sql("INSERT INTO safety_reports (reporter_id, reported_user_id, reason) VALUES ($1, $2, 'Prueba') RETURNING id", [by.id, who.id]);
  await promisify(execFile)(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('../src/moderation-cli.ts', import.meta.url)), 'resolve', id, 'suspend-user', 'Motivo de prueba'], { timeout: 20_000 });
};
const reactivate = async (who: Actor) => {
  await ok(ana, `/organizations/${ana.orgId}/members/${who.id}/reactivate`, {});
  who.token = (await call('/auth/login', { body: { email: mail(who.name), password: 'clave-segura-123', device: device() } })).json.accessToken;
};
const derive = async (a: Actor, conv: string, messageId: string, kind = 'same'): Promise<string> => (await ok(a, `/conversations/${conv}/derive`, { messageId, kind, name: 'Aparte' })).id;
const mcp = (token: string, method: string, params: object = {}) => fetch(`${API}/api/mcp`, {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const mcpStatus = async (token: string) => (await mcp(token, 'tools/list')).status;
/** Lee el chat por MCP con esa llave, como lo haría un agente. */
const mcpRead = async (token: string, conv: string) => (await mcp(token, 'tools/call', { name: 'read_messages', arguments: { chat: conv } })).text();
const igStatus = async (token: string) => (await fetch(`${API}/api/integration/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status;

/** Espera a que salgan los avisos de lo que ya pasó, para mirar solo los de lo que sigue. */
async function settled() {
  const at = new Date();
  for (let i = 0; i < 200 && (await sql('SELECT 1 FROM outbox WHERE dispatched_at IS NULL AND created_at <= $1 LIMIT 1', [at])).length; i++) await wait(50);
  await wait(80);
}
/** Deja `before` a medias, pide `attempt`, hace `after` y termina: lo que se cruza, se cruza siempre igual. Si `after` tiene que esperar a la petición, es que cada uno tiene lo del otro. */
async function crossing<T>(before: (c: PoolClient) => Promise<unknown>, attempt: () => Promise<T>, after?: (c: PoolClient) => Promise<unknown>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN; SET LOCAL lock_timeout = '300ms'");
    await before(c);
    const trying = attempt();
    await wait(700);
    await after?.(c);
    await c.query('COMMIT');
    return await trying;
  } finally { await c.query('ROLLBACK'); c.release(); }
}
const hold = (conv: string) => (c: PoolClient) => c.query('SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE', [conv]);
/** Ana la está sacando de ese chat y todavía no termina. */
const removing = (conv: string, who: Actor) => async (c: PoolClient) => {
  await hold(conv)(c);
  await c.query('UPDATE conversation_memberships SET removed_at = clock_timestamp(), removed_by = $3 WHERE conversation_id = $1 AND user_id = $2', [conv, who.id, ana.id]);
};
const isIn = async (conv: string, id: string) => (await sql('SELECT 1 FROM conversation_memberships WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL', [conv, id])).length > 0;
/** Una app conectada: junta lo que le llega en vivo. */
async function live(a: Actor) {
  const events: any[] = [], socket = io(API, { path: '/api/socket.io', transports: ['websocket'], auth: { token: a.token } });
  socket.on('conv.event', (e) => events.push(e));
  socket.on('account.event', (e) => events.push(e));
  await new Promise<void>((resolve, reject) => { socket.on('ready', () => resolve()); socket.on('connect_error', reject); });
  return { events, close: () => socket.close() };
}

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, elsa: Actor, otto: Actor;
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani, elsa] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani'), await colleague(ana, 'Elsa')];
  otto = await signup('Otto');
}, 60_000);

describe('1 · un enlace vale mientras quien lo hizo pueda hacerlo hoy', () => {
  it('la suspensión lo apaga (vista previa, uso y registro) y al reactivar vuelve; a quien ya está le sigue abriendo el chat', async () => {
    const lia = await colleague(ana, 'Lia'), g = await client(lia, 'Obra', [caro]);
    const space = await spaceLink(lia, g.ws, [g.conv]), org = await orgLink(lia, [g.conv]);
    const alive = async () => [await valid(space), await valid(org), (await call(`/org-invitations/${org}`)).json.valid];
    expect(await alive()).toEqual([true, true, true]);
    await suspend(lia);
    expect(await alive()).toEqual([false, false, false]);
    for (const t of [space, org]) {
      await dead(otto, t);
      expect((await enter(caro, t)).conversationIds).toEqual([g.conv]);
    }
    expect((await join('Uma', org)).status).toBe(409);
    await reactivate(lia);
    expect(await alive()).toEqual([true, true, true]);
    await enter(otto, space);
  });

  it('el que nombra administradores, mientras quien lo hizo los pueda nombrar', async () => {
    const gil = await colleague(ana, 'Gil'), g = await client(gil, 'Patio');
    await role(gil, 'admin');
    const org = await orgLink(gil, [], { role: 'admin' }), space = await spaceLink(gil, g.ws, [], { role: 'admin' }), member = await orgLink(gil, [g.conv]);
    expect([await valid(org), await valid(space)]).toEqual([true, true]);
    await role(gil, 'member');
    await sql("UPDATE workspace_memberships SET role = 'member' WHERE workspace_id = $1 AND user_id = $2", [g.ws, gil.id]);
    expect([await valid(org), await valid(space)]).toEqual([false, false]);
    expect((await join('Vera', org)).status).toBe(409);
    await dead(otto, space);
    // El de miembro para su grupo todavía lo puede hacer hoy.
    expect((await join('Vito', member)).status).toBe(200);
  });

  it('un administrador suspendido no vuelve a entrar con su propio enlace y otro correo', async () => {
    const hugo = await colleague(ana, 'Hugo');
    await role(hugo, 'admin');
    const link = await orgLink(hugo, [], { role: 'admin' });
    await suspend(hugo);
    expect((await join('HugoDos', link)).status).toBe(409);
    expect((await sql('SELECT 1 FROM organization_memberships om JOIN users u ON u.id = om.user_id WHERE om.org_id = $1 AND u.email = $2', [ana.orgId, mail('HugoDos')])).length).toBe(0);
  });

  it('quien se fue por su cuenta y todavía dirige el espacio responde por los suyos; un miembro que se fue, no', async () => {
    const g = await client(beto, 'Puente', [caro, dani]), suyo = await spaceLink(caro, g.ws, [g.conv]);
    await out(caro, g.conv, caro);
    await dead(otto, suyo);
    await out(beto, g.conv, beto);
    await enter(otto, g.link);
    expect(await people(dani, g.conv)).toEqual(ids([dani, otto]));
  });

  it('al reenviar por correo, si quien invitó ya no puede responde quien reenvía; y si tampoco puede, no se manda', async () => {
    const noa = await colleague(ana, 'Noa'), g = await client(ana, 'Vivero', [noa, elsa]), solo = await inSpace(noa, g.ws, 'Reservado', []), S = `/workspaces/${g.ws}/invitations`;
    const invite = (a: Actor, name: string, conv: string) => ok(a, S, { role: 'member', conversationIds: [conv], email: mail(name), history: 'all' });
    const resend = async (id: string, status = 200) => {
      await sql('UPDATE invitations SET email_sent_at = NULL WHERE id = $1', [id]);
      return ok(ana, `${S}/${id}/resend`, {}, 'POST', status);
    };
    const shown = async (id: string) => (await ok(ana, S)).invitations.find((i: any) => i.id === id).createdAt;
    const [zoe, yan] = [await signup('Zoe'), await signup('Yan')], a = await invite(noa, 'Zoe', g.conv), b = await invite(noa, 'Yan', solo), since = await shown(a.id);
    await suspend(noa);
    const again = await resend(a.id);
    expect((await call(`/invitations/${again.token}`)).json).toMatchObject({ valid: true, invitedByName: 'Ana' });
    // La fecha que se muestra sigue siendo la de cuando la invitaron.
    expect(await shown(a.id)).toBe(since);
    await enter(zoe, again.token);
    expect((await resend(b.id, 409)).error.message).toContain('Crea una invitación nueva');
    // Sacó a alguien y le reenvía su propia invitación: es volver a invitar.
    const c = await invite(ana, 'Yan', g.conv);
    await enter(yan, g.link);
    await out(ana, g.conv, yan);
    await dead(yan, c.token);
    await enter(yan, (await resend(c.id)).token);
    expect(await people(ana, g.conv)).toContain(yan.id);
  });

  it('reenviarse su invitación no le devuelve el grupo a quien sacaron; a una persona nueva se la reenvía quien dirige, aunque no esté en él', async () => {
    const g = await client(ana, 'Glorieta', [beto]), S = `/workspaces/${g.ws}/invitations`, invite = (name: string) => ok(ana, S, { role: 'member', conversationIds: [g.conv], email: mail(name), history: 'all' });
    const [suya, deNina] = [await invite('Leo'), await invite('Nina')], leo = await signup('Leo'), nina = await signup('Nina');
    // Entró por otro enlace y es la primera persona de su empresa: queda dirigiendo el espacio, y ve y reenvía las invitaciones pendientes.
    await enter(leo, await spaceLink(ana, g.ws, [g.conv], { multiUse: false }));
    await out(ana, g.conv, leo);
    await sql('UPDATE invitations SET email_sent_at = NULL WHERE workspace_id = $1', [g.ws]);
    await dead(leo, (await ok(leo, `${S}/${suya.id}/resend`, {})).token);
    await enter(nina, (await ok(leo, `${S}/${deNina.id}/resend`, {})).token);
    expect([await isIn(g.conv, leo.id), await isIn(g.conv, nina.id)]).toEqual([false, true]);
  });

  it('abrir el enlace de otro grupo no le quita el cargo a quien dirige el espacio', async () => {
    const g = await client(ana, 'Torre'), otro = await inSpace(ana, g.ws, 'Sótano', []), rosa = await signup('Rosa'), link = (conv: string) => spaceLink(ana, g.ws, [conv], { multiUse: false });
    // Es la primera persona de su empresa en ese espacio.
    await enter(rosa, await link(g.conv));
    for (const who of [rosa, ana]) await enter(who, await link(otro));
    expect((await sql('SELECT role FROM workspace_memberships WHERE workspace_id = $1 AND user_id = ANY($2) ORDER BY role', [g.ws, [ana.id, rosa.id]])).map((r) => r.role)).toEqual(['admin', 'lead']);
  });
});

describe('2 · a quien sacó otra persona', () => {
  it('no vuelve con un enlace de antes ni con uno suyo; a los demás el ajeno les sirve, y uno nuevo lo vuelve a invitar', async () => {
    const g = await client(ana, 'Muelle', [beto, dani]), otro = await inSpace(ana, g.ws, 'Bodega', []), dos = await spaceLink(ana, g.ws, [g.conv, otro]);
    const suyo = await spaceLink(beto, g.ws, [g.conv]), suyoEmpresa = await orgLink(beto, [g.conv]), deLaEmpresa = await orgLink(ana, [g.conv]);
    await out(ana, g.conv, beto);
    for (const t of [g.link, suyo, suyoEmpresa, deLaEmpresa]) await dead(beto, t);
    expect((await call(`/invitations/${suyo}`)).json).toMatchObject({ valid: false, groupNames: [] });
    await dead(otto, suyo);
    await enter(otto, g.link);
    // El que nombra dos grupos solo lo entra al otro.
    expect((await enter(beto, dos)).conversationIds).toEqual([otro]);
    expect(await chat(beto, g.conv)).toBeUndefined();
    // Quien se fue por su cuenta vuelve con el de siempre.
    await out(dani, g.conv, dani);
    await enter(dani, g.link);
    await wait(5);
    await enter(beto, await spaceLink(ana, g.ws, [g.conv]));
    expect(await people(ana, g.conv)).toEqual(ids([ana, beto, dani, otto]));
  });

  it('un enlace hecho mientras la sacaban es de antes', async () => {
    const g = await client(ana, 'Muelle', [caro]), hilo = await derive(ana, g.conv, (await send(ana, g.conv, 'Tema')).id), links: string[] = [];
    await crossing(hold(g.conv), () => out(ana, g.conv, caro), async () => { for (const conv of [g.conv, hilo]) links.push(await spaceLink(ana, g.ws, [conv])); });
    for (const link of links) await dead(caro, link);
  });

  it('la migración llena quién sacó a quienes salieron antes, y se puede repetir', async () => {
    const g = await group(beto, 'Archivo', [caro, dani, elsa]), who = async () => Object.fromEntries(
      (await sql('SELECT user_id, removed_by FROM conversation_memberships WHERE conversation_id = $1', [g])).map((r) => [r.user_id, r.removed_by]));
    const [fill, clean] = readFileSync(new URL('../migrations/142_puertas.sql', import.meta.url), 'utf8').match(/^UPDATE [\s\S]*?;$/gm) as [string, string];
    await out(beto, g, caro);
    await out(elsa, g, elsa);
    // Lo sacaron, volvió y se fue solo: cuenta lo último.
    await out(beto, g, dani);
    await add(beto, g, dani.id);
    await out(dani, g, dani);
    const said = { [beto.id]: null, [caro.id]: beto.id, [elsa.id]: elsa.id, [dani.id]: dani.id };
    expect(await who()).toEqual(said);
    // El API anterior no toca la columna, y la hora de salida es la misma que deja en la auditoría.
    await sql(`UPDATE conversation_memberships m SET removed_by = NULL, removed_at = (SELECT max(a.created_at) FROM audit_events a
      WHERE a.action = 'conversation.member_removed' AND a.target_id = m.conversation_id AND a.meta->>'targetId' = m.user_id::text) WHERE m.conversation_id = $1`, [g]);
    await sql(fill);
    expect(await who()).toEqual(said);
    // Lo que dejó viejo también se corrige al repetirla: a quién sacó otra persona, y a quién volvió a sumar.
    await sql('UPDATE conversation_memberships SET removed_by = $2 WHERE conversation_id = $1', [g, ana.id]);
    for (const q of [fill, clean]) await sql(q);
    expect(await who()).toEqual(said);
  });

  it('a quien se le vence el acceso al espacio no la sacó nadie: al renovárselo, el enlace de siempre le abre', async () => {
    const g = await client(ana, 'Vigía', [elsa]);
    // La había sacado otra persona y el API anterior la volvió a sumar sin borrar quién.
    await sql('UPDATE conversation_memberships SET removed_by = $3 WHERE conversation_id = $1 AND user_id = $2', [g.conv, elsa.id, ana.id]);
    await sql("UPDATE workspace_memberships SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1 AND user_id = $2", [g.ws, elsa.id]);
    await sql("INSERT INTO jobs (kind, dedupe_key) VALUES ('housekeeping.expire_guests', $1)", [randomUUID()]);
    for (let i = 0; i < 100 && await isIn(g.conv, elsa.id); i++) await wait(100);
    expect(await sql('SELECT removed_at IS NULL AS sigue, removed_by FROM conversation_memberships WHERE conversation_id = $1 AND user_id = $2', [g.conv, elsa.id])).toEqual([{ sigue: false, removed_by: null }]);
    await enter(elsa, g.link);
  });
});

describe('3 · nadie invita más allá de lo suyo', () => {
  it('quien no puede invitar no hace enlaces, y quien entró «desde ahora» no da más historia de la que ve', async () => {
    const g = await client(ana, 'Faro'), body = { role: 'member', conversationIds: [g.conv], multiUse: true, history: 'all' };
    // Quien no está en el grupo, o está como tercero invitado, no hace enlaces: ni del espacio ni de la empresa.
    await fails(caro, 400, `/organizations/${ana.orgId}/invitations`, body);
    await enter(otto, await spaceLink(ana, g.ws, [g.conv], { role: 'guest', accessUntil: new Date(Date.now() + 864e5).toISOString() }));
    await fails(otto, 403, `/workspaces/${g.ws}/invitations`, body);
    await fails(otto, 400, `/organizations/${otto.orgId}/invitations`, body);
    await send(ana, g.conv, 'Antes');
    await add(ana, g.conv, beto.id, 'now');
    await send(ana, g.conv, 'Después');
    const [pau, quique] = [await signup('Pau'), await colleague(ana, 'Quique')];
    await enter(pau, await spaceLink(beto, g.ws, [g.conv]));
    await enter(quique, await orgLink(beto, [g.conv]));
    await ok(ana, `/conversations/${g.conv}/members/${beto.id}/admin`, { admin: true }, 'PUT');
    await add(beto, g.conv, dani.id);
    for (const who of [beto, pau, quique, dani]) expect(await texts(who, g.conv), who.name).toEqual(['Después']);
    // Quien ve todo, da todo.
    await add(ana, g.conv, elsa.id);
    expect(await texts(elsa, g.conv)).toEqual(['Antes', 'Después']);
  });
});

describe('4 · «Con quien dirige»', () => {
  it('entra quien escribió solo si sigue en el grupo y en el espacio, y su conexión abierta tampoco', async () => {
    const g = await client(beto, 'Quejas', [caro, dani, elsa]), [suyo, deDani, deCaro] = [await send(elsa, g.conv, 'Me quiero ir'), await send(dani, g.conv, 'Yo también'), await send(caro, g.conv, 'Yo no')];
    await out(beto, g.conv, elsa);
    await sql("UPDATE workspace_memberships SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1 AND user_id = $2", [g.ws, dani.id]);
    const [e, d] = [await live(elsa), await live(dani)], uno = await derive(caro, g.conv, suyo.id, 'directive'), dos = await derive(caro, g.conv, deDani.id, 'directive');
    for (const t of [uno, dos]) expect(await people(caro, t)).toEqual(ids([beto, caro]));
    expect(await people(beto, await derive(beto, g.conv, deCaro.id, 'directive'))).toEqual(ids([beto, caro]));
    // Un aviso de entrar que ya no va: se mira el acceso al entregarlo.
    for (const [t, who] of [[uno, elsa], [dos, dani]] as const) await sql("INSERT INTO outbox (topic, payload) VALUES ('rooms.join', $1)", [JSON.stringify({ conversationId: t, userIds: [who.id] })]);
    await settled();
    for (const t of [uno, dos]) await send(caro, t, 'Lo hablamos aquí');
    await settled();
    await fails(elsa, 404, `/conversations/${uno}/messages`);
    expect(JSON.stringify([e.events, d.events])).not.toContain('Lo hablamos aquí');
    e.close(); d.close();
  });

  it('al conectarse, nadie escucha un grupo de un espacio donde no está', async () => {
    const g = await client(beto, 'Taller', [caro, elsa]);
    await sql('DELETE FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2', [g.ws, elsa.id]);
    const [e, c] = [await live(elsa), await live(caro)];
    await send(beto, g.conv, 'Solo para adentro');
    await settled();
    expect([e, c].map((l) => JSON.stringify(l.events).includes('Solo para adentro'))).toEqual([false, true]);
    e.close(); c.close();
  });
});

describe('5 · gg y los resúmenes', () => {
  it('el resumen sugerido no trae lo de antes de que entrara quien lo pide', async () => {
    const g = await group(beto, 'Ajustes', [caro]), m = await send(beto, g, 'Un tema'), aparte = (await ok(beto, `/conversations/${g}/side`, { messageId: m.id, userIds: [caro.id] })).id;
    await send(caro, aparte, 'Lo de antes');
    await add(beto, g, dani.id, 'now');
    await add(beto, aparte, dani.id, 'now');
    expect((await ok(dani, `/conversations/${aparte}/return/suggest`, {})).summary).toBe('');
    await send(caro, aparte, 'Lo de ahora');
    expect((await ok(dani, `/conversations/${aparte}/return/suggest`, {})).summary).toBe('Lo de ahora');
    expect((await ok(beto, `/conversations/${aparte}/return/suggest`, {})).summary).toContain('Lo de antes');
  });

  it.skipIf(!FAKE_AI)('gg y su panel solo reciben lo que puede leer quien pregunta', async () => {
    const secret = `Antes ${run}`, asks = `y ahora qué ${run}`, sent = async () => JSON.stringify(await (await fetch(`${FAKE_AI}/sent`)).json());
    const g = await group(beto, 'Cuentas', [caro]);
    // El último mensaje antes de que entre: el límite exacto. Va lejos del principio, que le da nombre al aparte.
    const { id: origen } = await send(beto, g, `Para que quede claro lo del cierre de este mes: ${secret}`), aparte = (await ok(beto, `/conversations/${g}/side`, { messageId: origen, userIds: [caro.id] })).id;
    await add(beto, g, dani.id, 'now');
    await add(beto, aparte, dani.id, 'now');
    await ok(dani, '/assistant/consent', { on: true });
    await send(dani, g, `@gg ${asks}`);
    for (let i = 0; i < 100 && !(await sent()).includes(asks); i++) await wait(250);
    await ok(dani, '/gg/side/open', { source: `c:${g}` });
    // El resumen del aparte tampoco lleva el mensaje del que salió, si ella no lo puede leer.
    await send(caro, aparte, `Quedamos en 40 ${run}`);
    await ok(dani, `/conversations/${aparte}/return/suggest`, { aiConsent: true });
    const seen = await sent();
    for (const t of [asks, `Quedamos en 40 ${run}`]) expect(seen).toContain(t);
    expect(seen).not.toContain(secret);
  });
});

describe('6 · al sacar a alguien', () => {
  const inCall = async (a: Actor, conv: string) => (await ok(a, `/conversations/${conv}/call`)).call;
  const beat = (a: Actor, id: string) => call(`/calls/${id}/heartbeat`, { token: a.token, body: {} });
  const guestIn = async (link: string, name: string) => call(`/call-links/${link}/join`, { body: { name } });
  const guestBeat = async (g: any) => (await call(`/call-guests/${g.guestId}/heartbeat`, { body: { secret: g.secret } })).json.error?.code;

  const listed = async (a: Actor, id: string) => (await ok(a, '/calls')).calls.some((x: any) => x.call.id === id);

  it('sale de la llamada con sus invitados, y los enlaces de esa llamada ya no le sirven; quien está invitado a la llamada sigue', async () => {
    const g = await group(beto, 'Turno', [caro, elsa]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    await ok(caro, `/calls/${id}/join`, {});
    const link = (await ok(caro, `/calls/${id}/link`, {})).token, pegado = (await ok(beto, `/calls/${id}/link`, {})).token, suyo = (await guestIn(link, 'Visita')).json, deBeto = (await guestIn(pegado, 'Otra')).json;
    await ok(beto, `/calls/${id}/invite`, { userIds: [dani.id] });
    await ok(dani, `/calls/${id}/join`, {});
    const l = await live(caro);
    await out(beto, g, caro);
    await settled();
    // Su app se entera de que ya no tiene dispositivos dentro, y cuelga con este código.
    expect(l.events.filter((e) => e.type === 'call.updated').at(-1).call.myDevices).toEqual([]);
    const no = await beat(caro, id);
    expect([no.status, no.json.error?.code]).toEqual([409, 'not_in_call']);
    await fails(caro, 404, `/calls/${id}/join`, {});
    expect([(await guestIn(link, 'Una más')).status, (await call(`/call-links/${link}`)).json.active, await guestBeat(suyo), await guestBeat(deBeto)]).toEqual([410, false, 'not_in_call', undefined]);
    // Con el que otra persona había pegado en el chat tampoco; uno nuevo sí sirve. Y en su lista no ve quién está ahora.
    expect([(await guestIn(pegado, 'Yo no fui')).status, (await guestIn((await ok(beto, `/calls/${id}/link`, {})).token, 'Nueva')).status]).toEqual([410, 200]);
    expect([await listed(caro, id), await listed(dani, id)]).toEqual([false, true]);
    l.events.length = 0;
    await ok(elsa, `/calls/${id}/join`, {});
    await settled();
    expect(l.events.filter((e) => e.type === 'call.updated')).toEqual([]);
    l.close();
    expect((await beat(dani, id)).status).toBe(200);
    const now = await inCall(beto, g);
    expect([[...now.activeUserIds].sort(), now.guests.map((x: any) => x.name)]).toEqual([ids([beto, dani, elsa]), ['Otra', 'Nueva']]);
    // Al proveedor se le pide quitar todo lo de quien sale: su dispositivo y el invitado de su enlace.
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      expect((await exitCalls(c, beto.id, [g], true)).map((x) => x.attendees.length)).toEqual([3]);
    } finally { await c.query('ROLLBACK'); c.release(); }
  });

  it('también si se va o la suspenden, y la llamada termina si no queda nadie; quien pierde el espacio no sigue latiendo', async () => {
    const sol = await colleague(ana, 'Sol'), g = await group(ana, 'Guardia', [sol, elsa]), start = async (a: Actor) => (await ok(a, `/conversations/${g}/call`, { kind: 'audio' })).call.id as string;
    const una = await start(sol), visita = (await guestIn((await ok(sol, `/calls/${una}/link`, {})).token, 'Visita')).json;
    await suspend(sol);
    await settled();
    expect([await inCall(ana, g), await guestBeat(visita)]).toEqual([null, 'not_in_call']);
    const otra = await start(elsa), enlace = (await ok(elsa, `/calls/${otra}/link`, {})).token;
    await ok(ana, `/calls/${otra}/join`, {});
    expect((await call(`/call-links/${enlace}`)).json.active).toBe(true);
    await out(elsa, g, elsa);
    expect([(await inCall(ana, g)).activeUserIds, (await call(`/call-links/${enlace}`)).json.active]).toEqual([[ana.id], false]);
    // Sale la última: termina ya, sin esperar al que limpia.
    await out(ana, g, ana);
    expect((await sql('SELECT ended_at FROM calls WHERE id = $1', [otra]))[0].ended_at).not.toBeNull();
    expect(await listed(elsa, otra)).toBe(true);
    const c = await client(beto, 'Ronda', [caro]), id = (await ok(caro, `/conversations/${c.conv}/call`, { kind: 'audio' })).call.id;
    expect((await beat(caro, id)).status).toBe(200);
    await sql('UPDATE workspace_memberships SET revoked_at = now() WHERE workspace_id = $1 AND user_id = $2', [c.ws, caro.id]);
    expect((await beat(caro, id)).json.error?.code).toBe('not_in_call');
  });

  it('entrar a la llamada justo cuando la sacan no la deja dentro, ni al invitado que entra por un enlace que muere en ese momento', async () => {
    const g = await group(beto, 'Relevo', [caro]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    expect((await crossing(hold(g), () => call(`/calls/${id}/join`, { token: caro.token, body: {} }), removing(g, caro))).status).toBe(404);
    const link = async () => (await ok(beto, `/calls/${id}/link`, {})).token as string, kill = (c: PoolClient) => c.query('UPDATE call_links SET revoked_at = now() WHERE call_id = $1', [id]);
    const [uno, dos] = [await link(), await link()];
    // El enlace muere antes de anotarlo; y después, mientras se conecta.
    const got = [await crossing(kill, () => guestIn(uno, 'Primero'))];
    await sql('UPDATE call_links SET revoked_at = NULL WHERE call_id = $1', [id]);
    got.push(await crossing(hold(g), () => guestIn(dos, 'Segundo'), async (c) => { await kill(c); await c.query('UPDATE call_guests SET left_at = now() WHERE call_id = $1', [id]); }));
    expect(got.map((r) => r.status)).toEqual([410, 410]);
    const now = await inCall(beto, g);
    expect([now.activeUserIds, now.guests]).toEqual([[beto.id], undefined]);
  });

  it('sale de los hilos, a cualquier nivel, y el que abrió queda en manos de quien sigue', async () => {
    const g = await group(beto, 'Comité', [caro, elsa]), m = await send(beto, g, 'Tema');
    const uno = await derive(beto, g, m.id), dos = await derive(caro, uno, (await send(elsa, uno, 'Otra cosa')).id), suyo = await derive(elsa, g, m.id);
    const aparte = (await ok(beto, `/conversations/${g}/side`, { messageId: m.id, userIds: [elsa.id] })).id;
    // Fuera de un espacio, igual.
    const mesa = (await ok(beto, '/chats', { userIds: ids([caro, elsa]), name: 'Mesa' })).id, hilo = await derive(elsa, mesa, (await send(beto, mesa, 'Hola')).id), l = await live(elsa);
    await out(beto, g, elsa);
    await out(beto, mesa, elsa);
    for (const id of [uno, dos, suyo, hilo]) await fails(elsa, 404, `/conversations/${id}/messages`);
    await settled();
    l.events.length = 0;
    await send(caro, dos, 'Sin ella');
    await settled();
    expect(JSON.stringify(l.events)).not.toContain('Sin ella');
    l.close();
    expect((await chat(beto, suyo))!.adminIds).toEqual([beto.id]);
    expect(await people(beto, hilo)).toEqual(ids([beto, caro]));
    // Un chat aparte es otra conversación, y quien sale por su cuenta decide qué más deja.
    await messages(elsa, aparte);
    await out(caro, g, caro);
    await messages(caro, uno);
  });

  it('deja de ver las tareas restringidas de ese chat, sin que se borre nada', async () => {
    const g = await group(beto, 'Nómina', [caro, elsa]), l = await live(elsa), task = async (title: string, who: Actor) => {
      const t = await ok(beto, `/conversations/${g}/issues`, { title, visibility: 'private', assigneeIds: [who.id] });
      return (t.id ?? t.issue.id) as string;
    };
    const suya = await task('Liquidación', elsa), deDani = await task('Contrato', dani), deCaro = await task('Vacaciones', caro);
    await ok(elsa, `/issues/${suya}`);
    await out(beto, g, elsa);
    await out(caro, g, caro);
    await settled();
    expect(l.events.filter((e) => e.type === 'issue.hidden').map((e) => [e.issueId, e.conversationId])).toEqual([[suya, g]]);
    l.events.length = 0;
    await fails(elsa, 404, `/issues/${suya}`);
    expect(JSON.stringify(await ok(elsa, '/issues'))).not.toContain(suya);
    await ok(beto, `/issues/${suya}`, { title: 'Liquidación final' }, 'PATCH');
    await settled();
    expect(JSON.stringify(l.events)).not.toContain('Liquidación final');
    l.close();
    // Quien nunca estuvo en el chat, o se fue por su cuenta, sigue con las suyas (docs/TAREAS.md); y a ella, una nueva sí le llega.
    await ok(dani, `/issues/${deDani}`);
    await ok(caro, `/issues/${deCaro}`);
    await ok(elsa, `/issues/${await task('Paz y salvo', elsa)}`);
    await add(beto, g, elsa.id);
    expect(JSON.stringify(await ok(elsa, `/issues/${suya}`))).toContain('Liquidación final');
  });

  it('moverla a otro chat o volverla restringida no se la devuelve; volver a dársela, sí', async () => {
    const [g, otro] = [await group(beto, 'Obra', [caro, elsa]), await group(beto, 'Patio', [caro])], S = (id: string) => `/issues/${id}`, edit = (id: string, body: object) => ok(beto, S(id), body, 'PATCH');
    const task = async (title: string, visibility: string) => { const t = await ok(beto, `/conversations/${g}/issues`, { title, visibility, assigneeIds: [elsa.id] }); return (t.id ?? t.issue.id) as string; };
    const [movida, abierta, devuelta] = [await task('Planos', 'private'), await task('Cemento', 'all'), await task('Pintura', 'private')];
    await out(beto, g, elsa);
    await edit(movida, { conversationId: otro });
    await edit(abierta, { visibility: 'private' });
    for (const id of [movida, abierta, devuelta]) await fails(elsa, 404, S(id));
    // A quien ya no la ve no la muestra entre quienes la ven.
    expect((await ok(beto, S(devuelta))).issue.viewerIds).toEqual([beto.id]);
    await edit(devuelta, { assigneeIds: [elsa.id] });
    expect((await ok(elsa, S(devuelta))).issue.viewerIds.sort()).toEqual(ids([beto, elsa]));
  });

  it('a quien se le venció el acceso al espacio tampoco le quedan', async () => {
    const g = await client(beto, 'Mudanza', [elsa]), title = `Inventario ${run}`, t = await ok(beto, `/conversations/${g.conv}/issues`, { title, visibility: 'private', assigneeIds: [elsa.id] }), id = t.id ?? t.issue.id, l = await live(elsa);
    await ok(elsa, `/issues/${id}`);
    await sql("UPDATE workspace_memberships SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1 AND user_id = $2", [g.ws, elsa.id]);
    await fails(elsa, 404, `/issues/${id}`);
    await settled();
    l.events.length = 0;
    await ok(beto, `/issues/${id}`, { title: `${title} final` }, 'PATCH');
    await settled();
    expect(JSON.stringify(l.events)).not.toContain(title);
    l.close();
  });

  it('la ficha de un grupo de WhatsApp muestra solo las tareas que todavía puede ver', async () => {
    const g = await group(beto, 'Despacho', [caro, elsa]), phone = `57301${String(Date.now()).slice(-7)}`, jid = `120363${Date.now()}@g.us`;
    await ok(beto, `/conversations/${g}/issues`, { title: 'Guías del lunes', assigneeIds: [elsa.id, caro.id] });
    await ok(elsa, `/conversations/${g}/issues`, { title: 'Peajes del martes' });
    await sql('UPDATE users SET profile_phone = $2 WHERE id = $1', [caro.id, `+${phone}`]);
    const [{ id: account }] = await sql(
      "INSERT INTO wa_accounts (user_id, label, kind, status, privacy_synced_at, lease_owner, lease_until) VALUES ($1,'Personal','personal','connected',now(),'prueba',now() + interval '1 hour') RETURNING id", [elsa.id]);
    await sql('INSERT INTO wa_chats (account_id, jid, name, is_group, wa_locked, members) VALUES ($1,$2,$3,true,false,$4)', [account, jid, 'Ruta', JSON.stringify([{ jid: `${phone}@s.whatsapp.net`, pn: `${phone}@s.whatsapp.net` }])]);
    // La que ella creó desde ese grupo de WhatsApp.
    await sql("UPDATE issues SET wa_account_id = $1, wa_chat_jid = $2 WHERE title = 'Peajes del martes' AND conversation_id = $3", [account, jid, g]);
    const shown = async () => { const page = JSON.stringify(await ok(elsa, `/whatsapp/chats/${account}/${encodeURIComponent(jid)}/companies`)); return ['Guías del lunes', 'Peajes del martes'].map((t) => page.includes(t)); };
    expect(await shown()).toEqual([true, true]);
    await out(beto, g, elsa);
    expect(await shown()).toEqual([false, false]);
  });
});

describe('7 · el agente que maneja con su llave', () => {
  const O = () => `/organizations/${ana.orgId}/agents`, key = async (a: Actor, id: string): Promise<string> => (await ok(a, `${O()}/${id}/token`, {})).token;

  it('sale con ella de los chats que ya no puede leer, con un aviso que cualquier app entiende', async () => {
    const pia = await colleague(ana, 'Pia');
    await role(pia, 'admin');
    const bot = await ok(pia, O(), { name: `vigia ${run}` }), g = await group(beto, 'Dirección', [pia, caro]);
    const mesa = (await ok(beto, '/chats', { userIds: [pia.id, caro.id, bot.agentId], name: 'Mesa chica' })).id;
    await add(beto, g, bot.agentId);
    const hilo = await derive(beto, g, (await send(beto, g, 'La cifra es 900')).id);
    await send(beto, mesa, 'La cifra es 900');
    const inside = async () => Promise.all([mesa, g, hilo].map(async (c) => (await people(beto, c)).includes(bot.agentId)));
    // Pia administra la empresa: el grupo lo puede leer aunque la saquen (supervisión); el chat de la mesa, no.
    await out(beto, g, pia);
    await out(beto, mesa, pia);
    expect(await inside()).toEqual([false, true, true]);
    expect([await mcpRead(bot.token, mesa), await mcpRead(bot.token, g)].map((t) => t.includes('La cifra es 900'))).toEqual([false, true]);
    expect((await messages(beto, mesa)).at(-1)).toMatchObject({ kind: 'system', body: expect.stringMatching(/^vigia .* salió del chat/) });
    // Sin ese cargo, tampoco el grupo ni sus hilos.
    await role(pia, 'member');
    await add(beto, g, pia.id);
    await out(beto, g, pia);
    expect(await inside()).toEqual([false, false, false]);
    expect((await mcpRead(bot.token, g)).includes('La cifra es 900')).toBe(false);
    // El aviso va en el grupo y no en cada hilo.
    expect((await messages(beto, hilo)).filter((m) => /salió del chat/.test(m.body))).toEqual([]);
  });

  it('una llave nueva no le abre a quien la saca los chats donde no está; a quien ya la tenía no le cambia nada', async () => {
    const bot = await ok(ana, O(), { name: `sereno ${run}` }), mesa = (await ok(beto, '/chats', { userIds: [ana.id, caro.id, bot.agentId], name: 'Mesa dos' })).id, privada = (await ok(beto, '/chats', { userIds: [caro.id, bot.agentId], name: 'Mesa tres' })).id;
    const directo = (await ok(beto, '/directs', { userId: bot.agentId })).id;
    for (const c of [mesa, privada, directo]) await send(beto, c, 'La cifra es 700');
    const reads = async (token: string) => Promise.all([mesa, privada, directo].map(async (c) => (await mcpRead(token, c)).includes('La cifra es 700')));
    expect(await reads(await key(ana, bot.agentId))).toEqual([true, true, true]);
    const rita = await colleague(ana, 'Rita');
    await role(rita, 'admin');
    // En este sí está, pero desde ahora: por el agente no lee lo de antes.
    const cuarta = (await ok(beto, '/chats', { userIds: [caro.id, bot.agentId], name: 'Mesa cuatro' })).id;
    await send(beto, cuarta, 'La cifra es 600');
    await add(beto, cuarta, rita.id, 'now');
    await send(beto, cuarta, 'Y ahora 650');
    const suya = await key(rita, bot.agentId), ve = await mcpRead(suya, cuarta);
    expect(await reads(suya)).toEqual([false, false, false]);
    expect(['La cifra es 600', 'Y ahora 650'].map((t) => ve.includes(t))).toEqual([false, true]);
    // El directo sigue abierto, desde ahora.
    await send(beto, directo, 'Y ahora 800');
    expect(await mcpRead(suya, directo)).toContain('Y ahora 800');
  });

  it('al suspenderla, su llave deja de servir y el agente se queda', async () => {
    const teo = await colleague(ana, 'Teo');
    await role(teo, 'admin');
    const bot = await ok(teo, O(), { name: `ronda ${run}` }), g = await group(beto, 'Bitácora', [teo]);
    await add(beto, g, bot.agentId);
    await send(beto, g, 'La cifra es 500');
    expect(await mcpRead(bot.token, g)).toContain('La cifra es 500');
    await suspend(teo);
    expect(await mcpRead(bot.token, g)).not.toContain('La cifra es 500');
    expect(await people(beto, g)).toContain(bot.agentId);
  });
});

describe('8 · integraciones y enlaces de archivos', () => {
  it('la clave que tenía deja de servir y el bot se queda; el enlace público de un archivo muere con su acceso', async () => {
    const { ws } = await client(caro, 'Alertas', [beto, elsa]), g = await inSpace(beto, ws, 'Turnos', [caro, elsa]);
    const upload = async () => ((await (await fetch(`${API}/api/v1/conversations/${g}/attachments`, {
      method: 'POST', body: 'El plan', headers: { authorization: `Bearer ${elsa.token}`, 'content-type': 'application/octet-stream', 'x-file-name': 'plan.txt', 'x-file-type': 'text/plain' } })).json()) as any).id as string;
    const file = await upload(), sinMandar = tail((await ok(elsa, `/attachments/${await upload()}/link`, {})).url);
    await send(elsa, g, 'Aquí está', { attachmentIds: [file] });
    const ig = await ok(caro, `/conversations/${g}/integrations`, { name: 'Mesa' }), ajena = await ok(ana, `/conversations/${g}/integrations`, { name: 'Bodega' });
    const [suyo, deElsa] = [tail((await ok(caro, `/attachments/${file}/link`, {})).url), tail((await ok(elsa, `/attachments/${file}/link`, {})).url)], opens = async (t: string) => (await call(`/file-links/${t}`)).status;
    expect([await igStatus(ig.token), await opens(suyo)]).toEqual([200, 200]);
    await out(beto, g, caro);
    expect([await igStatus(ig.token), await igStatus(ajena.token), await opens(suyo), await opens(deElsa)]).toEqual([401, 200, 404, 200]);
    expect((await messages(beto, g)).at(-1)).toMatchObject({ kind: 'system', body: expect.stringMatching(/^La clave de la integración «Mesa» dejó de servir/) });
    // Dirige el espacio, pero de este grupo la sacaron: no saca otra. Quien administra la empresa sí, y el bot es el mismo.
    await fails(caro, 403, `/integrations/${ig.integration.id}/rotate`, {});
    expect((await ok(ana, `/conversations/${g}/integrations`)).integrations.map((i: any) => i.id).sort()).toEqual([ig.integration.id, ajena.integration.id].sort());
    expect(await igStatus((await ok(ana, `/integrations/${ig.integration.id}/rotate`, {})).token)).toBe(200);
    // Al suspender, igual: el enlace vuelve si la reactivan; la clave, no.
    await suspend(elsa);
    expect([await opens(deElsa), await opens(sinMandar)]).toEqual([404, 404]);
    await reactivate(elsa);
    expect([await opens(deElsa), await opens(sinMandar)]).toEqual([200, 200]);
  });

  it('también se cierra lo que dejó en un hilo del que se había ido antes: su clave, su agente y los enlaces', async () => {
    const ciro = await colleague(ana, 'Ciro'), { ws } = await client(ciro, 'Fundición', [beto]);
    await role(ciro, 'admin');
    const bot = await ok(ciro, `/organizations/${ana.orgId}/agents`, { name: `fogón ${run}` }), g = await inSpace(beto, ws, 'Moldes', [ciro]);
    await role(ciro, 'member');
    const hilo = await derive(beto, g, (await send(beto, g, 'La cifra es 400')).id);
    await add(beto, hilo, bot.agentId);
    await send(beto, hilo, 'La cifra es 400');
    const ig = await ok(ciro, `/conversations/${hilo}/integrations`, { name: 'Horno' }), link = await spaceLink(beto, ws, [hilo]);
    await out(ciro, hilo, ciro);
    // Se fue por su cuenta: sigue en el grupo, y lo suyo sigue andando.
    const works = async () => [await igStatus(ig.token), (await mcpRead(bot.token, hilo)).includes('La cifra es 400')];
    expect(await works()).toEqual([200, true]);
    await out(beto, g, ciro);
    expect(await works()).toEqual([401, false]);
    await dead(ciro, link);
  });

  it('al suspender a quien tenía la clave deja de servir; si otra persona la había renovado, no', async () => {
    const ugo = await colleague(ana, 'Ugo'), { conv } = await client(ugo, 'Planta', [beto]);
    const [una, otra] = [await ok(ugo, `/conversations/${conv}/integrations`, { name: 'Horno' }), await ok(ugo, `/conversations/${conv}/integrations`, { name: 'Banda' })];
    const nueva = (await ok(ana, `/integrations/${otra.integration.id}/rotate`, {})).token;
    await suspend(ugo);
    expect([await igStatus(una.token), await igStatus(nueva)]).toEqual([401, 200]);
  });

  it('si la suspende quien modera por SSH, se le cierra lo mismo que desde la empresa', async () => {
    const iris = await colleague(ana, 'Iris'), { conv } = await client(iris, 'Muelle', [beto]), current = async () => (await ok(beto, `/conversations/${conv}/call`)).call;
    await role(iris, 'admin');
    const ig = await ok(iris, `/conversations/${conv}/integrations`, { name: 'Balanza' }), bot = await ok(iris, `/organizations/${ana.orgId}/agents`, { name: `farol ${run}` });
    await ok(iris, `/conversations/${conv}/call`, { kind: 'audio' });
    expect([await igStatus(ig.token), await mcpStatus(bot.token), (await current()).activeUserIds]).toEqual([200, 200, [iris.id]]);
    await moderate(beto, iris);
    expect([await igStatus(ig.token), await mcpStatus(bot.token), await current()]).toEqual([401, 401, null]);
    expect((await messages(beto, conv)).at(-1)).toMatchObject({ kind: 'system', body: expect.stringMatching(/^La clave de la integración «Balanza» dejó de servir/) });
  });
});

describe('lo que se cruza con sacarla o suspenderla', () => {
  const agents = () => `/organizations/${ana.orgId}/agents`;
  const asks = (a: Actor, path: string, body: object = {}, method?: string) => () => call(path, { token: a.token, body, method });

  it('lo que pide mientras la sacan no la deja adentro ni con una clave', async () => {
    const { ws } = await client(beto, 'Rampa', [ana, caro]), g = await inSpace(ana, ws, 'Turnos', [beto, caro]), mesa = (await ok(ana, '/chats', { userIds: ids([beto, caro]), name: 'Mesa' })).id;
    const m = await send(beto, g, 'Un tema'), ig = await ok(beto, `/conversations/${g}/integrations`, { name: 'Mesa' });
    const suya = (await ok(ana, `/workspaces/${ws}/invitations`, { role: 'member', conversationIds: [g], email: mail('Leo2'), history: 'all' })).id;
    await sql('UPDATE invitations SET email = $2, email_sent_at = NULL WHERE id = $1', [suya, mail('Beto')]);
    const tries: [string, string, string, object][] = [
      ['clave nueva', g, `/conversations/${g}/integrations`, { name: 'Otra' }],
      ['renovar la clave', g, `/integrations/${ig.integration.id}/rotate`, {}],
      ['enlace', g, `/invitations/${await spaceLink(ana, ws, [g])}/accept`, {}],
      ['enlace de la empresa', g, `/invitations/${await orgLink(ana, [g])}/accept`, {}],
      ['sumarse sola', mesa, `/conversations/${mesa}/members`, { userIds: [beto.id], history: 'all' }],
      ['abrir un hilo', g, `/conversations/${g}/derive`, { messageId: m.id, kind: 'same', name: 'Aparte' }],
    ];
    // Pide cuando ya la estaban sacando; y antes, con su petición esperando.
    const got: Record<string, unknown> = {};
    for (const [what, conv, path, body] of tries) for (const [when, before, after] of [['ya', removing(conv, beto)], ['antes', hold(conv), removing(conv, beto)]] as const) {
      const r = await crossing(before, asks(beto, path, body), after).catch((e) => ({ status: e.message }));
      got[`${what}, ${when}`] = [r.status, await isIn(conv, beto.id)];
      await sql('UPDATE conversation_memberships SET removed_at = NULL, removed_by = NULL WHERE conversation_id = $1 AND user_id = $2', [conv, beto.id]);
    }
    const no: Record<string, number> = { 'clave nueva': 403, 'renovar la clave': 403, enlace: 409, 'enlace de la empresa': 409, 'sumarse sola': 404, 'abrir un hilo': 404 };
    expect(got).toEqual(Object.fromEntries(Object.entries(no).flatMap(([what, status]) => ['ya', 'antes'].map((when) => [`${what}, ${when}`, [status, false]]))));
    // Reenviarse la invitación sale, pero ese enlace a ella no le abre.
    const again = await crossing(removing(g, beto), asks(beto, `/workspaces/${ws}/invitations/${suya}/resend`));
    expect(again.status).toBe(200);
    await dead(beto, again.json.token);
    // Otra persona abre un «Con quien dirige» desde un mensaje de quien están sacando: ya no entra.
    const deCaro = await send(caro, g, 'Otro tema');
    const aparte = await crossing(removing(g, caro), asks(ana, `/conversations/${g}/derive`, { messageId: deCaro.id, kind: 'directive', name: 'Aparte' }));
    expect(aparte.status).toBe(200);
    expect([await isIn(aparte.json.id, caro.id), await isIn(aparte.json.id, beto.id)]).toEqual([false, true]);
  });

  it('mientras la suspenden no saca llaves ni claves ni entra a una llamada; la que alcanzó a sacar deja de servir', async () => {
    const max = await colleague(ana, 'Max'), { conv } = await client(max, 'Caldera', [ana]);
    await role(max, 'admin');
    const bot = await ok(max, agents(), { name: `chispa ${run}` }), id = (await ok(ana, `/conversations/${conv}/call`, { kind: 'audio' })).call.id;
    const disable = (c: PoolClient) => c.query('UPDATE users SET disabled_at = now() WHERE id = $1', [max.id]), got: unknown[] = [];
    for (const ask of [asks(max, agents(), { name: `brasa ${run}` }), asks(max, `${agents()}/${bot.agentId}/token`), asks(max, `/conversations/${conv}/integrations`, { name: 'Mesa' }), asks(max, `/calls/${id}/join`)]) {
      const r = await crossing(disable, ask);
      got.push([r.status, r.json.error?.code]);
      await sql('UPDATE users SET disabled_at = NULL WHERE id = $1', [max.id]);
    }
    expect(got).toEqual(Array(4).fill([403, 'account_disabled']));
    // Sacaba otra llave cuando llegó la suspensión: la espera, y se la cierra.
    const [rotated, suspended] = await crossing((c) => c.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [bot.agentId]), async () => {
      const rotating = asks(max, `${agents()}/${bot.agentId}/token`)();
      await wait(300);
      return Promise.all([rotating, asks(ana, `/organizations/${ana.orgId}/members/${max.id}/suspend`)()]);
    });
    expect([rotated.status, suspended.status, await mcpStatus(rotated.json.token)]).toEqual([200, 200, 401]);
  });

  it('quien escribe en un hilo no espera a quien tiene tomado el chat de donde salió', async () => {
    const { ws } = await client(ana, 'Prensa', [beto]), g = await inSpace(ana, ws, 'Turno', [beto]), id = (await ok(ana, `/conversations/${g}/call`, { kind: 'audio' })).call.id, directo = (await ok(ana, '/directs', { userId: beto.id })).id;
    const ig = (await ok(ana, `/conversations/${g}/integrations`, { name: 'Mesa' })).integration.id, { id: tarea } = await ok(ana, `/conversations/${g}/issues`, { title: 'Algo' });
    // Al escribir en él, la base comprueba que ese chat exista. Si eso espera, y quien tiene el chat está esperando el hilo, como al sacar a alguien, se traban.
    for (const ask of [asks(ana, `/integrations/${ig}/rotate`), asks(ana, `/calls/${id}/join`), asks(ana, `/issues/${tarea}/comments`, { body: 'hola' }), asks(ana, `/conversations/${g}/topics`, { name: 'Caja' }),
      asks(ana, `/blocks/${beto.id}`, {}, 'PUT'), asks(ana, `/conversations/${g}/members/${beto.id}`, {}, 'DELETE')])
      expect((await crossing((c) => c.query('LOCK TABLE audit_events, conversation_events, call_participants IN SHARE MODE'), ask, (c) => c.query('SELECT 1 FROM conversations WHERE id = ANY($1) FOR KEY SHARE', [[g, directo]]))).status).toBe(200);
    await ok(ana, `/blocks/${beto.id}`, undefined, 'DELETE');
    expect(await isIn(g, beto.id)).toBe(false);
  });

  it('en una llamada, cada petición toma el chat antes que nada de la llamada, como quien la está sacando', async () => {
    const g = await group(ana, 'Central', [beto]), id = (await ok(ana, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    await ok(beto, `/calls/${id}/join`, {});
    const { guestId, secret } = (await call(`/call-links/${(await ok(ana, `/calls/${id}/link`, {})).token}/join`, { body: { name: 'Visita' } })).json;
    const free = async (c: PoolClient) => { for (const rows of ['calls WHERE id', 'call_participants WHERE call_id', 'call_guests WHERE call_id']) await c.query(`SELECT 1 FROM ${rows} = $1 FOR UPDATE`, [id]); };
    for (const ask of [...(process.env.CALLS_STT_PROVIDER ? [asks(beto, `/calls/${id}/transcription`, { on: true })] : []), asks(beto, `/calls/${id}/leave`), () => call(`/call-guests/${guestId}/leave`, { body: { secret } }), asks(ana, `/calls/${id}/end`)])
      expect((await crossing(hold(g), ask, free)).status).toBe(200);
  });

  it.each([['su empresa', 'Lola'], ['quien modera por SSH', 'Lila']])('a quien no para de pedir cosas se la puede sacar del grupo y la puede suspender %s, y no le queda nada andando', async (from, name) => {
    const lola = await colleague(ana, name), { ws, conv: suyo } = await client(lola, 'Molino', [ana]), g = await inSpace(ana, ws, 'Tolva', [lola]), hilo = await derive(lola, g, (await send(lola, g, 'Un tema')).id);
    await role(lola, 'admin');
    const bots: string[] = [], keys: string[] = [], calls: string[] = [];
    for (const n of [1, 2]) bots.push((await ok(lola, agents(), { name: `mecha ${n} ${name} ${run}` })).agentId);
    for (const conv of [suyo, g, hilo]) {
      keys.push((await ok(lola, `/conversations/${conv}/integrations`, { name: 'Mesa' })).integration.id);
      calls.push((await ok(ana, `/conversations/${conv}/call`, { kind: 'audio' })).call.id);
    }
    const { id: tarea } = await ok(ana, `/conversations/${hilo}/issues`, { title: 'Algo' });
    // Cuántas veces la base encontró a dos esperándose y tuvo que tumbar a uno. Lo cuenta con un segundo de demora.
    const crossed = async () => { await wait(1100); return (await sql('SELECT deadlocks::int AS n FROM pg_stat_database WHERE datname = current_database()'))[0].n as number; };
    const before = await crossed(), paths = [...bots.map((b) => `${agents()}/${b}/token`), ...keys.map((k) => `/integrations/${k}/rotate`), ...calls.flatMap((id) => [`/calls/${id}/join`, `/calls/${id}/leave`])];
    let going = true;
    const loops = [...paths, ...paths].map(async (path) => { while (going) await asks(lola, path)(); });
    // Y en el hilo, además, llama y cuelga para todos, comenta y crea tareas.
    loops.push(...[1, 2].map(async () => { while (going) {
      const { json } = await asks(lola, `/conversations/${hilo}/call`)();
      if (json.call) await asks(lola, `/calls/${json.call.id}/end`)();
      await asks(lola, `/issues/${tarea}/comments`, { body: 'hola' })();
      await asks(lola, `/conversations/${hilo}/issues`, { title: 'Otra' })();
    } }));
    await wait(400);
    const removed = await call(`/conversations/${g}/members/${lola.id}`, { token: ana.token, method: 'DELETE' });
    await wait(200);
    await (from === 'su empresa' ? suspend(lola) : moderate(ana, lola));
    going = false;
    await Promise.all(loops);
    expect([removed.status, await crossed() - before]).toEqual([200, 0]);
    expect(await sql(`SELECT (SELECT count(*) FROM mcp_tokens WHERE user_id = ANY($1) AND revoked_at IS NULL)::int AS llaves, (SELECT count(*) FROM integrations WHERE id = ANY($2) AND token_hint <> '')::int AS claves,
      (SELECT count(*) FROM call_participants WHERE call_id = ANY($3) AND user_id = $4 AND left_at IS NULL)::int AS llamadas`, [bots, keys, calls, lola.id])).toEqual([{ llaves: 0, claves: 0, llamadas: 0 }]);
  });
});

describe('9, 10 y 11 · entrar a la empresa y a las cuentas', () => {
  it('9 · un enlace que hoy no abre ningún grupo no mete a la empresa a quien se registra con el correo de ella', async () => {
    const jefa = await signup('Jefa'), rut = await colleague(jefa, 'Rut'), domain = `acme${run}.co`, { link } = await client(rut, 'Planta');
    await sql("INSERT INTO org_domains (org_id, domain, status, token, verified_at) VALUES ($1,$2,'dns',$3,now())", [jefa.orgId, domain, randomUUID()]);
    await sql("UPDATE organizations SET join_policy = 'invite' WHERE id = $1", [jefa.orgId]);
    const confirm = async (who: string) => {
      const token = randomUUID().replaceAll('-', '');
      await sql("INSERT INTO signup_confirmations (email, name, password_hash, org_name, token_hash, expires_at, next_path) VALUES ($1,$2,'x','Otra',$3, now() + interval '1 hour', $4)",
        [`${who}@${domain}`, who, createHash('sha256').update(token).digest(), `/invite/${link}`]);
      return (await call('/auth/signup/confirm', { body: { token, device: device(), password: 'clave-segura-123' } })).json;
    };
    expect((await confirm('uno')).user?.primaryOrgId).toBe(jefa.orgId);
    await ok(jefa, `/organizations/${jefa.orgId}/members/${rut.id}/suspend`, {});
    expect((await confirm('dos')).error?.code).toBe('domain_claimed');
  });

  it('10 · una cuenta desactivada no tiene acceso a ningún espacio', async () => {
    const ivo = await colleague(ana, 'Ivo'), { ws } = await client(ivo, 'Mina');
    expect(await workspaceAccess(pool, ivo.id, ws, 'admin')).toMatchObject({ role: 'lead' });
    await suspend(ivo);
    await expect(workspaceAccess(pool, ivo.id, ws, 'member')).rejects.toMatchObject({ status: 404 });
  });

  it('11 · Google no vincula una cuenta por un correo de empresa que Google no administra', async () => {
    const domain = `nexo${run}.co`, google = (email: string, tenant: string | null) => resolveUser(
      { provider: 'google', subject: randomUUID(), tenant, email, emailVerified: true, domainProof: tenant ? { provider: 'google', tenant } : null, name: 'Google' }, {});
    /** Una cuenta con ese correo, probado o no. */
    const account = async (name: string, email: string, proven: boolean) => {
      const a = await signup(name);
      await sql('UPDATE users SET email = $2, email_verified_at = CASE WHEN $3 THEN now() END WHERE id = $1', [a.id, email, proven]);
      return a;
    };
    const logs = async (email: string) => (await call('/auth/login', { body: { email, password: 'clave-segura-123', device: device() } })).status;
    const eva = await account('Eva', `eva@${domain}`, true), fer = await account('Fer', `fer.${run}@gmail.com`, true), ines = await account('Ines', `ines@${domain}`, false);
    await account('Gus', `gus.${run}@hotmail.com`, true);
    await expect(google(`eva@${domain}`, null)).rejects.toMatchObject({ status: 403, code: 'sso_link_unproven', message: expect.stringMatching(/con tu contraseña o con Microsoft\./) });
    // Con un correo personal no se ofrece Microsoft: solo entran cuentas de trabajo.
    await expect(google(`gus.${run}@hotmail.com`, null)).rejects.toMatchObject({ status: 403, code: 'sso_link_password', message: expect.stringMatching(/con tu contraseña\./) });
    expect((await sql('SELECT 1 FROM user_identities WHERE user_id = $1', [eva.id])).length).toBe(0);
    expect(await google(`eva@${domain}`, domain)).toBe(eva.id);
    expect(await google(`fer.${run}@gmail.com`, null)).toBe(fer.id);
    // A quien ya había probado su correo no le cambia nada.
    expect([await logs(`eva@${domain}`), await logs(`fer.${run}@gmail.com`)]).toEqual([200, 200]);
    // Nadie había probado ese correo: quien abrió la cuenta pudo escribir uno ajeno. Deja de servir todo con lo que volvería a entrar.
    const llave = (await ok(ines, '/me/mcp-tokens', { name: 'Otra IA' })).token, uses = async () => (await sql('SELECT provider FROM user_identities WHERE user_id = $1', [ines.id])).map((r) => r.provider);
    await sql("INSERT INTO user_identities (provider, subject, user_id, email) VALUES ('apple', $1, $2, $3)", [randomUUID(), ines.id, `ines@${domain}`]);
    expect((await mcpStatus(llave))).toBe(200);
    expect(await google(`ines@${domain}`, domain)).toBe(ines.id);
    expect([await logs(`ines@${domain}`), await mcpStatus(llave), await uses()]).toEqual([401, 401, ['google']]);
    await fails(ines, 401, '/bootstrap');
  });
});
