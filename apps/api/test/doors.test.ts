/**
 * CH125 Las puertas que quedan abiertas cuando alguien sale, lo sacan, lo expulsan o lo suspenden: enlaces, hilos, llamadas, agentes,
 * integraciones, tareas (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md, «Privacidad»). Necesita el API (API_URL) con CALLS_PROVIDER=fake, su worker y
 * fake-s3; lo de gg, fake-voice (FAKE_VOICE_URL); y lo que mira la base, DATABASE_URL local.
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommunityDTO } from '@tiecoms/contracts';
import { API, boot, call, chat, colleague, fails, group, live, localDb, mail, messages, ok, phone, run, send, settled, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, elsa: Actor, otto: Actor, com: string;
const pool = localDb ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
afterAll(async () => { await pool?.end(); });
const sql = async (q: string, p: unknown[] = []) => (await pool!.query(q, p)).rows;
const FAKE_AI = process.env.FAKE_VOICE_URL, device = () => ({ deviceId: randomUUID(), name: 'vitest', platform: 'web' });

const ids = (people: Actor[]) => people.map((p) => p.id).sort();
const tail = (url: string) => url.split(/[/=]/).pop()!;
const texts = async (a: Actor, conv: string) => (await messages(a, conv)).filter((m) => m.kind !== 'system').map((m) => m.body);
const people = async (a: Actor, conv: string) => [...(await chat(a, conv))!.memberIds].sort();
const add = (a: Actor, conv: string, id: string, history = 'all', status = 200) => ok(a, `/conversations/${conv}/members`, { userIds: [id], history }, 'POST', status);
/** Sacar a alguien; y si es quien llama, salir. */
const out = (a: Actor, conv: string, who: Actor) => ok(a, `/conversations/${conv}/members/${who.id}`, undefined, 'DELETE');
const expel = (a: Actor, who: Actor, id: string) => ok(a, `/communities/${id}/members/${who.id}`, undefined, 'DELETE');
const role = (who: Actor, r: string) => ok(ana, `/organizations/${ana.orgId}/members/${who.id}/role`, { role: r }, 'PUT');
const suspend = (who: Actor) => ok(ana, `/organizations/${ana.orgId}/members/${who.id}/suspend`, {});
const reactivate = async (who: Actor) => {
  await ok(ana, `/organizations/${ana.orgId}/members/${who.id}/reactivate`, {});
  who.token = (await call('/auth/login', { body: { email: mail(who.name), password: 'clave-segura-123', device: device() } })).json.accessToken;
};
const derive = async (a: Actor, conv: string, messageId: string, kind = 'same'): Promise<string> => (await ok(a, `/conversations/${conv}/derive`, { messageId, kind, name: 'Aparte' })).id;
/** Una comunidad donde cada quien puede crear grupos, con sus grupos por nombre. */
async function comu(owner: Actor, members: Actor[], groups: { name: string; access: string }[] = []): Promise<Record<string, string> & { id: string }> {
  const c = await ok(owner, '/communities', { name: 'Gremio', memberIds: ids(members), groups });
  await ok(owner, `/communities/${c.id}`, { membersCreate: true }, 'PATCH');
  return { id: c.id, ...Object.fromEntries(groups.map((g, i) => [g.name, c.conversationIds[i]])) };
}
const comGroup = async (a: Actor, name: string, access: string, members: Actor[], id = com): Promise<string> =>
  (await ok(a, `/communities/${id}/groups`, { name, access, memberIds: ids(members) })).conversationId;
const open = (a: Actor, conv: string, access: string, id: string) => ok(a, `/communities/${id}/groups/${conv}`, { access }, 'PATCH');
/** Un grupo con un cliente: su propio espacio, fuera de las comunidades. */
const client = (a: Actor, name: string, members: Actor[] = []) =>
  ok<{ workspaceId: string; conversationId: string; inviteUrl: string }>(a, '/groups', { name, target: { kind: 'company', companyName: `Cliente ${name}` }, memberIds: ids(members), shareLink: true });
const enter = (a: Actor, token: string) => ok(a, `/invitations/${token}/accept`, {});
const dead = async (a: Actor, token: string) => expect((await fails(a, 409, `/invitations/${token}/accept`, {})).error.details).toMatchObject({ reason: 'invite_dead' });
const valid = async (token: string) => (await call(`/invitations/${token}`)).json.valid;
const task = async (a: Actor, conv: string, title: string, extra: object = {}): Promise<string> => { const t = await ok(a, `/conversations/${conv}/issues`, { title, ...extra }); return t.id ?? t.issue.id; };
const join = (name: string, orgInviteToken: string) => call('/auth/signup', { body: { name, orgInviteToken, email: mail(name), password: 'clave-segura-123', device: device() } });

beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani, elsa] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani'), await colleague(ana, 'Elsa')];
  otto = await signup('Otto');
  com = (await comu(ana, [beto, caro, dani, elsa])).id;
});

