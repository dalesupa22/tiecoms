/** CH125 Comunidades: un espacio con varios grupos (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). */
import { beforeAll, describe, expect, it } from 'vitest';
import type { CommunityDTO, WorkspaceDTO } from '@tiecoms/contracts';
import { boot, call, cantSend, chat, colleague, fails, live, message, messages, ok, send, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, otto: Actor, gina: Actor;
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani')];
  otto = await signup('Otto');
  gina = await signup('Gina', undefined, 'gmail.com');
});
const get = (a: Actor, id: string) => ok<CommunityDTO>(a, `/communities/${id}`);
const space = async (a: Actor, id: string): Promise<WorkspaceDTO | undefined> => (await boot(a)).workspaces.find((w) => w.id === id);
const groupOf = async (a: Actor, id: string, name: string) => (await get(a, id)).groups.find((g) => g.name === name);
const create = (extra: object = {}) => ok<{ id: string; announcementsId: string; conversationIds: string[] }>(ana, '/communities', {
  name: 'Vecinos', description: 'Todo lo del edificio', icon: '🏡', color: '#0F766E', memberIds: [beto.id, caro.id],
  groups: [{ name: 'General', access: 'everyone' }, { name: 'Mascotas', access: 'open' }, { name: 'Consejo', access: 'hidden', memberIds: [beto.id] }], ...extra,
});

