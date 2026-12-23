/** CH125 Escribir con un alias en un grupo, de una comunidad o no (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): cada quien escoge si va con su nombre. */
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ANON_KEEP_DAYS, ANON_NOTICE, ANON_USER_ID, type AnonMeDTO, type MessageDTO } from '@tiecoms/contracts';
import { boot, call, chat, colleague, direct, fails, group, live, localDb, mail, message, messages, ok, send, signup, type Actor } from './social-help.ts';

let ana: Actor, beto: Actor, caro: Actor, dani: Actor, eva: Actor, otto: Actor, com: string, avisos: string, abierto: string, normal: string;
beforeAll(async () => {
  ana = await signup('Ana');
  [beto, caro, dani, eva] = [await colleague(ana, 'Beto'), await colleague(ana, 'Caro'), await colleague(ana, 'Dani'), await colleague(ana, 'Eva')];
  otto = await signup('Otto');
  const c = await ok(ana, '/communities', { name: 'Voces', memberIds: [beto, caro, dani, eva].map((m) => m.id), groups: [{ name: 'Charlas', access: 'everyone', anon: true }, { name: 'Normal', access: 'everyone' }] });
  [com, avisos, [abierto, normal]] = [c.id, c.announcementsId, c.conversationIds];
});
const me = (a: Actor, conv = abierto) => ok<AnonMeDTO>(a, `/anon/conversations/${conv}/me`);
const say = async (a: Actor, body: string, extra: object = {}, conv = abierto): Promise<MessageDTO> => (await ok(a, `/anon/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body, ...extra })).message;
const cant = (a: Actor, status: number, body: string, extra: object = {}, conv = abierto) => fails(a, status, `/anon/conversations/${conv}/messages`, { clientMessageId: randomUUID(), body, ...extra });
const hides = (seen: unknown, who: Actor) => { const s = JSON.stringify(seen); for (const x of [who.id, mail(who.name)]) expect(s).not.toContain(x); };

describe('con nombre o en anónimo', () => {
  it('sale con el alias para todos, también para quien administra, y en la lista de chats', async () => {
    const [a, c] = [await live(ana), await live(caro)];
    const m = await say(beto, 'Creo que este proyecto va mal');
    const alias = (await me(beto)).alias;
    expect(m).toMatchObject({ authorId: ANON_USER_ID, anon: alias, historicalAuthor: { name: alias.name, kind: 'agent' }, body: 'Creo que este proyecto va mal' });
    for (const who of [ana, caro, dani]) {
      const seen = await message(who, abierto, m.id);
      expect(seen).toMatchObject({ authorId: ANON_USER_ID, anon: alias });
      hides(seen, beto);
      const b = await boot(who);
      expect(b.conversations.find((x) => x.id === abierto)).toMatchObject({ anonAllowed: true, unread: who === ana ? 1 : 2, lastHumanPreview: { authorId: ANON_USER_ID, anon: alias } });
      // Todas las versiones necesitan saber qué cuenta es, o el autor saldría en blanco.
      expect(b.people.find((p) => p.id === ANON_USER_ID)).toMatchObject({ name: 'Anónimo', kind: 'agent' });
    }
    for (const s of [a, c]) {
      const e = await s.wait((x) => x.type === 'message.created' && x.message.id === m.id);
      expect(e.message.anon).toEqual(alias);
      hides(e, beto);
      s.close();
    }
    // El mismo alias cada vez; a cada quien el suyo.
    expect((await say(beto, 'Y ya van dos meses')).anon!.key).toBe(alias.key);
    expect((await say(dani, 'A mí me parece que va bien')).anon!.key).not.toBe(alias.key);
    // Con el nombre sigue siendo un mensaje como cualquiera.
    expect((await send(beto, abierto, 'Esto sí lo firmo'))).toMatchObject({ authorId: beto.id });
  });

  it('en la base, en lo que se anuncia y en la auditoría no queda quién fue', async () => {
    if (!localDb) return;
    const { pool } = await import('../src/db.ts');
    const at = (await pool.query('SELECT now() AS t')).rows[0].t;
    const m = await say(eva, 'Que no quede rastro');
    const dump = async (sql: string, args: unknown[] = []) => JSON.stringify((await pool.query(sql, args)).rows);
    expect(await dump('SELECT * FROM messages WHERE id = $1', [m.id])).not.toContain(eva.id);
    expect(await dump('SELECT * FROM conversation_events WHERE message_id = $1', [m.id])).not.toContain(eva.id);
    // En ese instante no se escribió nada a su nombre: ni el cursor, ni un aviso a su cuenta, ni auditoría.
    expect(await dump('SELECT payload FROM outbox WHERE created_at >= $1 AND payload::text LIKE $2', [at, `%${eva.id}%`])).toBe('[]');
    expect(await dump('SELECT * FROM read_cursors WHERE user_id = $1 AND updated_at >= $2', [eva.id, at])).toBe('[]');
    expect(await dump('SELECT * FROM audit_events WHERE actor_id = $1 AND created_at >= $2', [eva.id, at])).toBe('[]');
    expect(await dump('SELECT * FROM jobs WHERE created_at >= $1 AND payload::text LIKE $2', [at, `%${eva.id}%`])).toBe('[]');
    // Le queda sin leer hasta que mire el chat, igual que a todos: así nadie deduce quién lo mandó.
    expect((await chat(eva, abierto))!.unread).toBeGreaterThan(0);
  });

  it('a quien lo escribió no le suena su propio mensaje', async () => {
    if (!localDb) return;
    const { pushMessage } = await import('../src/modules/push.ts');
    const token = async (a: Actor) => ok(a, '/push/token', { provider: 'fcm', token: `t-${a.id}-${randomUUID()}`, environment: 'production' }, 'PUT');
    // Sin el descanso de la noche: de 22 a 7 no le suena a nadie.
    for (const a of [beto, caro, dani]) { await token(a); await ok(a, '/me/sleep', { on: false }, 'PUT'); }
    const m = await say(beto, 'Uno para el teléfono');
    const logs: string[] = [];
    const log = console.log; console.log = (x: unknown) => { logs.push(String(x)); };
    let n: number;
    try { n = await pushMessage(m.id); } finally { console.log = log; }
    expect(n).toBe(2);
    // Y no queda en el registro: contando a cuántos aparatos salió se sabe cuál falta, que es el de quien lo escribió.
    expect(logs.filter((x) => x.includes('push.delivery'))).toEqual([]);
  });
});

describe('lo que se puede y lo que no', () => {
  it('solo donde lo permitieron, y solo quien está adentro', async () => {
    expect((await fails(beto, 409, `/anon/conversations/${normal}/me`)).error.message).toContain('con el nombre');
    await cant(beto, 409, 'hola', {}, normal);
    await cant(ana, 409, 'hola', {}, avisos);
    await cant(otto, 404, 'me cuelo');
    await fails(ana, 400, `/communities/${com}/groups/${avisos}`, { anon: true }, 'PATCH');
    // Prenderlo y apagarlo es de quien lleva el grupo; lo ya dicho se queda.
    await fails(beto, 403, `/communities/${com}/groups/${normal}`, { anon: true }, 'PATCH');
    await ok(ana, `/communities/${com}/groups/${normal}`, { anon: true }, 'PATCH');
    expect((await chat(beto, normal))!.anonAllowed).toBe(true);
    const m = await say(beto, 'Ahora sí', {}, normal);
    await ok(ana, `/communities/${com}/groups/${normal}`, { anon: false }, 'PATCH');
    expect((await chat(beto, normal))!.anonAllowed).toBeUndefined();
    await cant(beto, 409, 'ya no', {}, normal);
    expect((await message(caro, normal, m.id)).anon).toBeTruthy();
    // Quien lo escribió lo sigue reconociendo y lo puede borrar.
    expect((await me(beto, normal)).alias.key).toBe(m.anon!.key);
    await ok(beto, `/anon/messages/${m.id}`, undefined, 'DELETE');
  });

  it('con menos de cinco personas en el grupo no: sería adivinar', async () => {
    const g = (await ok(ana, `/communities/${com}/groups`, { name: 'Pocos', access: 'private', anon: true, memberIds: [beto.id, caro.id] })).conversationId;
    expect((await me(beto, g)).missing).toBe(2);
    expect((await cant(beto, 409, 'hola', {}, g)).error).toMatchObject({ code: 'anon_few_people', message: expect.stringContaining('en el grupo') });
    await ok(ana, `/conversations/${g}/members`, { userIds: [dani.id, eva.id] });
    await say(beto, 'Ya somos cinco', {}, g);
    // Otro grupo, otro alias.
    expect((await me(beto, g)).alias.key).not.toBe((await me(beto)).alias.key);
  });

  it('citar sí; insultos, teléfonos y repetir con otro texto no; reintentar no duplica', async () => {
    const original = await send(caro, abierto, '¿Quién quiere cambiar el horario?');
    expect(await say(beto, 'Yo', { replyTo: original.id })).toMatchObject({ replyTo: original.id });
    const deOtro = await send(caro, normal, 'en otro grupo');
    await cant(beto, 400, 'x', { replyTo: deOtro.id });
    expect((await cant(beto, 400, 'es un malparido')).error).toMatchObject({ code: 'anon_words', message: expect.stringContaining('insultos') });
    expect((await cant(beto, 400, 'llámame al 300 123 45 67')).error.message).toContain('teléfonos');
    const clientMessageId = randomUUID();
    const one = await ok(beto, `/anon/conversations/${abierto}/messages`, { clientMessageId, body: 'una vez' });
    const two = await ok(beto, `/anon/conversations/${abierto}/messages`, { clientMessageId, body: 'una vez' });
    expect([two.message.id, two.duplicate]).toEqual([one.message.id, true]);
    await fails(beto, 409, `/anon/conversations/${abierto}/messages`, { clientMessageId, body: 'otra cosa' });
    await fails(dani, 409, `/anon/conversations/${abierto}/messages`, { clientMessageId, body: 'una vez' });
  });

  it('escrito con un tema abierto queda en ese tema, y tampoco ahí dice quién fue', async () => {
    const topic = async (conv: string) => (await ok(ana, `/conversations/${conv}/topics`, { name: `Salarios ${randomUUID().slice(0, 6)}` })).topic.id as string;
    const id = await topic(abierto);
    const m = await say(beto, 'gano menos que los demás', { topicId: id });
    const seen = await message(caro, abierto, m.id);
    expect(seen).toMatchObject({ topicId: id, topicBy: ANON_USER_ID, anon: m.anon });
    hides(seen, beto);
    expect((await say(beto, 'y esto, sin tema')).topicId).toBeNull();
    // Solo un tema activo de este chat.
    await cant(beto, 400, 'x', { topicId: await topic(normal) });
    await ok(ana, `/topics/${id}`, { archived: true }, 'PATCH');
    await cant(beto, 400, 'x', { topicId: id });
  });

  it('ponerle tema después, corregirlo o borrarlo tampoco dice quién fue ni guarda lo que decía antes', async () => {
    const topicId = (await ok(ana, `/conversations/${abierto}/topics`, { name: 'Turnos' }, 'POST')).topic.id;
    const m = await say(eva, 'Como le dije ayer a Juan', {}, abierto), s = await live(caro);
    await ok(eva, `/messages/${m.id}/topic`, { topicId }, 'PUT');
    const told = await s.wait((x) => x.type === 'message.updated' && x.message.id === m.id && x.message.topicId === topicId);
    expect(told.message.topicBy).toBeNull();
    hides(told, eva); s.close();
    const past = async () => JSON.stringify((await ok(caro, `/conversations/${abierto}/events?after=0&limit=200`)).events);
    // La forma del id dice desde qué aplicación se escribió: no sale de la base.
    expect(JSON.parse(await past()).find((e: any) => e.type === 'message.created' && e.message.id === m.id).message.clientMessageId).toBeNull();
    await ok(eva, `/anon/messages/${m.id}`, { body: 'Los turnos no alcanzan' }, 'PATCH');
    if (localDb) {
      const { pool } = await import('../src/db.ts'), kept = async () => JSON.stringify((await pool.query('SELECT payload FROM conversation_events WHERE message_id = $1', [m.id])).rows);
      expect(await kept()).not.toContain('ayer a Juan');
      expect(await kept()).toContain('Los turnos no alcanzan');
      await ok(eva, `/anon/messages/${m.id}`, undefined, 'DELETE');
      expect(await kept()).not.toContain('Los turnos');
      expect((await pool.query('SELECT topic_by FROM messages WHERE id = $1', [m.id])).rows[0].topic_by).toBeNull();
    }
    expect(await past()).not.toContain('ayer a Juan');
  });

  it('editar y borrar lo mío, y solo lo mío; por el camino normal nadie puede', async () => {
    const m = await say(beto, 'Primera versión');
    expect((await ok(beto, `/anon/messages/${m.id}`, { body: 'Corregido' }, 'PATCH')).message).toMatchObject({ body: 'Corregido', editedAt: expect.any(String), anon: m.anon });
    await fails(dani, 403, `/anon/messages/${m.id}`, { body: 'otra persona' }, 'PATCH');
    await fails(ana, 403, `/anon/messages/${m.id}`, undefined, 'DELETE');
    for (const a of [beto, ana]) expect((await call(`/messages/${m.id}`, { method: 'DELETE', token: a.token })).status).toBeGreaterThanOrEqual(400);
    const gone = (await ok(beto, `/anon/messages/${m.id}`, undefined, 'DELETE')).message;
    // No queda la hora en que se quitó: la de dos borrados seguidos diría que son de la misma persona.
    expect(gone).toMatchObject({ body: '', deletedAt: m.createdAt });
    expect((await message(caro, abierto, m.id)).body).toBe('');
    // Uno con nombre no se toca por aquí.
    const conNombre = await send(beto, abierto, 'Con mi nombre');
    await fails(beto, 404, `/anon/messages/${conNombre.id}`, undefined, 'DELETE');
  });

  it('quien administra lo quita o pausa el alias sin saber de quién es, y la persona sigue escribiendo con su nombre', async () => {
    const m = await say(dani, 'Algo fuera de lugar');
    const mod = (a: Actor, body: object, status = 200) => ok(a, `/anon/messages/${m.id}/moderate`, body, 'POST', status);
    await mod(caro, { action: 'remove' }, 403);
    const r = await mod(ana, { action: 'mute', days: 3 });
    hides(r, dani);
    await mod(ana, { action: 'remove' });
    expect((await message(beto, abierto, m.id)).deletedAt).toBeTruthy();
    expect((await me(dani)).mutedUntil).toBeTruthy();
    expect((await cant(dani, 403, 'insisto')).error).toMatchObject({ code: 'anon_muted', message: expect.stringContaining('con tu nombre') });
    await send(dani, abierto, 'Con mi nombre sí puedo');
    await mod(ana, { action: 'unmute' });
    await say(dani, 'Volví');
    if (localDb) {
      const { pool } = await import('../src/db.ts');
      const seen = JSON.stringify((await pool.query("SELECT * FROM audit_events WHERE action LIKE 'anon.message%' AND target_id = $1", [m.id])).rows);
      expect(seen).toContain(ana.id);
      expect(seen).not.toContain(dani.id);
    }
  });

  it('reportar un alias se puede; bloquear «Anónimo» no, porque escondería a todos', async () => {
    const m = await say(beto, 'Esto merece un reporte');
    expect(await ok(caro, '/reports', { messageId: m.id, userId: ANON_USER_ID, reason: 'Acoso' })).toEqual({ id: expect.any(String) });
    expect((await fails(caro, 400, `/blocks/${ANON_USER_ID}`, {}, 'PUT')).error.message).toContain('pausar ese alias');
    expect((await ok<{ userIds: string[] }>(caro, '/blocks')).userIds).toEqual([]);
  });

  it('un hilo, un sidechat o una tarea que salen de un alias no lo suman ni dicen quién es', async () => {
    const m = await say(beto, '¿Y si lo hablamos aparte?'), alias = m.anon!.name;
    const lead = await ok(caro, `/conversations/${abierto}/derive`, { messageId: m.id, kind: 'directive', name: 'Con quien administra' });
    const thread = (await boot(caro)).conversations.find((c) => c.id === lead.id)!;
    expect([...thread.memberIds].sort()).toEqual([caro.id, ana.id].sort());
    const side = await ok(ana, `/conversations/${abierto}/side`, { messageId: m.id, userIds: [caro.id] });
    const first = (await messages(caro, side.id))[0]!;
    expect(first.body).toContain(alias);
    hides(first, beto);
    await fails(ana, 403, `/conversations/${abierto}/side`, { messageId: m.id, userIds: [ANON_USER_ID] });
    const task = await ok(ana, `/conversations/${abierto}/issues`, { title: 'Hablarlo aparte', originMessageId: m.id });
    hides(task, beto);
    expect((await ok(ana, `/issues/${task.id}`)).issue).toMatchObject({ requestedBy: ANON_USER_ID, createdBy: ana.id });
    // Lo que dejan escrito en el grupo tampoco.
    hides((await messages(dani, abierto)).slice(-6).filter((x) => x.kind === 'system'), beto);
  });

  it('una respuesta pendiente se contesta con el nombre: lo anónimo no la cumple, y tampoco se frena por ella', async () => {
    const c = await ok(ana, '/communities', { name: 'Con respuesta', memberIds: [beto, caro, dani, eva].map((m) => m.id), groups: [{ name: 'Charlas', access: 'everyone', anon: true }] });
    const g = c.conversationIds[0];
    const q = await send(ana, g, '¿Quién viene el viernes?', { ask: { kind: 'answer' } });
    // Si el alias se callara hasta que Beto conteste, quien preguntó sabría de quién es.
    await say(beto, 'La verdad qué pereza', {}, g);
    await say(beto, 'Citándolo tampoco cuenta', { replyTo: q.id }, g);
    const owes = async () => (await boot(beto)).conversations.find((x) => x.id === g)!.asks?.map((x) => x.messageId) ?? [];
    expect(await owes()).toEqual([q.id]);
    // Con su nombre sí tiene que contestar primero.
    expect((await fails(beto, 409, `/conversations/${g}/messages`, { body: 'Otra cosa', clientMessageId: randomUUID(), showsAsks: true })).error.details).toMatchObject({ reason: 'answer_required' });
    await send(beto, g, 'Yo voy', { replyTo: q.id });
    expect(await owes()).toEqual([]);
  });
});

describe('en un grupo que no es de una comunidad', () => {
  const let_ = (a: Actor, conv: string, on: boolean, status = 200) => ok(a, `/anon/conversations/${conv}`, { on }, 'PUT', status);
  it('lo permite quien lo administra, apagado de entrada, y queda dicho en el chat', async () => {
    const g = await group(ana, 'Toda la empresa', [beto, caro, dani, eva]);
    expect((await chat(beto, g))!.anonAllowed).toBeUndefined();
    await cant(beto, 409, 'todavía no', {}, g);
    await let_(beto, g, true, 403); await let_(otto, g, true, 404);
    await let_(ana, g, true); await let_(ana, g, true);
    for (const who of [ana, beto]) expect((await chat(who, g))!.anonAllowed).toBe(true);
    // Una versión de antes muestra el texto tal cual; una sola vez aunque se repita.
    expect((await messages(beto, g)).filter((m) => m.kind === 'system' && m.body === ANON_NOTICE.on)).toHaveLength(1);
    const m = await say(beto, 'En un grupo de siempre', {}, g);
    const seen = await message(caro, g, m.id);
    expect(seen).toMatchObject({ authorId: ANON_USER_ID, anon: m.anon });
    hides(seen, beto);
    // Aquí también se cuida: quitar el mensaje o pausar el alias, sin saber de quién es.
    await ok(ana, `/anon/messages/${m.id}/moderate`, { action: 'mute', days: 1 });
    expect((await cant(beto, 403, 'insisto', {}, g)).error.code).toBe('anon_muted');
    await ok(ana, `/anon/messages/${m.id}/moderate`, { action: 'unmute' });
    await let_(ana, g, false);
    expect((await chat(beto, g))!.anonAllowed).toBeUndefined();
    await cant(beto, 409, 'ya no', {}, g);
    expect((await messages(beto, g)).at(-1)).toMatchObject({ kind: 'system', body: ANON_NOTICE.off });
    expect((await message(caro, g, m.id)).anon).toBeTruthy();
  });

  it('también en un chat armado con varias personas, que no tiene espacio: ahí cuentan las del chat', async () => {
    const few = (await ok(ana, '/chats', { userIds: [beto, caro].map((x) => x.id), name: 'Tres' })).id, many = (await ok(ana, '/chats', { userIds: [beto, caro, dani, eva].map((x) => x.id), name: 'Cinco' })).id;
    await let_(ana, few, true); await let_(ana, many, true);
    expect((await me(beto, few)).missing).toBe(2);
    expect((await cant(beto, 409, 'somos tres', {}, few)).error.code).toBe('anon_few_people');
    expect((await me(beto, many)).missing).toBe(0);
    const m = await say(beto, 'Somos cinco', {}, many);
    hides(await message(caro, many, m.id), beto);
    await ok(beto, `/anon/messages/${m.id}`, undefined, 'DELETE');
  });

  it('entre empresas cuenta la gente del grupo; en un directo, un hilo o un grupo de comunidad, no va por aquí', async () => {
    const made = await ok(ana, '/groups', { name: 'Mesa', target: { kind: 'company', companyName: 'Otto Mesa' }, memberIds: [beto.id, caro.id, dani.id] });
    const g: string = made.conversationId;
    await let_(ana, g, true);
    expect((await me(beto, g)).missing).toBe(1);
    const inv = await ok(ana, `/workspaces/${made.workspaceId}/invitations`, { email: mail('Otto'), role: 'member', conversationIds: [g], expiresInDays: 7, history: 'all' });
    await ok(otto, `/invitations/${inv.token}/accept`, {});
    expect((await me(otto, g)).missing).toBe(0);
    const m = await say(otto, 'Desde la otra empresa', {}, g);
    hides(await message(ana, g, m.id), otto);
    // Ni la otra empresa se dice: solo el alias.
    expect(JSON.stringify(await message(ana, g, m.id))).not.toContain(otto.orgId);

    await let_(ana, await direct(ana, beto), true, 403);
    const first = await send(ana, g, 'Abro un hilo');
    const thread = await ok(ana, `/conversations/${g}/derive`, { messageId: first.id, kind: 'same', name: 'Aparte' });
    await let_(ana, thread.id, true, 400);
    expect((await fails(ana, 400, `/anon/conversations/${normal}`, { on: true }, 'PUT')).error.message).toContain('Quién entra');
  });

  it('quien supervisa por la empresa lee el alias y nada más', async () => {
    const g = await group(beto, 'Sin Ana', [caro, dani, eva]);
    await let_(beto, g, true);
    const fran = await colleague(ana, 'Fran');
    await ok(beto, `/conversations/${g}/members`, { userIds: [fran.id] });
    const m = await say(caro, 'Lo que piensa el equipo', {}, g);
    const seen = (await messages(ana, g)).find((x) => x.id === m.id)!;
    expect(seen.anon).toEqual(m.anon);
    hides(seen, caro);
    await fails(ana, 404, `/anon/conversations/${g}/me`);
  });
});

describe('el alias cambia cada día, y a los días se borra de quién era', () => {
  /** Lo de ese grupo pasó hace `n` días. */
  async function later(conv: string, n: number) {
    const { pool } = await import('../src/db.ts');
    const id = (await pool.query('SELECT id FROM anon_rooms WHERE conversation_id = $1', [conv])).rows[0].id;
    for (const t of ['anon_days', 'anon_aliases', 'anon_mutes']) await pool.query(`UPDATE ${t} SET day = day - $2::int WHERE room_id = $1`, [id, n]);
    return id as string;
  }
  const forget = async () => (await import('../src/modules/anon-chat.ts')).forgetDays();
  const fresh = async (name: string) => (await ok(ana, `/communities/${com}/groups`, { name, access: 'everyone', anon: true })).conversationId as string;

  it('mañana salgo con otro, pero lo de ayer lo sigo reconociendo, corrigiendo y borrando', async () => {
    if (!localDb) return;
    const g = await fresh('Cada día');
    const ayer = await say(beto, 'Lo dije ayer', {}, g), otra = await say(caro, 'Y yo también', {}, g);
    await later(g, 1);
    const hoy = await say(beto, 'Lo digo hoy', {}, g);
    expect(hoy.anon!.key).not.toBe(ayer.anon!.key);
    expect(hoy.anon!.name).not.toBe(ayer.anon!.name);
    const mio = await me(beto, g);
    expect(mio.alias.key).toBe(hoy.anon!.key);
    expect([...mio.mine].sort()).toEqual([ayer.anon!.key, hoy.anon!.key].sort());
    expect((await me(caro, g)).mine).toEqual([otra.anon!.key]);
    await ok(beto, `/anon/messages/${ayer.id}`, { body: 'Lo dije ayer, corregido' }, 'PATCH');
    await fails(caro, 403, `/anon/messages/${ayer.id}`, undefined, 'DELETE');
    // Reintentar uno que alcanzó a salir ayer no lo repite, aunque hoy el alias sea otro.
    const clientMessageId = randomUUID(), send1 = () => ok(beto, `/anon/conversations/${g}/messages`, { clientMessageId, body: 'A medianoche' });
    const one = await send1(); await later(g, 1);
    expect(await send1()).toMatchObject({ duplicate: true, message: { id: one.message.id } });
  });

  it('una pausa vale para el alias de mañana', async () => {
    if (!localDb) return;
    const g = await fresh('Con pausa'), m = await say(dani, 'Me pasé', {}, g);
    await ok(ana, `/anon/messages/${m.id}/moderate`, { action: 'mute', days: 30 });
    await later(g, 1);
    expect((await cant(dani, 403, 'con otro alias', {}, g)).error.code).toBe('anon_muted');
    await say(eva, 'A mí no me pausaron', {}, g);
    await later(g, ANON_KEEP_DAYS + 3); await forget();
    // Mientras dure la pausa se conserva lo de ese día, o dejaría de valer. Al quitarla, se va.
    expect((await me(dani, g)).mutedUntil).toBeTruthy();
    await ok(ana, `/anon/messages/${m.id}/moderate`, { action: 'unmute' });
    await forget();
    expect((await me(dani, g)).mine).toEqual([]);
  });

  it('pasados los días, ni con la clave del servidor se sabe quién fue', async () => {
    if (!localDb) return;
    const { pool } = await import('../src/db.ts');
    const g = await fresh('Sin rastro'), m = await say(beto, 'Esto se queda sin dueño', {}, g);
    const id = await later(g, ANON_KEEP_DAYS);
    await forget();
    expect((await me(beto, g)).mine).toEqual([m.anon!.key]);
    await later(g, 1); await forget();
    // La sal de ese día ya no está: la huella no se puede volver a calcular para nadie.
    expect((await pool.query('SELECT count(*)::int AS n FROM anon_days WHERE room_id = $1 AND day < (now() - interval \'2 days\')::date', [id])).rows[0].n).toBe(0);
    expect((await me(beto, g)).mine).toEqual([]);
    expect((await fails(beto, 403, `/anon/messages/${m.id}`, undefined, 'DELETE')).error).toMatchObject({ message: expect.stringContaining('nadie puede saber'), details: { reason: 'anon_old' } });
    expect((await fails(ana, 409, `/anon/messages/${m.id}/moderate`, { action: 'mute' })).error.details).toMatchObject({ reason: 'anon_old' });
    // El mensaje sigue ahí con su alias, y quien administra lo puede quitar.
    expect(await message(caro, g, m.id)).toMatchObject({ body: 'Esto se queda sin dueño', anon: m.anon });
    await ok(ana, `/anon/messages/${m.id}/moderate`, { action: 'remove' });
  });

  it('en el teléfono no le suena su propio mensaje, y si ya no se sabe de quién es, a nadie', async () => {
    if (!localDb) return;
    const { notWrittenBy } = await import('../src/modules/anon-chat.ts');
    const g = await fresh('Avisos del alias'), m = await say(beto, 'Uno más', {}, g), all = [ana, beto, caro].map((a) => ({ user_id: a.id }));
    expect((await notWrittenBy(m.anon!.key, all)).map((x) => x.user_id)).toEqual([ana.id, caro.id]);
    await later(g, ANON_KEEP_DAYS + 1); await forget();
    expect(await notWrittenBy(m.anon!.key, all)).toEqual([]);
  });
});