describe('enlaces', () => {
  it('valen mientras quien los hizo pueda hacerlos hoy: la suspensión los apaga, y al reactivar vuelven', async () => {
    const lia = await colleague(ana, 'Lia'), g = await client(lia, 'Obra', [caro]);
    const body = { role: 'member', conversationIds: [g.conversationId], history: 'all', multiUse: true };
    const space = (await ok(lia, `/workspaces/${g.workspaceId}/invitations`, body)).token, org = (await ok(lia, `/organizations/${ana.orgId}/invitations`, body)).token;
    const alive = async () => [await valid(space), await valid(org), (await call(`/org-invitations/${org}`)).json.valid];
    expect(await alive()).toEqual([true, true, true]);
    await suspend(lia);
    expect(await alive()).toEqual([false, false, false]);
    await dead(otto, space);
    await dead(otto, org);
    expect((await join('Uma', org)).status).toBe(409);
    // A quien ya está, su enlace de siempre le sigue abriendo el chat.
    expect((await enter(caro, space)).conversationIds).toEqual([g.conversationId]);
    await reactivate(lia);
    expect(await alive()).toEqual([true, true, true]);
    await enter(otto, space);
  });

  it('el que nombra administradores, mientras quien lo hizo los pueda nombrar', async () => {
    const gil = await colleague(ana, 'Gil');
    await role(gil, 'admin');
    const link = (await ok(gil, `/organizations/${ana.orgId}/invitations`, { role: 'admin', multiUse: true })).token;
    expect(await valid(link)).toBe(true);
    await role(gil, 'member');
    expect(await valid(link)).toBe(false);
    expect((await join('Vera', link)).status).toBe(409);
  });

  it('quien se fue por su cuenta y todavía dirige el espacio responde por los suyos; a quien sacaron, no', async () => {
    const g = await client(beto, 'Puente', [caro, dani]);
    const suyo = (await ok(caro, `/workspaces/${g.workspaceId}/invitations`, { role: 'member', conversationIds: [g.conversationId], multiUse: true })).token;
    await out(beto, g.conversationId, caro);
    await dead(otto, suyo);
    await out(beto, g.conversationId, beto);
    await enter(otto, tail(g.inviteUrl));
  });

  it.skipIf(!localDb)('al reenviar por correo, si quien invitó ya no puede responde quien reenvía; y si tampoco puede, no se manda', async () => {
    const noa = await colleague(ana, 'Noa'), g = await client(ana, 'Vivero', [noa, elsa]), S = `/workspaces/${g.workspaceId}`;
    const solo = (await ok(noa, '/groups', { name: 'Reservado', target: { kind: 'workspace', workspaceId: g.workspaceId }, memberIds: [] })).conversationId;
    const invite = (a: Actor, name: string, conv: string) => ok(a, `${S}/invitations`, { role: 'member', conversationIds: [conv], email: mail(name), history: 'all' });
    const resend = async (id: string, status = 200) => {
      await sql('UPDATE invitations SET email_sent_at = NULL WHERE id = $1', [id]);
      return ok(ana, `${S}/invitations/${id}/resend`, {}, 'POST', status);
    };
    const [zoe, yan] = [await signup('Zoe'), await signup('Yan')], a = await invite(noa, 'Zoe', g.conversationId), b = await invite(noa, 'Yan', solo);
    const since = (await ok(ana, `${S}/invitations`)).invitations.find((i: any) => i.id === a.id).createdAt;
    await suspend(noa);
    const again = await resend(a.id);
    expect((await call(`/invitations/${again.token}`)).json).toMatchObject({ valid: true, invitedByName: 'Ana' });
    // La fecha que se muestra sigue siendo la de cuando la invitaron.
    expect((await ok(ana, `${S}/invitations`)).invitations.find((i: any) => i.id === a.id).createdAt).toBe(since);
    await enter(zoe, again.token);
    expect((await resend(b.id, 409)).error.details).toMatchObject({ reason: 'resend_dead' });
    // Sacó a alguien y le reenvía su propia invitación: es volver a invitar.
    const c = await invite(ana, 'Yan', g.conversationId);
    await ok(ana, `${S}/invitations`, { role: 'member', conversationIds: [g.conversationId], multiUse: true, history: 'all' }).then((l) => enter(yan, l.token));
    await out(ana, g.conversationId, yan);
    await dead(yan, c.token);
    await enter(yan, (await resend(c.id)).token);
    expect(await people(ana, g.conversationId)).toContain(yan.id);
  });

  it.skipIf(!localDb)('uno que hoy no abre ningún grupo no mete a la empresa a quien se registra con el correo de ella', async () => {
    const jefa = await signup('Jefa'), rut = await colleague(jefa, 'Rut'), domain = `acme${run}.co`, link = tail((await client(rut, 'Planta')).inviteUrl);
    await sql("INSERT INTO org_domains (org_id, domain, status, token, verified_at) VALUES ($1,$2,'dns',$3,now())", [jefa.orgId, domain, randomUUID()]);
    await sql("UPDATE organizations SET join_policy = 'invite' WHERE id = $1", [jefa.orgId]);
    const confirm = async (who: string) => {
      const token = randomUUID().replaceAll('-', '');
      await sql("INSERT INTO signup_confirmations (email, name, password_hash, org_name, token_hash, expires_at, next_path) VALUES ($1,$2,'x','Otra',$3, now() + interval '1 hour', $4)",
        [`${who}@${domain}`, who, createHash('sha256').update(token).digest(), `/invite/${link}`]);
      return call('/auth/signup/confirm', { body: { token, device: device(), password: 'clave-segura-123' } });
    };
    expect((await confirm('uno')).json.user?.primaryOrgId).toBe(jefa.orgId);
    await ok(jefa, `/organizations/${jefa.orgId}/members/${rut.id}/suspend`, {});
    expect((await confirm('dos')).json.error?.code).toBe('domain_claimed');
  });

  it('a un hilo de un grupo cerrado solo entra quien está en el grupo, y abrirlo no da permiso para invitar', async () => {
    const h = await comGroup(beto, 'Denuncias', 'hidden', [ana, caro]), m = await send(beto, h, 'Tema delicado');
    const [suyo, deAna] = [await derive(caro, h, m.id), await derive(ana, h, m.id)];
    expect((await add(caro, suyo, dani.id, 'all', 403)).error.details).toMatchObject({ reason: 'thread_outsider' });
    // Ana administra la comunidad, pero el grupo lo lleva Beto.
    await fails(ana, 403, `/workspaces/${com}/invitations`, { role: 'member', conversationIds: [deAna], multiUse: true });
    await add(beto, h, dani.id);
    await add(caro, suyo, dani.id);
    // En los grupos de siempre, un hilo puede sumar a alguien que no está en el grupo.
    const g = await group(beto, 'Taller', [caro]), t = await derive(caro, g, (await send(beto, g, 'Tema')).id);
    await group(beto, 'Bodega', [elsa]);
    await add(caro, t, elsa.id);
  });

  it('crear en una comunidad un grupo con invitación, sin poder invitar, no deja nada a medias', async () => {
    const make = { name: 'A medias', target: { kind: 'workspace', workspaceId: com }, memberIds: [] };
    await fails(beto, 403, '/groups', { ...make, shareLink: true });
    await fails(beto, 403, '/groups', { ...make, inviteEmails: [mail('Nadie')] });
    expect((await boot(beto)).conversations.map((c) => c.name)).not.toContain('A medias');
  });
});