describe('comunidades', () => {
  it('nace con avisos y sus grupos; cada quien entra donde le toca', async () => {
    const c = await create();
    const mine = await get(ana, c.id);
    expect(mine).toMatchObject({ name: 'Vecinos', icon: '🏡', canManage: true, announcementsId: c.announcementsId, joinPolicy: 'invite', anon: null, adminIds: [ana.id] });
    expect(mine.memberIds.sort()).toEqual([ana.id, beto.id, caro.id].sort());
    expect(mine.groups.map((g) => [g.name, g.access, g.memberCount])).toEqual([['Avisos', 'announcements', 3], ['General', 'everyone', 3], ['Mascotas', 'open', 1], ['Consejo', 'hidden', 2]]);
    // Un grupo que no aparece no existe para quien no está.
    expect((await get(caro, c.id)).groups.map((g) => g.name)).toEqual(['Avisos', 'General', 'Mascotas']);
    await fails(caro, 404, `/communities/${c.id}/groups/${c.conversationIds[2]}/join`, {});
    await fails(caro, 404, `/communities/${c.id}/groups/${c.conversationIds[2]}/request`, {});
    await fails(dani, 404, `/communities/${c.id}`);
    // En el arranque viene con el espacio, y cada grupo dice cómo se entra.
    expect((await space(caro, c.id))!.community).toMatchObject({ icon: '🏡', announcementsId: c.announcementsId, membersCreate: false, anon: null, requests: 0, more: 1, boards: [], store: null });
    expect((await chat(beto, c.conversationIds[2]!))!.communityAccess).toBe('hidden');
    expect((await boot(caro)).workspaces.find((w) => w.isOrgHome)?.community).toBeUndefined();
  });

  it('en los avisos escribe quien administra; los demás leen, reaccionan, votan y confirman', async () => {
    const c = await create();
    const m = await send(ana, c.announcementsId, 'El sábado cortan el agua', { ask: { kind: 'receipt' } });
    expect((await chat(beto, c.announcementsId))!).toMatchObject({ canPost: false, communityAccess: 'announcements' });
    await cantSend(beto, c.announcementsId, 'hola', {}, 403);
    // Pedir respuesta donde nadie más escribe no tiene salida: se pide confirmar.
    await cantSend(ana, c.announcementsId, '¿?', { ask: { kind: 'answer' } }, 400);
    await ok(beto, `/messages/${m.id}/ask/confirm`, {});
    expect((await call(`/messages/${m.id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT', token: caro.token })).status).toBe(200);
    expect((await message(ana, c.announcementsId, m.id)).ask).toMatchObject({ total: 2, done: 2 });
    const p = await send(ana, c.announcementsId, '', { poll: { question: '¿Pintamos?', options: ['Sí', 'No'] } });
    await ok(beto, `/messages/${p.id}/poll/vote`, { optionIds: [p.poll!.options[0]!.id] }, 'PUT');
    // Reaccionar en otro grupo donde no puedo escribir sigue sin poderse; y nadie de fuera reacciona.
    expect((await call(`/messages/${m.id}/reactions/${encodeURIComponent('👍')}`, { method: 'PUT', token: otto.token })).status).toBe(404);
    // De los avisos no se sale ni se saca a nadie, no se archivan y sus admins son los de la comunidad.
    await fails(beto, 400, `/conversations/${c.announcementsId}/members/${beto.id}`, undefined, 'DELETE');
    await fails(ana, 400, `/conversations/${c.announcementsId}/archive`, {});
    await fails(ana, 400, `/conversations/${c.announcementsId}/admins/${beto.id}`, { admin: true }, 'PUT').catch(async () => fails(ana, 400, `/conversations/${c.announcementsId}/members/${beto.id}/admin`, { admin: true }, 'PUT'));
  });

  it('a un grupo abierto se entra solo, con el historial', async () => {
    const c = await create();
    const mascotas = c.conversationIds[1]!;
    await send(ana, mascotas, 'Se perdió Firulais');
    await fails(caro, 404, `/conversations/${mascotas}/messages`);
    const a = await live(ana);
    expect(await ok(caro, `/communities/${c.id}/groups/${mascotas}/join`, {})).toEqual({ conversationId: mascotas, joined: true });
    await a.wait((e) => e.type === 'members.changed' && e.conversationId === mascotas && e.memberIds.includes(caro.id));
    a.close();
    expect((await messages(caro, mascotas)).map((m) => m.body)).toContain('Se perdió Firulais');
    // Lo de antes se puede leer, pero no aparece como «sin leer»; lo que llega después, sí.
    expect((await chat(caro, mascotas))!.unread).toBe(0);
    await send(ana, mascotas, 'Apareció');
    expect((await chat(caro, mascotas))!.unread).toBe(1);
    expect((await ok(caro, `/communities/${c.id}/groups/${mascotas}/join`, {})).joined).toBe(false);
    await send(caro, mascotas, 'Lo vi en el parque');
    await call(`/conversations/${mascotas}/members/${caro.id}`, { method: 'DELETE', token: caro.token });
    expect((await groupOf(caro, c.id, 'Mascotas'))!.joined).toBe(false);
  });

  it('con el enlace entra gente de cualquier empresa, sin crear una relación con ella', async () => {
    const c = await create();
    await fails(beto, 403, `/communities/${c.id}/invite`, {});
    await fails(beto, 403, `/workspaces/${c.id}/invitations`, { role: 'member', multiUse: true });
    const link = await ok(ana, `/communities/${c.id}/invite`, {});
    const token = String(link.url).split('/').pop()!;
    // La invitación muestra la comunidad: «Avisos» no es un grupo al que alguien invite.
    expect((await call(`/invitations/${token}`)).json).toMatchObject({
      workspaceName: 'Vecinos', valid: true, multiUse: true, groupNames: [], community: { id: c.id, icon: '🏡', description: 'Todo lo del edificio', memberCount: 3 } });
    await send(ana, c.announcementsId, 'Bienvenidos');
    const a = await live(ana);
    for (const who of [otto, gina]) {
      const r = await ok(who, `/invitations/${token}/accept`, {});
      expect(r.workspaceId).toBe(c.id);
      const s = (await space(who, c.id))!;
      // Ni invitado de fuera, ni administra por ser el primero de su empresa, ni su empresa queda en el espacio.
      expect(s).toMatchObject({ myRole: 'member', organizationIds: [ana.orgId], community: { icon: '🏡' } });
      expect((await get(who, c.id)).groups.filter((g) => g.joined).map((g) => g.name)).toEqual(['Avisos', 'General']);
      expect((await chat(who, c.announcementsId))!).toMatchObject({ canPost: false, unread: 0 });
      expect((await messages(who, c.announcementsId)).map((m) => m.body)).toContain('Bienvenidos');
      await ok(who, `/invitations/${token}/accept`, {});
    }
    await a.wait((e) => e.type === 'community.updated' && e.communityId === c.id);
    expect(a.events.some((e: any) => e.type === 'scope.changed')).toBe(false);
    a.close();
    expect((await space(ana, c.id))!.organizationIds).toEqual([ana.orgId]);
    // Nadie se entera por un aviso dentro del grupo de avisos.
    expect((await messages(ana, c.announcementsId)).filter((m) => m.kind === 'system')).toHaveLength(1);
    // Ven a la gente de la comunidad en su directorio.
    expect((await boot(gina)).people.some((p) => p.id === otto.id)).toBe(true);
    await ok(otto, `/communities/${c.id}/members/${otto.id}`, undefined, 'DELETE');
    await fails(otto, 404, `/communities/${c.id}`);
    expect(await space(otto, c.id)).toBeUndefined();
    await fails(otto, 404, `/conversations/${c.announcementsId}/messages`);
    await ok(otto, `/invitations/${token}/accept`, {});
    expect((await space(otto, c.id))!.myRole).toBe('member');
  });

  it('mi empresa la encuentra y entra sola solo si así se configura', async () => {
    const c = await create({ name: 'Bienestar' });
    const find = async (a: Actor) => (await ok(a, '/communities/discover')).communities.find((x: any) => x.id === c.id);
    expect(await find(dani)).toBeUndefined();
    await fails(dani, 404, `/communities/${c.id}/join`, {});
    await ok(ana, `/communities/${c.id}`, { joinPolicy: 'org' }, 'PATCH');
    expect(await find(dani)).toMatchObject({ name: 'Bienestar', memberCount: 3, groupCount: 3 });
    expect(await find(otto)).toBeUndefined();
    await fails(otto, 404, `/communities/${c.id}/join`, {});
    await ok(dani, `/communities/${c.id}/join`, {});
    expect(await find(dani)).toBeUndefined();
    expect((await get(dani, c.id)).memberIds).toContain(dani.id);
  });

  it('administrar: nombrar, sacar, crear grupos y cerrar', async () => {
    const c = await create();
    await fails(beto, 403, `/communities/${c.id}`, { name: 'Otro' }, 'PATCH');
    await fails(beto, 403, `/communities/${c.id}/groups`, { name: 'Fútbol' });
    await fails(beto, 403, '/groups', { name: 'Fútbol', target: { kind: 'workspace', workspaceId: c.id }, memberIds: [] });
    await ok(ana, `/communities/${c.id}`, { membersCreate: true }, 'PATCH');
    const futbol = (await ok(beto, `/communities/${c.id}/groups`, { name: 'Fútbol', description: 'Los jueves' })).conversationId;
    await fails(beto, 403, `/communities/${c.id}/groups`, { name: 'Todos', access: 'everyone' });
    expect(await groupOf(caro, c.id, 'Fútbol')).toMatchObject({ access: 'open', joined: false, description: 'Los jueves' });
    // Por el camino de siempre queda dentro de la comunidad, sin aparecerle a los demás.
    const viejo = (await ok(beto, '/groups', { name: 'Por el más', target: { kind: 'workspace', workspaceId: c.id }, memberIds: [caro.id] })).conversationId;
    expect((await chat(caro, viejo))!.communityAccess).toBe('hidden');
    // Quien lleva un grupo lo cambia; pasarlo a todas las personas es de quien administra.
    await ok(beto, `/communities/${c.id}/groups/${futbol}`, { access: 'hidden' }, 'PATCH');
    expect(await groupOf(caro, c.id, 'Fútbol')).toBeUndefined();
    // Lo privado es de quienes están adentro: ni quien administra la comunidad lo cambia desde afuera.
    await fails(ana, 403, `/communities/${c.id}/groups/${futbol}`, { access: 'open' }, 'PATCH');
    await ok(beto, `/communities/${c.id}/groups/${futbol}`, { access: 'open' }, 'PATCH');
    await fails(beto, 403, `/communities/${c.id}/groups/${futbol}`, { access: 'everyone' }, 'PATCH');
    await ok(ana, `/communities/${c.id}/groups/${futbol}`, { access: 'everyone' }, 'PATCH');
    expect(await groupOf(caro, c.id, 'Fútbol')).toMatchObject({ joined: true, memberCount: 3 });
    await fails(ana, 400, `/communities/${c.id}/groups/${c.announcementsId}`, { access: 'open' }, 'PATCH');
    // Administración compartida.
    await ok(ana, `/communities/${c.id}/members/${beto.id}/admin`, { admin: true }, 'PUT');
    await send(beto, c.announcementsId, 'Hola, soy Beto y ahora ayudo a administrar');
    await fails(beto, 403, `/communities/${c.id}/members/${ana.id}/admin`, { admin: false }, 'PUT');
    await fails(beto, 403, `/communities/${c.id}/members/${ana.id}`, undefined, 'DELETE');
    await ok(ana, `/communities/${c.id}/members/${beto.id}/admin`, { admin: false }, 'PUT');
    await cantSend(beto, c.announcementsId, 'ya no', {}, 403);
    await ok(ana, `/communities/${c.id}/members/${caro.id}`, undefined, 'DELETE');
    expect(await space(caro, c.id)).toBeUndefined();
    // Quien la creó se va: administra quien sigue, sin dejar los grupos huérfanos.
    await ok(ana, `/communities/${c.id}/members/${ana.id}`, undefined, 'DELETE');
    expect(await get(beto, c.id)).toMatchObject({ canManage: true, adminIds: [beto.id] });
    await send(beto, c.announcementsId, 'Quedé yo');
    await ok(beto, `/communities/${c.id}`, undefined, 'DELETE');
    await fails(beto, 404, `/communities/${c.id}`);
    expect(await chat(beto, c.conversationIds[0]!)).toBeUndefined();
  });

  it('sumar a mi gente directo; a la de otra empresa, con el enlace', async () => {
    const c = await create({ memberIds: [], groups: [{ name: 'General', access: 'everyone' }] });
    await fails(ana, 400, `/communities/${c.id}/members`, { userIds: [otto.id] });
    expect((await ok(ana, `/communities/${c.id}/members`, { userIds: [dani.id, caro.id] })).added.sort()).toEqual([caro.id, dani.id].sort());
    expect((await get(dani, c.id)).groups.filter((g) => g.joined).map((g) => g.name)).toEqual(['Avisos', 'General']);
    // Desde un grupo, quien no administra la comunidad no mete a alguien nuevo en ella.
    await ok(ana, `/communities/${c.id}`, { membersCreate: true }, 'PATCH');
    const g = (await ok(dani, `/communities/${c.id}/groups`, { name: 'Lectura', access: 'private' })).conversationId;
    await fails(dani, 403, `/conversations/${g}/members`, { userIds: [beto.id] });
    await ok(ana, `/communities/${c.id}/members`, { userIds: [beto.id] });
    await ok(dani, `/conversations/${g}/members`, { userIds: [beto.id] });
    expect(await groupOf(beto, c.id, 'Lectura')).toMatchObject({ joined: true });
  });

  it('las notificaciones de sus grupos llevan el nombre de la comunidad', async () => {
    const { localDb } = await import('./social-help.ts');
    if (!localDb) return;
    const c = await create();
    const { groupLabels } = await import('../src/modules/push.ts');
    expect((await groupLabels(c.conversationIds[0]!, [beto.id])).get(beto.id)).toBe('Vecinos - General');
  });
});

describe('grupos privados: se pide entrar', () => {
  const priv = async () => {
    const c = await create({ groups: [{ name: 'Junta', access: 'private', description: 'Lo que se decide', memberIds: [beto.id] }], memberIds: [beto.id, caro.id, dani.id] });
    return { ...c, junta: c.conversationIds[0]! };
  };
  const ask = (a: Actor, c: { id: string; junta: string }) => ok(a, `/communities/${c.id}/groups/${c.junta}/request`, {});
  const answer = (a: Actor, c: { id: string; junta: string }, who: Actor, accept: boolean | null) => ok(a, `/communities/${c.id}/groups/${c.junta}/requests/${who.id}`, { accept });
  const requests = async (a: Actor, id: string) => (await space(a, id))!.community!.requests;

  it('se ve que existe y quién lo lleva, pero no lo que se dice adentro', async () => {
    const c = await priv();
    await send(ana, c.junta, 'Esto es de la junta');
    const seen = (await groupOf(caro, c.id, 'Junta'))!;
    expect(seen).toMatchObject({ access: 'private', joined: false, description: 'Lo que se decide', memberCount: 2, hosts: [ana.id], lastMessageAt: null });
    expect(seen.requests).toBeUndefined();
    expect((await space(caro, c.id))!.community!.more).toBe(1);
    expect(await chat(caro, c.junta)).toBeUndefined();
    await fails(caro, 404, `/conversations/${c.junta}/messages`);
    expect((await fails(caro, 403, `/communities/${c.id}/groups/${c.junta}/join`, {})).error.message).toContain('pide entrar');
  });

  it('pedir, aceptar y quedar adentro; solo se entera quien lo lleva', async () => {
    const c = await priv();
    const [a, b, d] = [await live(ana), await live(beto), await live(dani)];
    // Los avisos de haberla creado pueden venir en camino: esos no cuentan.
    await new Promise((r) => setTimeout(r, 400));
    for (const s of [a, b, d]) s.events.length = 0;
    expect(await ask(caro, c)).toEqual({ conversationId: c.junta, joined: false, requested: true });
    await a.wait((e) => e.type === 'community.updated' && e.communityId === c.id);
    // Repetirlo no vuelve a avisar ni cambia la fila.
    await ask(caro, c);
    expect(await groupOf(caro, c.id, 'Junta')).toMatchObject({ requested: true });
    expect((await groupOf(ana, c.id, 'Junta'))!.requests).toEqual([{ userId: caro.id, at: expect.any(String) }]);
    expect([await requests(ana, c.id), await requests(beto, c.id), await requests(dani, c.id)]).toEqual([1, 0, 0]);
    // Ni quien solo está en el grupo, ni los demás de la comunidad, ven quién pidió.
    expect((await groupOf(beto, c.id, 'Junta'))!.requests).toBeUndefined();
    await new Promise((r) => setTimeout(r, 150));
    for (const s of [b, d]) expect(s.events.some((e: any) => e.type === 'community.updated')).toBe(false);
    await fails(beto, 403, `/communities/${c.id}/groups/${c.junta}/requests/${caro.id}`, { accept: true });
    await answer(ana, c, caro, true);
    await a.wait((e) => e.type === 'members.changed' && e.conversationId === c.junta && e.memberIds.includes(caro.id));
    [a, b, d].forEach((s) => s.close());
    expect(await chat(caro, c.junta)).toMatchObject({ unread: 0, communityAccess: 'private' });
    expect((await messages(beto, c.junta)).at(-1)).toMatchObject({ kind: 'system', authorId: caro.id, body: expect.stringContaining('member.joined') });
    expect(await requests(ana, c.id)).toBe(0);
    // Aceptar dos veces, desde dos teléfonos, no falla.
    await answer(ana, c, caro, true);
    await fails(ana, 404, `/communities/${c.id}/groups/${c.junta}/requests/${dani.id}`, { accept: true });
  });

  it('con un «ahora no» queda como pedido y no se puede insistir el mismo día', async () => {
    const c = await priv();
    await ask(caro, c);
    await answer(ana, c, caro, false);
    expect(await requests(ana, c.id)).toBe(0);
    // A la persona no se le dice que no: le sigue apareciendo que ya pidió.
    expect(await groupOf(caro, c.id, 'Junta')).toMatchObject({ requested: true, joined: false });
    await ask(caro, c);
    expect(await requests(ana, c.id)).toBe(0);
    // Un «ahora no» sin querer se deshace, y la solicitud vuelve a estar por responder.
    await answer(ana, c, caro, null);
    expect(await requests(ana, c.id)).toBe(1);
    await answer(ana, c, caro, false);
    expect(await requests(ana, c.id)).toBe(0);
    const { localDb } = await import('./social-help.ts');
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      await pool.query("UPDATE community_join_requests SET declined_at = now() - interval '25 hours' WHERE conversation_id = $1", [c.junta]);
      expect(await groupOf(caro, c.id, 'Junta')).not.toHaveProperty('requested');
      await ask(caro, c);
      expect(await requests(ana, c.id)).toBe(1);
    }
    // Quien pidió se puede arrepentir.
    await ok(caro, `/communities/${c.id}/groups/${c.junta}/request`, undefined, 'DELETE');
    expect(await groupOf(caro, c.id, 'Junta')).not.toHaveProperty('requested');
  });

  it('si lo vuelven público entran quienes esperaban; si lo cierran, quien está se queda', async () => {
    const c = await priv();
    await ask(caro, c);
    await ok(ana, `/communities/${c.id}/groups/${c.junta}`, { access: 'open' }, 'PATCH');
    expect(await groupOf(caro, c.id, 'Junta')).toMatchObject({ joined: true, access: 'open' });
    expect(await ask(dani, c)).toEqual({ conversationId: c.junta, joined: true, requested: false });
    await ok(ana, `/communities/${c.id}/groups/${c.junta}`, { access: 'private' }, 'PATCH');
    expect((await chat(dani, c.junta))!.communityAccess).toBe('private');
  });

  it('sumar a mano a alguien borra su solicitud, y salir de la comunidad también', async () => {
    const c = await priv();
    await ask(caro, c); await ask(dani, c);
    await ok(ana, `/conversations/${c.junta}/members`, { userIds: [caro.id] });
    expect((await groupOf(ana, c.id, 'Junta'))!.requests!.map((r) => r.userId)).toEqual([dani.id]);
    await ok(dani, `/communities/${c.id}/members/${dani.id}`, undefined, 'DELETE');
    expect((await groupOf(ana, c.id, 'Junta'))!.requests).toBeUndefined();
    await fails(dani, 404, `/communities/${c.id}/groups/${c.junta}/request`, {});
  });

  it('avisa al teléfono de quien lo lleva, y a quien pidió cuando entra', async () => {
    const { localDb } = await import('./social-help.ts');
    if (!localDb) return;
    const { pool } = await import('../src/db.ts');
    const jobs = async (id: string) => (await pool.query("SELECT payload FROM jobs WHERE kind = 'push.group_join' AND payload->>'conversationId' = $1 ORDER BY created_at, id", [id])).rows.map((r) => r.payload);
    const c = await priv();
    await ask(caro, c); await ask(caro, c);
    expect(await jobs(c.junta)).toEqual([{ what: 'request', conversationId: c.junta, userId: caro.id }]);
    await answer(ana, c, caro, true);
    expect((await jobs(c.junta)).map((j) => j.what)).toEqual(['request', 'accepted']);
    // Si ya lo resolvieron, el aviso que venía en camino no suena.
    const { pushGroupJoin } = await import('../src/modules/push.ts');
    expect(await pushGroupJoin('request', c.junta, caro.id)).toBe(0);
  });
});
