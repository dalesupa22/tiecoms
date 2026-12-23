/** CH125 Lo que un grupo privado, un alias o un enlace viejo no pueden dejar pasar (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md, «Privacidad»). */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CommunityDTO, MessageDTO } from '@tiecoms/contracts';
import { boot, call, cantSend, chat, colleague, fails, group, live, localDb, mail, message, messages, ok, send, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, eva: Actor, fer: Actor, otto: Actor;
let com: string, avisos: string, charla: string, mascotas: string, privado: string, oculto: string;
const pool = localDb ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
afterAll(async () => { await pool?.end(); });

const get = (a: Actor, id = com) => ok<CommunityDTO>(a, `/communities/${id}`);
const card = async (a: Actor, conversationId: string) => (await get(a)).groups.find((g) => g.conversationId === conversationId);
const texts = async (a: Actor, conv: string) => (await messages(a, conv)).filter((m) => m.kind !== 'system').map((m) => m.body);
const orgLink = (a: Actor, ids: string[], extra: object = {}) => ok<{ token: string }>(a, `/organizations/${a.orgId}/invitations`, { role: 'member', conversationIds: ids, history: 'all', multiUse: true, ...extra });
const accept = (a: Actor, token: string, status = 200) => ok(a, `/invitations/${token}/accept`, {}, 'POST', status);
const kick = (a: Actor, conv: string, who: Actor) => ok(a, `/conversations/${conv}/members/${who.id}`, undefined, 'DELETE');
const alias = async (a: Actor, conv: string, body: string): Promise<MessageDTO> => (await ok(a, `/anon/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body })).message;
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani, eva, fer] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani'), await colleague(ana, 'Eva'), await colleague(ana, 'Fer')];
  otto = await signup('Otto');
  const c = await ok<{ id: string; announcementsId: string; conversationIds: string[] }>(ana, '/communities', {
    name: 'Gremio', joinPolicy: 'org', memberIds: [beto, caro, dani, eva, fer].map((x) => x.id),
    groups: [{ name: 'Charla', access: 'everyone', anon: true }, { name: 'Mascotas', access: 'open' }],
  });
  [com, avisos, charla, mascotas] = [c.id, c.announcementsId, c.conversationIds[0]!, c.conversationIds[1]!];
  await ok(ana, `/communities/${com}`, { membersCreate: true }, 'PATCH');
  // Ana administra la comunidad y es dueña de la empresa, pero no está en ninguno de los dos.
  privado = (await ok(beto, `/communities/${com}/groups`, { name: 'Sindicato', access: 'private', memberIds: [caro.id] })).conversationId;
  oculto = (await ok(beto, `/communities/${com}/groups`, { name: 'Denuncias', access: 'hidden', memberIds: [caro.id] })).conversationId;
  await send(beto, privado, 'Vamos a parar el lunes');
  await send(caro, oculto, 'Tengo pruebas');
});

describe('grupos privados de una comunidad', () => {
  it('la supervisión de la empresa no entra a las comunidades', async () => {
    const seen = await ok(ana, `/organizations/${ana.orgId}/oversight`);
    expect(seen.groups.map((g: any) => g.name)).not.toEqual(expect.arrayContaining(['Sindicato']));
    expect(JSON.stringify(seen)).not.toMatch(/Sindicato|Denuncias|Charla/);
    for (const id of [privado, oculto]) for (const path of ['messages', 'events?after=0', 'pins', 'links']) await fails(ana, 404, `/conversations/${id}/${path}`);
    // Los grupos de siempre se siguen supervisando.
    const obra = await group(beto, 'Obra norte', [caro]);
    expect((await ok(ana, `/organizations/${ana.orgId}/oversight`)).groups.map((g: any) => g.name)).toContain('Obra norte');
    expect((await messages(ana, obra)).length).toBeGreaterThan(0);
  });

  it('administrar la comunidad no da permiso dentro de un grupo privado', async () => {
    const id = (await ok(beto, `/communities/${com}/groups`, { name: 'Nómina', access: 'private', memberIds: [ana.id, caro.id] })).conversationId;
    expect((await chat(ana, id))!.canManage).toBe(false);
    await fails(ana, 403, `/conversations/${id}/members`, { userIds: [eva.id], history: 'all' });
    await fails(ana, 403, `/conversations/${id}/members/${caro.id}`, undefined, 'DELETE');
    await fails(ana, 403, `/communities/${com}/groups/${id}`, { access: 'open' }, 'PATCH');
    // En uno público sí: lo ordena quien administra la comunidad.
    expect((await chat(ana, mascotas))!.canManage).toBe(true);
    // Un hilo que sale del privado sigue la regla del privado; el de uno público, la del público.
    const m = await send(beto, id, 'Tema delicado'), n = await send(ana, mascotas, 'Tema normal');
    const deriva = (a: Actor, conv: string, messageId: string) => ok(a, `/conversations/${conv}/derive`, { messageId, kind: 'same', name: 'Aparte' });
    const [h1, h2] = [await deriva(beto, id, m.id), await deriva(beto, mascotas, n.id).catch(() => null)];
    expect((await chat(ana, h1.conversationId ?? h1.id))?.canManage ?? false).toBe(false);
    if (h2) expect((await chat(ana, h2.conversationId ?? h2.id))!.canManage).toBe(true);
  });

  it('nadie de afuera le pone un bot, y quien está sin administrarlo tampoco', async () => {
    await fails(ana, 404, `/conversations/${privado}/integrations`, { name: 'Recursos humanos' });
    await fails(caro, 403, `/conversations/${privado}/integrations`, { name: 'Recursos humanos' });
    await ok(beto, `/conversations/${privado}/integrations`, { name: 'Alertas' });
    await ok(ana, `/conversations/${mascotas}/integrations`, { name: 'Clima' });
  });

  it('un enlace a la empresa no abre un grupo de una comunidad: invita quien la administra, y al privado, quien además lo lleva', async () => {
    const orgInvite = (a: Actor, ids: string[], status: number) => ok(a, `/organizations/${a.orgId}/invitations`, { role: 'member', conversationIds: ids, history: 'all', multiUse: true }, 'POST', status);
    await orgInvite(caro, [privado], 403);
    await orgInvite(caro, [oculto], 403);
    await orgInvite(caro, [charla], 403);
    // Beto lleva el privado, pero no administra la comunidad: tampoco mete gente de afuera a ella.
    await orgInvite(beto, [privado], 403);
    await orgInvite(ana, [charla], 200);
  });

  it('a quién invitaron por correo lo ve quien administra', async () => {
    const zoe = `zoe.${randomUUID().slice(0, 6)}@example.com`;
    await ok(ana, `/workspaces/${com}/invitations`, { email: zoe, role: 'member', conversationIds: [avisos], expiresInDays: 7, history: 'all' });
    expect((await ok(ana, `/workspaces/${com}/invitations`)).invitations.map((i: any) => i.email)).toContain(zoe);
    expect((await ok(eva, `/workspaces/${com}/invitations`)).invitations).toEqual([]);
  });
});

describe('a quien sacan', () => {
  it('de la comunidad no vuelve sola ni con el enlace de antes; sí con uno nuevo o si la agregan', async () => {
    const viejo = String((await ok(ana, `/communities/${com}/invite`, {})).url).split('/').pop()!;
    await ok(ana, `/communities/${com}/members/${fer.id}`, undefined, 'DELETE');
    await fails(fer, 404, `/communities/${com}`);
    expect((await ok(fer, '/communities/discover')).communities?.map((x: any) => x.id) ?? []).not.toContain(com);
    expect((await fails(fer, 403, `/communities/${com}/join`, {})).error.details).toMatchObject({ reason: 'expelled' });
    expect((await accept(fer, viejo, 409)).error.details).toMatchObject({ reason: 'invite_dead' });
    await fails(fer, 404, `/communities/${com}`);
    // Ese mismo enlace le sigue sirviendo a quien nunca ha estado.
    await accept(otto, viejo);
    await ok(otto, `/communities/${com}/members/${otto.id}`, undefined, 'DELETE');
    // Quien sale por su cuenta vuelve cuando quiera.
    await accept(otto, viejo);
    await ok(ana, `/communities/${com}/members`, { userIds: [fer.id] });
    expect((await get(fer)).id).toBe(com);
    // Al volver, los grupos públicos están abiertos como para cualquiera.
    expect((await card(fer, mascotas))!.mustAsk).toBeUndefined();
    await ok(fer, `/communities/${com}/groups/${mascotas}/join`, {});
  });

  it('de un grupo público vuelve pidiéndolo', async () => {
    await kick(ana, mascotas, fer);
    expect(await card(fer, mascotas)).toMatchObject({ joined: false, mustAsk: true });
    expect((await card(eva, mascotas))!.mustAsk).toBeUndefined();
    expect((await fails(fer, 403, `/communities/${com}/groups/${mascotas}/join`, {})).error.details).toMatchObject({ reason: 'kicked' });
    expect(await ok(fer, `/communities/${com}/groups/${mascotas}/request`, {})).toMatchObject({ joined: false, requested: true });
    expect((await card(ana, mascotas))!.requests!.map((r) => r.userId)).toEqual([fer.id]);
    await ok(ana, `/communities/${com}/groups/${mascotas}/requests/${fer.id}`, { accept: true });
    expect((await card(fer, mascotas))!.joined).toBe(true);
    // Salirse por cuenta propia no cierra la puerta.
    await kick(fer, mascotas, fer);
    expect((await card(fer, mascotas))!.mustAsk).toBeUndefined();
    expect(await ok(fer, `/communities/${com}/groups/${mascotas}/join`, {})).toMatchObject({ joined: true });
  });

  it('de un grupo de siempre no vuelve con su propio enlace, y ese enlace no le sirve a nadie más', async () => {
    const id = await group(ana, 'Obra sur', [beto, caro]);
    const [suyo, ajeno] = [(await orgLink(caro, [id])).token, (await orgLink(beto, [id])).token];
    await kick(ana, id, caro);
    await send(ana, id, 'Ya sin Caro');
    await accept(caro, suyo, 409);
    await accept(caro, ajeno, 409);
    await fails(caro, 404, `/conversations/${id}/messages`);
    // Nadie más entra por el enlace de quien ya no está: ni al grupo ni a la empresa.
    await accept(otto, suyo, 409);
    expect((await call(`/invitations/${suyo}`)).json).toMatchObject({ valid: false, groupNames: [] });
    const nueva = await call('/auth/signup', { body: { name: 'Nadie', orgInviteToken: suyo, email: mail('Nadie'), password: 'clave-segura-123', device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } } });
    expect(nueva).toMatchObject({ status: 409, json: { error: { details: { reason: 'invite_dead' } } } });
    // El de quien sigue adentro le sirve a los demás, y a Caro uno nuevo.
    await accept(dani, ajeno);
    await accept(caro, (await orgLink(beto, [id])).token);
    expect(await texts(caro, id)).toContain('Ya sin Caro');
  });

  it('nadie abre más historia de la que ve', async () => {
    const id = await group(ana, 'Obra oriente', [beto]);
    await send(ana, id, 'Antes de Dani');
    await ok(ana, `/conversations/${id}/members`, { userIds: [dani.id], history: 'now' });
    await send(ana, id, 'Con Dani');
    await accept(eva, (await orgLink(dani, [id])).token);
    expect(await texts(eva, id)).toEqual(['Con Dani']);
    await accept(fer, (await orgLink(beto, [id])).token);
    expect(await texts(fer, id)).toEqual(['Antes de Dani', 'Con Dani']);
  });
});

describe('lo que rodea a un alias', () => {
  it('lo corregido o borrado no se puede releer en el historial de cambios', async () => {
    const m = await alias(dani, charla, 'Soy de contabilidad, piso 4');
    await ok(dani, `/anon/messages/${m.id}`, { body: 'El jefe grita' }, 'PATCH');
    const of = async (id: string) => (await ok(eva, `/conversations/${charla}/events?after=0&limit=500`)).events.filter((e: any) => e.message?.id === id);
    const events = await of(m.id);
    expect(events.map((e: any) => [e.type, e.message.body])).toEqual([['message.created', 'El jefe grita'], ['message.updated', 'El jefe grita']]);
    expect(events[0].message).toMatchObject({ anon: m.anon, editedAt: expect.any(String), createdAt: m.createdAt });
    // Con nombre pasa lo mismo, con sus menciones y sin perder lo demás.
    const n = await send(beto, charla, 'Reunión a las 3');
    await ok(beto, `/messages/${n.id}`, { body: 'Reunión a las 4' }, 'PATCH');
    expect(JSON.stringify(await of(n.id))).not.toContain('a las 3');
    const x = await alias(dani, charla, 'Trabajo en la sede norte');
    await ok(dani, `/anon/messages/${x.id}`, undefined, 'DELETE');
    expect(JSON.stringify(await of(x.id))).not.toContain('sede norte');
  });

  it('no se avisa quién está escribiendo donde se puede escribir en anónimo', async () => {
    const [e, d] = [await live(eva), await live(dani)], typed: any[] = [];
    e.socket.on('typing', (x: any) => typed.push(x));
    d.socket.emit('typing', { conversationId: charla });
    await pause(400);
    expect(typed).toEqual([]);
    // En los demás grupos sigue igual (a la misma persona se le avisa cada tanto: se espera ese rato).
    await pause(2600);
    const id = await group(ana, 'Obra occidente', [dani, eva]);
    await pause(400);
    d.socket.emit('typing', { conversationId: id });
    for (let i = 0; i < 40 && !typed.length; i++) await pause(50);
    expect(typed).toEqual([expect.objectContaining({ conversationId: id, userId: dani.id })]);
    e.close(); d.close();
  });

  it('pedir confirmación no sirve para saber quién acaba de entrar', async () => {
    const b = await live(beto);
    const m = await send(beto, charla, 'Cambio de horario', { ask: { kind: 'receipt' } });
    expect(m.ask).toMatchObject({ seen: 0, seenHidden: true });
    await ok(dani, `/conversations/${charla}/read`, { seq: m.seq });
    await pause(500);
    expect(b.events.filter((e: any) => e.type === 'message.updated' && e.message.id === m.id)).toEqual([]);
    const detail = (await ok(beto, `/messages/${m.id}/ask`)).ask;
    expect(detail).toMatchObject({ seen: 0, seenHidden: true });
    expect(detail.people.every((p: any) => !p.seenAt)).toBe(true);
    // Confirmar sí queda a su nombre, con la hora: para eso se pidió.
    await ok(dani, `/messages/${m.id}/ask/confirm`, {});
    expect((await ok(beto, `/messages/${m.id}/ask`)).ask.people.find((p: any) => p.userId === dani.id)).toMatchObject({ how: 'button', doneAt: expect.any(String), seenAt: null });
    expect(JSON.stringify(await ok(beto, `/messages/${m.id}/ask/proof`))).not.toMatch(/"seenAt":"/);
    if (pool) expect((await pool.query('SELECT count(*)::int AS n FROM message_ask_people WHERE message_id = $1 AND seen_at IS NOT NULL AND done_at IS NULL', [m.id])).rows[0].n).toBe(0);
    // Donde nadie escribe en anónimo se sigue viendo quién lo vio.
    const id = await group(beto, 'Obra centro', [dani]), o = await send(beto, id, 'Confirmen', { ask: { kind: 'receipt' } });
    expect(o.ask!.seenHidden).toBeUndefined();
    await ok(dani, `/conversations/${id}/read`, { seq: o.seq });
    await b.wait((e) => e.type === 'message.updated' && e.message.id === o.id && e.message.ask.seen === 1);
    b.close();
  });

  it('de la última actividad de cada persona solo se sabe el día', async () => {
    for (const p of (await ok(ana, `/organizations/${ana.orgId}/admin`)).members) expect(p).toMatchObject({ lastActiveAt: null, lastActiveDay: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) });
    for (const p of (await ok(eva, `/organizations/${ana.orgId}/admin`)).members) expect(p).toMatchObject({ lastActiveAt: null, lastActiveDay: null });
  });

  it('un voto secreto no deja escrito qué se eligió ni en los avisos a mis otros dispositivos', async () => {
    const d = await live(dani);
    const vote = async (secret: boolean) => {
      const m = await send(beto, charla, '', { poll: { question: '¿Cambiamos de jefe?', options: ['Sí', 'No'], secret } });
      await ok(dani, `/messages/${m.id}/poll/vote`, { optionIds: [m.poll!.options[0]!.id] }, 'PUT');
      return { m, event: await d.wait((e) => e.type === 'poll.voted' && e.messageId === m.id) };
    };
    const s = await vote(true), n = await vote(false);
    expect(s.event).not.toHaveProperty('optionIds');
    expect(n.event.optionIds).toEqual([n.m.poll!.options[0]!.id]);
    // El otro dispositivo se lo pregunta al servidor, que solo se lo dice a quien votó.
    expect((await ok(dani, `/messages/${s.m.id}/poll`)).poll.mine).toEqual([s.m.poll!.options[0]!.id]);
    expect((await ok(eva, `/messages/${s.m.id}/poll`)).poll.mine ?? []).toEqual([]);
    if (pool) expect((await pool.query("SELECT payload::text AS t FROM outbox WHERE payload->'event'->>'type' = 'poll.voted' AND payload->'event'->>'messageId' = $1", [s.m.id])).rows.map((r) => r.t).join()).not.toContain(s.m.poll!.options[0]!.id);
    d.close();
  });
});