describe('a quien sacan', () => {
  it('no vuelve por su cuenta: ni saliendo y entrando a la comunidad, ni con un enlace que nombre otro grupo, ni al abrirse el grupo', async () => {
    const c = await comu(ana, [beto, caro], [{ name: 'Todos', access: 'everyone' }, { name: 'Libre', access: 'open' }, { name: 'Otro', access: 'open' }]), G = `/communities/${c.id}`;
    const link = tail((await ok(ana, `${G}/invite`, {})).url), otro = (await ok(ana, `/organizations/${ana.orgId}/invitations`, { role: 'member', conversationIds: [c.Otro], multiUse: true })).token;
    const cerrado = await comGroup(ana, 'Cerrado', 'private', [beto, caro], c.id);
    await ok(beto, `${G}/groups/${c.Libre}/join`, {});
    for (const g of [c.Todos!, c.Libre!, cerrado]) await out(ana, g, beto);
    const locked = async () => {
      expect(await chat(beto, c.Todos!)).toBeUndefined();
      expect((await fails(beto, 403, `${G}/groups/${c.Libre}/join`, {})).error.details).toMatchObject({ reason: 'kicked' });
    };
    await enter(beto, otro);
    await locked();
    await expel(beto, beto, c.id);
    await enter(beto, link);
    await locked();
    await open(ana, cerrado, 'open', c.id);
    expect((await fails(beto, 403, `${G}/groups/${cerrado}/join`, {})).error.details).toMatchObject({ reason: 'kicked' });
    // El que pasa a ser de todos sí tiene a todos: lo decide quien lo lleva.
    await open(ana, cerrado, 'everyone', c.id);
    expect(await people(ana, cerrado)).toEqual(ids([ana, beto, caro]));
    // Quien sale sin que nadie lo saque vuelve como si nada.
    await expel(caro, caro, c.id);
    await enter(caro, link);
    expect(await chat(caro, c.Todos!)).toBeDefined();
  });

  it('de toda la comunidad, y luego vuelven a invitar, está en los grupos de todos menos en los que ya le habían cerrado', async () => {
    const c = await comu(ana, [beto, caro], [{ name: 'Todos', access: 'everyone' }, { name: 'Noticias', access: 'everyone' }]);
    await out(ana, c.Noticias!, beto);
    await expel(ana, beto, c.id);
    await ok(ana, `/communities/${c.id}/members`, { userIds: [beto.id] });
    expect(await chat(beto, c.Todos!)).toBeDefined();
    expect(await chat(beto, c.Noticias!)).toBeUndefined();
  });

  it('sale también de los hilos, a cualquier nivel; el que abrió queda en manos de quien sigue', async () => {
    const g = await group(beto, 'Comité', [caro, elsa]), m = await send(beto, g, 'Tema');
    const uno = await derive(beto, g, m.id), dos = await derive(caro, uno, (await send(elsa, uno, 'Otra cosa')).id), suyo = await derive(elsa, g, m.id);
    const aparte = (await ok(beto, `/conversations/${g}/side`, { messageId: m.id, userIds: [elsa.id] })).id;
    await out(beto, g, elsa);
    for (const id of [uno, dos, suyo]) await fails(elsa, 404, `/conversations/${id}/messages`);
    expect((await chat(beto, suyo))!.adminIds).toEqual([beto.id]);
    // Un chat aparte es otra conversación, y quien sale por su cuenta decide qué más deja.
    await messages(elsa, aparte);
    await out(caro, g, caro);
    await messages(caro, uno);
  });

  it('«Con quien dirige» no lo vuelve a meter, y su conexión abierta tampoco', async () => {
    const h = await comGroup(beto, 'Quejas', 'hidden', [caro, elsa]), m = await send(elsa, h, 'Me quiero ir');
    await out(beto, h, elsa);
    const l = await live(elsa), t = await derive(caro, h, m.id, 'directive');
    expect(await people(beto, t)).toEqual(ids([beto, caro]));
    // Un aviso de entrar que ya no va: se mira el acceso al entregarlo.
    if (localDb) await sql("INSERT INTO outbox (topic, payload) VALUES ('rooms.join', $1)", [JSON.stringify({ conversationId: t, userIds: [elsa.id] })]);
    await settled();
    await send(caro, t, 'Lo hablamos aquí');
    await settled();
    await fails(elsa, 404, `/conversations/${t}/messages`);
    expect(JSON.stringify(l.events)).not.toContain(t);
    l.close();
  });

  it('sale de la llamada, y se apaga su enlace de invitado con quien entró por él; quien está invitado a la llamada sigue', async () => {
    const g = await group(beto, 'Turno', [caro, elsa]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    await ok(caro, `/calls/${id}/join`, {});
    const link = (await ok(caro, `/calls/${id}/link`, {})).token, guest = (await call(`/call-links/${link}/join`, { body: { name: 'Visita' } })).json;
    await ok(beto, `/calls/${id}/invite`, { userIds: [dani.id] });
    await ok(dani, `/calls/${id}/join`, {});
    const l = await live(caro);
    await out(beto, g, caro);
    // La app cuelga con este código.
    expect((await fails(caro, 409, `/calls/${id}/heartbeat`, {})).error.code).toBe('not_in_call');
    await fails(caro, 404, `/calls/${id}/join`, {});
    expect((await call(`/call-links/${link}/join`, { body: { name: 'Otra visita' } })).status).toBe(410);
    expect((await call(`/call-guests/${guest.guestId}/heartbeat`, { body: { secret: guest.secret } })).json.error?.code).toBe('not_in_call');
    await settled();
    l.events.length = 0;
    await ok(elsa, `/calls/${id}/join`, {});
    await settled();
    expect(l.events.filter((e: any) => e.type === 'call.updated')).toEqual([]);
    l.close();
    await ok(dani, `/calls/${id}/heartbeat`, {});
    const now = (await ok(beto, `/conversations/${g}/call`)).call;
    expect([...now.activeUserIds].sort()).toEqual(ids([beto, dani, elsa]));
    expect(now.guests ?? []).toEqual([]);
  });

  it('la clave de una integración que tenía deja de servir y el bot se queda; el enlace público de un archivo muere con su acceso', async () => {
    const ping = async (token: string) => (await fetch(`${API}/api/integration/v1/me`, { headers: { authorization: `Bearer ${token}` } })).status;
    const build = async (conv: string) => {
      const up = await fetch(`${API}/api/v1/conversations/${conv}/attachments`, {
        method: 'POST', body: 'El plan', headers: { authorization: `Bearer ${elsa.token}`, 'content-type': 'application/octet-stream', 'x-file-name': 'plan.txt', 'x-file-type': 'text/plain' } });
      const file = ((await up.json()) as any).id;
      await send(elsa, conv, 'Aquí está', { attachmentIds: [file] });
      const ig = await ok(caro, `/conversations/${conv}/integrations`, { name: 'Mesa' }), link = tail((await ok(caro, `/attachments/${file}/link`, {})).url);
      const works = async () => [await ping(ig.token), (await call(`/file-links/${link}`)).status];
      expect(await works()).toEqual([200, 200]);
      return { id: ig.integration.id as string, works };
    };
    const h = await comGroup(beto, 'Soporte', 'private', [caro, elsa]);
    await ok(beto, `/conversations/${h}/members/${caro.id}/admin`, { admin: true }, 'PUT');
    const a = await build(h);
    await out(beto, h, caro);
    expect(await a.works()).toEqual([401, 404]);
    expect((await ok(beto, `/conversations/${h}/integrations`)).integrations.map((i: any) => i.id)).toEqual([a.id]);
    expect(await ping((await ok(beto, `/integrations/${a.id}/rotate`, {})).token)).toBe(200);
    // En los grupos de siempre, lo mismo.
    const { workspaceId } = await client(caro, 'Alertas', [beto, elsa]);
    const g = (await ok(beto, '/groups', { name: 'Turnos', target: { kind: 'workspace', workspaceId }, memberIds: ids([caro, elsa]) })).conversationId, b = await build(g);
    await out(beto, g, caro);
    expect(await b.works()).toEqual([401, 404]);
  });

  it('de la comunidad: deja de ver las tareas restringidas de sus chats, sin que se borre nada', async () => {
    const c = await comu(ana, [beto, elsa]), h = await comGroup(beto, 'Nómina', 'private', [elsa], c.id), l = await live(elsa);
    const t = await ok(beto, `/conversations/${h}/issues`, { title: 'Liquidación', visibility: 'private', assigneeIds: [elsa.id] }), id = t.id ?? t.issue.id;
    await ok(elsa, `/issues/${id}`);
    await expel(ana, elsa, c.id);
    await l.wait((e) => e.type === 'issue.hidden' && e.issueId === id);
    await settled();
    l.events.length = 0;
    await fails(elsa, 404, `/issues/${id}`);
    expect(JSON.stringify(await ok(elsa, '/issues'))).not.toContain(id);
    await ok(beto, `/issues/${id}`, { title: 'Liquidación de Elsa' }, 'PATCH');
    await settled();
    expect(JSON.stringify(l.events)).not.toContain('Liquidación de Elsa');
    l.close();
    // Vuelve a la comunidad y no al grupo, y la tarea es de allá: la ve otra vez cuando la suman al grupo.
    await ok(ana, `/communities/${c.id}/members`, { userIds: [elsa.id] });
    await fails(elsa, 404, `/issues/${id}`);
    await add(beto, h, elsa.id);
    expect(JSON.stringify(await ok(elsa, `/issues/${id}`))).toContain('Liquidación de Elsa');
  });

  it('el agente sale del grupo cerrado cuando le saca la llave alguien de afuera, y con la expulsión de quien lo maneja', async () => {
    const pia = await colleague(ana, 'Pia'), c = await comu(ana, [beto, pia], [{ name: 'Libre', access: 'open' }]), O = `/organizations/${ana.orgId}/agents`;
    await role(pia, 'admin');
    const bot = await ok(pia, O, { name: `vigia ${run}` }), h = await comGroup(beto, 'Dirección', 'hidden', [pia], c.id);
    const inside = async (conv = h) => (await people(conv === h ? beto : ana, conv)).includes(bot.agentId);
    const reads = async (token: string) => (await (await fetch(`${API}/api/mcp`, {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_messages', arguments: { chat: h } } }),
    })).text()).includes('La cifra es 900');
    // A la comunidad lo suma quien la administra; al grupo oculto, quien lo lleva.
    await add(ana, c.Libre!, bot.agentId);
    await add(beto, h, bot.agentId);
    await send(beto, h, 'La cifra es 900');
    // Pia está en el grupo: su llave nueva no cambia nada.
    expect(await reads((await ok(pia, `${O}/${bot.agentId}/token`, {})).token)).toBe(true);
    // Ana es dueña de la empresa y administra la comunidad, pero no está en el grupo.
    expect(await reads((await ok(ana, `${O}/${bot.agentId}/token`, {})).token)).toBe(false);
    expect([await inside(), await inside(c.Libre)]).toEqual([false, true]);
    // Quienes lo llevan se enteran, porque deja de contestar ahí.
    expect((await messages(beto, h)).at(-1)!.body).toMatch(/^vigia .* salió del chat/);
    await add(beto, h, bot.agentId);
    const key = (await ok(pia, `${O}/${bot.agentId}/token`, {})).token;
    await expel(ana, pia, c.id);
    expect([await inside(), await reads(key)]).toEqual([false, false]);
  });
});

describe('lo que dejó o vuelve por otro lado', () => {
  const patch = (a: Actor, id: string, body: object) => ok(a, `/issues/${id}`, body, 'PATCH');

  it('la clave y el agente que dejó en un hilo del que ya se había ido se cierran cuando la sacan del grupo', async () => {
    const nora = await colleague(ana, 'Nora'), O = `/organizations/${ana.orgId}/agents`, g = await group(beto, 'Bodega', [nora, caro]);
    await role(nora, 'admin');
    const hilo = await derive(nora, g, (await send(beto, g, 'Inventario')).id);
    const ig = await ok(nora, `/conversations/${hilo}/integrations`, { name: 'Báscula' }), bot = await ok(nora, O, { name: `balanza ${run}` });
    const ping = async () => (await fetch(`${API}/api/integration/v1/me`, { headers: { authorization: `Bearer ${ig.token}` } })).status;
    await add(nora, hilo, bot.agentId);
    await ok(nora, `/conversations/${hilo}/members/${caro.id}/admin`, { admin: true }, 'PUT');
    // Mientras administre la empresa supervisa ese hilo, y su agente podría seguir en él.
    await role(nora, 'member');
    await out(nora, hilo, nora);
    expect([await ping(), (await people(caro, hilo)).includes(bot.agentId)]).toEqual([200, true]);
    await out(beto, g, nora);
    expect([await ping(), (await people(caro, hilo)).includes(bot.agentId)]).toEqual([401, false]);
  });

  it('una tarea restringida no vuelve a ella porque cambie de chat o de visibilidad; si se la asignan otra vez, sí', async () => {
    const g = await group(beto, 'Tesorería', [caro, elsa]), otro = await group(beto, 'Cierre', [caro]);
    const suya = await task(beto, g, 'Pago a proveedores', { visibility: 'private', assigneeIds: [elsa.id] }), abierta = await task(beto, g, 'Conciliación', { assigneeIds: [elsa.id] });
    const suelta = await task(beto, g, 'Anticipos', { visibility: 'private', assigneeIds: [elsa.id] });
    await ok(elsa, `/issues/${suya}`);
    await out(beto, g, elsa);
    await patch(beto, abierta, { visibility: 'private' });
    await patch(beto, suya, { conversationId: otro });
    for (const id of [suya, abierta, suelta]) await fails(elsa, 404, `/issues/${id}`);
    expect((await ok(beto, `/issues/${suelta}`)).issue.viewerIds).not.toContain(elsa.id);
    // Nombrarla es dársela de nuevo: en el chat de siempre y en el nuevo.
    for (const id of [suelta, suya]) {
      await patch(beto, id, { assigneeIds: [elsa.id] });
      await ok(elsa, `/issues/${id}`);
    }
    // Otro cambio cualquiera no se la da ni se la quita.
    await patch(beto, abierta, { title: 'Conciliación de marzo' });
    await patch(beto, suelta, { title: 'Anticipos de marzo' });
    await fails(elsa, 404, `/issues/${abierta}`);
    await ok(elsa, `/issues/${suelta}`);
  });

  it.skipIf(!localDb)('la ficha de un grupo de WhatsApp no le muestra las tareas de un chat del que la sacaron', async () => {
    const g = await group(beto, 'Rutas', [elsa]), jid = `120363${Date.now()}@g.us`, id = await task(elsa, g, `Rutas de abril ${run}`);
    const [{ id: account }] = await sql(
      "INSERT INTO wa_accounts (user_id, label, kind, status, privacy_synced_at, lease_owner, lease_until) VALUES ($1,'Personal','personal','connected',now(),'prueba',now() + interval '1 hour') RETURNING id", [elsa.id]);
    await sql("INSERT INTO wa_chats (account_id, jid, name, is_group, wa_locked, members) VALUES ($1,$2,'Ruta',true,false,'[]')", [account, jid]);
    await sql('UPDATE issues SET wa_account_id = $2, wa_chat_jid = $3 WHERE id = $1', [id, account, jid]);
    const mia = (await ok(elsa, '/issues', { title: `Llamar al transportador ${run}`, wa: { accountId: account, jid } }));
    const shown = async () => (await ok(elsa, `/whatsapp/chats/${account}/${encodeURIComponent(jid)}/companies`)).tasks.map((t: any) => t.id).sort();
    const own = mia.id ?? mia.issue.id;
    expect(await shown()).toEqual([id, own].sort());
    await out(beto, g, elsa);
    expect(await shown()).toEqual([own]);
  });

  it('no vuelve a la llamada como invitada con el enlace que otra persona pegó en el chat; los invitados de los demás siguen', async () => {
    const g = await group(beto, 'Pedidos', [caro, elsa]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    const link = (await ok(beto, `/calls/${id}/link`, {})).token, enterAs = (name: string, t = link) => call(`/call-links/${t}/join`, { body: { name } });
    const visita = (await enterAs('Visita')).json;
    await send(beto, g, `Entren por aquí: /llamada/${link}`);
    await out(beto, g, elsa);
    expect((await enterAs('No soy Elsa')).status).toBe(410);
    expect((await call(`/call-guests/${visita.guestId}/heartbeat`, { body: { secret: visita.secret } })).status).toBe(200);
    // Quien sigue saca otro enlace.
    expect((await enterAs('Otra visita', (await ok(beto, `/calls/${id}/link`, {})).token)).status).toBe(200);
  });

  it.skipIf(!localDb)('un invitado que estaba entrando cuando se apagó el enlace no queda adentro', async () => {
    const g = await group(beto, 'Portería', [caro]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    const link = (await ok(beto, `/calls/${id}/link`, {})).token, c = await pool!.connect(), guests = async () => (await ok(beto, `/conversations/${g}/call`)).call.guests ?? [];
    const during = async (what: string) => {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE', [g]);
      if (what.includes('call_links')) await c.query(what, [id]);
      const entering = call(`/call-links/${link}/join`, { body: { name: 'Apurada' } });
      await new Promise((r) => setTimeout(r, 600));
      if (!what.includes('call_links')) await c.query(what, [id]);
      await c.query('COMMIT');
      return (await entering).status;
    };
    try {
      expect(await during('UPDATE call_guests SET left_at = now() WHERE call_id = $1')).toBe(410);
      expect(await during('UPDATE call_links SET revoked_at = now() WHERE call_id = $1')).toBe(410);
    } finally { c.release(); }
    expect(await guests()).toEqual([]);
  });

  it.skipIf(!localDb)('colgar mientras sacan a alguien espera su turno, sin trabar a nadie', async () => {
    const g = await group(beto, 'Rondas', [caro]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id, c = await pool!.connect();
    await ok(caro, `/calls/${id}/join`, {});
    try {
      await c.query('BEGIN');
      await c.query('SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE', [g]);
      const leaving = call(`/calls/${id}/leave`, { token: caro.token, body: {} });
      await new Promise((r) => setTimeout(r, 400));
      // Quien saca toma el chat y después a quien está en la llamada: si colgar lo tuviera tomado, esto no pasaría.
      await c.query("SET LOCAL lock_timeout = '500ms'");
      await c.query('SELECT 1 FROM call_participants WHERE call_id = $1 FOR UPDATE', [id]);
      await c.query('COMMIT');
      expect((await leaving).status).toBe(200);
    } finally { await c.query('ROLLBACK').catch(() => {}); c.release(); }
  });
});

describe('lo que sale solo, más tarde', () => {
  it.skipIf(!localDb)('al tercero que se le vence el plazo se le cierra también la llamada, con el enlace de invitado; con un plazo nuevo vuelve', async () => {
    const { expireGuests } = await import('../src/modules/leaving.ts');
    const g = await client(ana, 'Plazo', [beto]), chat = g.conversationId, ivo = await signup('Ivo');
    const until = (days: number) => ok(ana, `/workspaces/${g.workspaceId}/invitations`, { role: 'guest', conversationIds: [chat], accessUntil: new Date(Date.now() + days * 864e5).toISOString() });
    await enter(ivo, (await until(1)).token);
    const id = (await ok(ivo, `/conversations/${chat}/call`, { kind: 'audio' })).call.id, link = (await ok(ivo, `/calls/${id}/link`, {})).token;
    // Entre empresas cada una tiene su llamada: a los demás hay que agregarlos.
    await ok(ivo, `/calls/${id}/invite`, { userIds: [beto.id] });
    await ok(beto, `/calls/${id}/join`, {});
    await sql("UPDATE workspace_memberships SET expires_at = now() - interval '1 minute' WHERE workspace_id = $1 AND user_id = $2", [g.workspaceId, ivo.id]);
    await expireGuests();
    expect((await fails(ivo, 409, `/calls/${id}/heartbeat`, {})).error.code).toBe('not_in_call');
    expect((await call(`/call-links/${link}/join`, { body: { name: 'Visita' } })).status).toBe(410);
    expect((await ok(beto, `/conversations/${chat}/call`)).call.activeUserIds).toEqual([beto.id]);
    expect(await people(beto, chat)).toEqual(ids([ana, beto]));
    await enter(ivo, (await until(2)).token);
    expect(await people(beto, chat)).toEqual(ids([ana, beto, ivo]));
  });

  it.skipIf(!localDb)('la tarea vencida solo le avisa a quien todavía la ve', async () => {
    const { pushIssueOverdue } = await import('../src/modules/push.ts');
    const g = await group(beto, 'Vencidas', [caro, elsa]), dueDate = '2026-12-01';
    const both = { assigneeIds: ids([caro, elsa]), dueDate }, tasks = [await task(beto, g, 'Impuesto', both), await task(beto, g, 'Multa', { ...both, visibility: 'private' })];
    for (const p of [caro, elsa]) await phone(p, `vencidas-${p.id}`);
    await out(beto, g, elsa);
    for (const t of tasks) expect([await pushIssueOverdue(t, caro.id, dueDate), await pushIssueOverdue(t, elsa.id, dueDate)]).toEqual([1, 0]);
  });

  it.skipIf(!localDb)('la respuesta de correo programada no sale si quien la escribió ya no está, y el chat lo dice', async () => {
    const { fireDueMailReplies } = await import('../src/modules/mailbox.ts');
    process.env.MAIL_ENABLED = 'true';
    const g = await group(beto, 'Correos', [caro, elsa]);
    await out(beto, g, caro);
    const reply = async (a: Actor) => {
      const [m] = await sql(
        "INSERT INTO shared_emails (conversation_id, shared_by, provider, external_id, direction, from_email, subject, status) VALUES ($1,$2,'google',$3,'in','cliente@example.com','Oferta','scheduled') RETURNING id", [g, a.id, randomUUID()]);
      const [r] = await sql("INSERT INTO mail_replies (email_id, user_id, body, send_at) VALUES ($1,$2,'Aceptamos', now()) RETURNING id", [m!.id, a.id]);
      await fireDueMailReplies();
      await settled();
      return (await sql('SELECT status, error FROM mail_replies WHERE id = $1', [r!.id]))[0];
    };
    expect(await reply(caro)).toEqual({ status: 'failed', error: 'Quien la programó ya no está en este chat' });
    expect((await messages(beto, g)).at(-1)!.body).toContain('ya no está en este chat');
    // Quien sigue ahí llega hasta su buzón, que en esta prueba no existe.
    expect((await reply(elsa))!.error).not.toContain('ya no está');
  });
});

describe('quien entra «desde ahora»', () => {
  const now = (a: Actor, conv: string, who: Actor) => add(a, conv, who.id, 'now');

  it('no recibe en vivo ni al ponerse al día lo que se mueve de antes: una corrección, una reacción, un correo comentado', async () => {
    const g = await group(beto, 'Contratos', [caro]), m = await send(beto, g, 'El tope es 40'), l = await live(elsa);
    const [mail] = localDb ? await sql(
      `INSERT INTO shared_emails (conversation_id, shared_by, provider, external_id, direction, subject, snippet, body_text, message_id) VALUES ($1,$2,'whatsapp',$3,'in','Oferta','El precio es reservado','El precio es reservado',$4) RETURNING id`, [g, beto.id, randomUUID(), m.id]) : [];
    await now(beto, g, elsa);
    await settled();
    l.events.length = 0;
    await ok(beto, `/messages/${m.id}`, { body: 'El tope es 45' }, 'PATCH');
    if (mail) await ok(beto, `/mail/shared/${mail.id}/comments`, { body: 'No la acepten' }, 'POST', 201);
    const nuevo = await send(caro, g, 'Hola, Elsa');
    await settled();
    const suyo = l.events.filter((e: any) => e.conversationId === g) as any[];
    // Que alguien comentó un correo se escribe en el chat como cualquier mensaje; el correo, no le llega.
    expect(suyo.map((e) => e.type)).toEqual(['redacted', ...(mail ? ['message.created', 'redacted'] : []), 'message.created']);
    // El cursor avanza parejo: no le falta ninguno ni tiene que volver a pedirlos.
    expect(suyo.map((e) => e.eventSeq)).toEqual(suyo.map((_, i) => suyo[0].eventSeq + i));
    await ok(caro, `/messages/${nuevo.id}`, { body: 'Hola, Elsa. Bienvenida' }, 'PATCH');
    await settled();
    expect((l.events.at(-1) as any).message.body).toBe('Hola, Elsa. Bienvenida');
    l.close();
    const all = JSON.stringify(await ok(elsa, `/conversations/${g}/events?after=0&limit=200`));
    for (const old of ['El tope es', 'El precio es']) expect(all).not.toContain(old);
    expect(all).toContain('Bienvenida');
    expect(JSON.stringify(await ok(caro, `/conversations/${g}/events?after=0&limit=200`))).toContain('El tope es 45');
  });

  it('no ve las llamadas de antes, ni entre empresas, donde no dejan mensaje; a la que está en curso sí puede entrar', async () => {
    const { workspaceId, conversationId: g, inviteUrl } = await client(beto, 'Junta', [caro]), calls = async (a: Actor) => (await ok(a, '/calls?limit=50')).calls.filter((x: any) => x.call.conversationId === g).map((x: any) => x.call.id);
    await enter(otto, tail(inviteUrl));
    const talk = async () => { const id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id as string; await ok(caro, `/calls/${id}/join`, {}); return id; };
    const hang = async (id: string) => { for (const a of [beto, caro]) await ok(a, `/calls/${id}/leave`, {}); };
    const antes = await talk();
    await hang(antes);
    await now(beto, g, elsa);
    expect([await calls(caro), await calls(elsa)]).toEqual([[antes], []]);
    await fails(elsa, 404, `/calls/${antes}/transcript`);
    const curso = await talk();
    await ok(elsa, `/calls/${curso}/join`, {});
    await ok(elsa, `/calls/${curso}/leave`, {});
    await hang(curso);
    const luego = await talk();
    await hang(luego);
    expect((await calls(elsa)).sort()).toEqual([curso, luego].sort());
    // En un grupo de una sola empresa la llamada deja mensaje; lo que avisó en vivo tampoco le llega después.
    const h = await group(beto, 'Turnos de noche', [caro]), vieja = (await ok(beto, `/conversations/${h}/call`, { kind: 'audio' })).call.id;
    await ok(beto, `/calls/${vieja}/leave`, {});
    await now(beto, h, elsa);
    expect(JSON.stringify(await ok(elsa, `/conversations/${h}/events?after=0&limit=200`))).not.toContain(vieja);
    expect(JSON.stringify(await ok(caro, `/conversations/${h}/events?after=0&limit=200`))).toContain(vieja);
    expect(workspaceId).toBeTruthy();
  });

  it('y a quien sacan en plena llamada le queda en su historial cuando termina, sin quién entró después', async () => {
    const g = await group(beto, 'Despachos', [caro, elsa]), id = (await ok(beto, `/conversations/${g}/call`, { kind: 'audio' })).call.id;
    await ok(elsa, `/calls/${id}/join`, {});
    await out(beto, g, elsa);
    await ok(caro, `/calls/${id}/join`, {});
    const de = async (a: Actor) => (await ok(a, '/calls?limit=50')).calls.find((x: any) => x.call.id === id);
    // Mientras sigue en curso no le aparece.
    expect(await de(elsa)).toBeUndefined();
    for (const a of [beto, caro]) await ok(a, `/calls/${id}/leave`, {});
    const suya = await de(elsa), viva = await de(beto);
    expect([suya.call.activeUserIds, !!suya.call.endedAt, [...suya.participantIds].sort(), suya.durationSec >= 0]).toEqual([[], true, ids([beto, elsa]), true]);
    expect(JSON.stringify(suya)).not.toContain(caro.id);
    expect([...viva.participantIds].sort()).toEqual(ids([beto, caro, elsa]));
  });
});

describe('lo que pasó antes', () => {
  it('lo escrito mientras un grupo estuvo cerrado queda para quienes ya estaban', async () => {
    const c = await comu(beto, [caro, dani, elsa]), h = await comGroup(beto, 'Semillero', 'private', [caro], c.id);
    await send(beto, h, 'De puertas adentro');
    await open(beto, h, 'open', c.id);
    await send(beto, h, 'Ya es de todos');
    await ok(dani, `/communities/${c.id}/groups/${h}/join`, {});
    expect(await texts(dani, h)).toEqual(['Ya es de todos']);
    expect(await texts(caro, h)).toEqual(['De puertas adentro', 'Ya es de todos']);
    // Igual para quienes entran porque pasa a ser de todos.
    await open(beto, h, 'everyone', c.id);
    expect(await texts(elsa, h)).toEqual(['Ya es de todos']);
  });

  it.skipIf(!FAKE_AI)('gg, su panel y el resumen sugerido no cuentan más de lo que puede leer quien pregunta', async () => {
    const secret = `Antes ${run}`, asks = `y ahora qué ${run}`, sent = async () => JSON.stringify(await (await fetch(`${FAKE_AI}/sent`)).json());
    const h = await comGroup(beto, 'Ajustes', 'private', [caro]), m = await send(beto, h, 'Un tema');
    await send(beto, h, secret);
    const aparte = (await ok(beto, `/conversations/${h}/side`, { messageId: m.id, userIds: [caro.id] })).id;
    await send(caro, aparte, secret);
    await add(beto, h, dani.id, 'now');
    await add(beto, aparte, dani.id, 'now');
    await ok(dani, '/assistant/consent', { on: true });
    await send(dani, h, `@gg ${asks}`);
    for (let i = 0; i < 60 && !(await sent()).includes(asks); i++) await new Promise((r) => setTimeout(r, 250));
    await ok(dani, '/gg/side/open', { source: `c:${h}` });
    const seen = await sent();
    expect(seen).toContain(asks);
    expect(seen).not.toContain(secret);
    expect(JSON.stringify(await ok(dani, `/conversations/${aparte}/return/suggest`, {}))).not.toContain(secret);
  });

  it.skipIf(!localDb)('la migración llena quién sacó a quienes salieron antes de esta versión', async () => {
    const g = await group(beto, 'Archivo', [caro, dani, elsa]);
    await out(beto, g, caro);
    await out(elsa, g, elsa);
    // Lo sacaron, volvió y se fue solo: cuenta lo último.
    await out(beto, g, dani);
    await add(beto, g, dani.id);
    await out(dani, g, dani);
    // Como lo dejaba el API de antes: sin quién, y con la salida a la misma hora que su renglón de auditoría.
    await sql(`UPDATE conversation_memberships m SET removed_by = NULL, removed_at = COALESCE((SELECT max(a.created_at) FROM audit_events a
      WHERE a.target_id = m.conversation_id AND a.meta->>'targetId' = m.user_id::text AND a.action = 'conversation.member_removed'), m.removed_at) WHERE m.conversation_id = $1`, [g]);
    await sql(/UPDATE conversation_memberships m SET removed_by[\s\S]*?;/.exec(readFileSync(new URL('../migrations/137_social.sql', import.meta.url), 'utf8'))![0]);
    const rows = await sql('SELECT user_id, removed_by FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NOT NULL', [g]);
    expect(Object.fromEntries(rows.map((r) => [r.user_id, r.removed_by]))).toEqual({ [caro.id]: beto.id, [elsa.id]: elsa.id, [dani.id]: dani.id });
  });
});

describe('lo demás', () => {
  it('abrir el enlace de otro grupo del espacio no le quita a nadie el cargo que ya tenía', async () => {
    const g = await client(ana, 'Faro', [beto]), otro = (await ok(ana, '/groups', { name: 'Faro 2', target: { kind: 'workspace', workspaceId: g.workspaceId }, memberIds: [] })).conversationId;
    const link = async (r: string) => (await ok(ana, `/workspaces/${g.workspaceId}/invitations`, { role: r, conversationIds: [otro], multiUse: true, history: 'all' })).token;
    await enter(otto, await link('admin'));
    const rol = async (a: Actor) => (await boot(a)).workspaces.find((w) => w.id === g.workspaceId)!.myRole;
    expect(await rol(otto)).toBe('admin');
    const plain = await link('member');
    await enter(otto, plain);
    await enter(beto, plain);
    expect([await rol(otto), await rol(beto), await rol(ana)]).toEqual(['admin', 'member', 'lead']);
    await enter(beto, await link('admin'));
    expect(await rol(beto)).toBe('admin');
  });

  it('si se va quien dirige la comunidad, hereda alguien de la empresa que la organiza y, si no queda, quien lleva más tiempo', async () => {
    const iris = await colleague(ana, 'Iris'), juan = await colleague(ana, 'Juan'), c = await comu(iris, []), G = `/communities/${c.id}`;
    await enter(otto, tail((await ok(iris, `${G}/invite`, {})).url));
    await ok(iris, `${G}/members`, { userIds: [juan.id] });
    await suspend(iris);
    expect((await ok<CommunityDTO>(otto, G)).adminIds).toContain(juan.id);
    await ok(juan, '/account', { confirmEmail: mail('Juan'), password: 'clave-segura-123' }, 'DELETE');
    expect(await ok<CommunityDTO>(otto, G)).toMatchObject({ canManage: true });
    if (localDb) expect((await sql("SELECT count(*)::int AS n FROM audit_events WHERE action = 'community.lead_transferred' AND workspace_id = $1", [c.id]))[0].n).toBe(2);
  });

  it('el bot de un grupo cerrado solo lo conoce quien está en él', async () => {
    const h = await comGroup(beto, 'Monitoreo', 'hidden', [caro]), name = `Sirena ${run}`;
    await ok(beto, `/conversations/${h}/integrations`, { name });
    expect(JSON.stringify(await boot(caro))).toContain(name);
    expect(JSON.stringify(await boot(ana))).not.toContain(name);
  });

  it.skipIf(!localDb)('el aviso de «leído» se borra al entregarlo: no queda guardado quién leyó y cuándo', async () => {
    const g = await group(beto, 'Lectura', [caro]), m = await send(beto, g, 'Hola'), l = await live(caro);
    await ok(caro, `/conversations/${g}/read`, { seq: m.seq });
    await l.wait((e) => e.type === 'read.updated');
    await settled();
    l.close();
    expect((await sql("SELECT count(*)::int AS n FROM outbox WHERE payload->'event'->>'type' = 'read.updated' AND payload->'userIds' ? $1", [caro.id]))[0].n).toBe(0);
  });
});
