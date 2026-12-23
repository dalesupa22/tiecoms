/**
 * Escribir con un alias en un grupo normal, de una comunidad o no (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): cada quien escoge
 * si va con su nombre o en anónimo. El mensaje queda a nombre de la cuenta «Anónimo» (ANON_USER_ID), una sola para todas
 * las personas, con el alias al lado.
 *
 * Vive de las mismas reglas de anon.ts, y además:
 *  - El alias cambia cada día (a las 4 de la mañana, para no partir la noche): lo que alguien dijo ayer no se puede juntar con
 *    lo de hoy. Cada día tiene su propia sal (anon_days), y a los ANON_KEEP_DAYS días se borra: desde ahí nadie puede saber
 *    de quién era un mensaje, tampoco quien opera los servidores con la clave. Por eso ya no se corrige ni se borra.
 *  - La persona sigue en la lista del grupo. Sacarla diría quién es por descarte.
 *  - En la misma transacción no se toca nada a su nombre (cursor de lectura, avisos a su cuenta, auditoría): la hora la delataría.
 *  - Solo texto y citar a alguien. Un archivo, una nota de voz, una mención o una tarea llevan o dejan rastro de quién es.
 *  - Un mensaje anónimo no cumple con una respuesta pendiente (esa va con el nombre), pero tampoco espera por ella: un alias
 *    que se calla mientras alguien debe algo, y vuelve cuando esa persona contesta, dice quién es.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { z } from 'zod';
import { ANON_KEEP_DAYS, ANON_USER_ID, type AnonMeDTO, type AnonMessageInput, type AnonMessageModerateInput, type MessageDTO } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { audit, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { aliasFrom, aliasOf, authorKey, ensureWritable, missing, mutedUntil, ROOM, type Room } from './anon.ts';
import { LETS_ANON, letAnon } from './anon-rooms.ts';
import { indexLinks } from './links.ts';
import { appendEvent, appendMessage, contentHash, queuePreview, toMessageDTO, wipeMessage, withAlias } from './messages.ts';
import { scopeChanged } from './workspaces.ts';

/** El lugar de la persona en el grupo. `on`: ahora mismo se puede escribir en anónimo. */
async function seat(c: Db, userId: string, conversationId: string, need: 'post' | 'manage', lock = false) {
  await conversationAccess(c, userId, conversationId, need, lock);
  const r = (await c.query(
    `SELECT ${ROOM}, r.archived_at IS NULL AS allowed, co.anon_words FROM anon_rooms r LEFT JOIN communities co ON co.workspace_id = r.community_id WHERE r.conversation_id = $1`, [conversationId])).rows[0];
  if (!r) throw conflict('En este grupo se escribe con el nombre');
  return { room: r as Room, on: r.allowed as boolean, words: (r.anon_words ?? []) as string[] };
}

// ---------- El alias de cada día ----------
const TODAY = "((now() AT TIME ZONE 'America/Bogota') - interval '4 hours')::date";
/** Mi alias de hoy. La sal del día se crea la primera vez que alguien la necesita, y no dice quién fue. */
async function mine(c: Tx, room: Room, userId: string, save = true) {
  const find = async () => (await c.query(`SELECT day::text, salt FROM anon_days WHERE room_id = $1 AND day = ${TODAY}`, [room.id])).rows[0] as { day: string; salt: Buffer } | undefined;
  let day = await find();
  if (!day) {
    await c.query(`INSERT INTO anon_days (room_id, day, salt) VALUES ($1, ${TODAY}, $2) ON CONFLICT DO NOTHING`, [room.id, randomBytes(32)]);
    day = (await find())!;
  }
  return aliasOf(c, room.id, authorKey(day, userId), save, day.day);
}
/** De quién es un alias, mientras la sal de su día exista. */
interface Owner { author_key: string; day: string | null; salt: Buffer | null }
const ownerOf = async (c: Db, aliasId: string) =>
  (await c.query('SELECT al.author_key, al.day::text, d.salt FROM anon_aliases al LEFT JOIN anon_days d ON d.room_id = al.room_id AND d.day = al.day WHERE al.id = $1', [aliasId])).rows[0] as Owner | undefined;
const isMine = (o: Owner | undefined, userId: string) => !!o?.salt && authorKey({ salt: o.salt }, userId) === o.author_key;
/** Un aviso es de estos días o no sale: se le quita a quien lo escribió. Si ya no se puede saber, nadie lo recibe: mejor sin aviso que delatar a alguien. */
export async function notWrittenBy<T extends { user_id: string }>(aliasId: string, people: T[]): Promise<T[]> {
  const o = await ownerOf(pool, aliasId);
  return o?.salt ? people.filter((p) => !isMine(o, p.user_id)) : [];
}
/** Cada hora: se borra lo que permite saber de quién era un alias de hace días. Una pausa lo conserva hasta que termina, o dejaría de valer. */
export async function forgetDays(): Promise<number> {
  await pool.query('DELETE FROM anon_mutes WHERE day IS NOT NULL AND until < now()');
  return (await pool.query(`DELETE FROM anon_days d WHERE d.day < ${TODAY} - $1::int AND NOT EXISTS (SELECT 1 FROM anon_mutes m WHERE m.room_id = d.room_id AND m.day = d.day)`, [ANON_KEEP_DAYS])).rowCount ?? 0;
}

/** Permitirlo, o quitarlo, en un grupo que no es de una comunidad. Los de una comunidad lo tienen junto a quién entra (communities.ts). */
export async function allow(userId: string, conversationId: string, on: boolean) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, conversationId, 'manage', true);
    const g = (await c.query(
      `SELECT parent_conversation_id IS NOT NULL AS derived, EXISTS (SELECT 1 FROM communities WHERE workspace_id = c.workspace_id) AS community, ${LETS_ANON('c.id')} AS now FROM conversations c WHERE c.id = $1`, [conversationId])).rows[0];
    if (!['group', 'internal', 'multi'].includes(a.kind) || g.derived) throw badRequest('Solo se puede escribir en anónimo en un grupo');
    if (g.community) throw badRequest('En una comunidad se cambia en «Quién entra» de ese grupo');
    if (g.now === on) return { ok: true };
    await letAnon(c, conversationId, on, null, userId);
    await audit(c, userId, 'conversation.anon_changed', { type: 'conversation', id: conversationId, workspaceId: a.workspaceId }, { on });
    const people = await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL', [conversationId]);
    await scopeChanged(c, people.rows.map((r) => r.user_id), 'conversation.anon_changed');
    return { ok: true };
  });
}

/** Con qué alias salgo hoy aquí, y cuáles de los últimos días son míos. También cuando ya no se puede escribir en anónimo, para reconocer lo de antes. */
export async function me(userId: string, conversationId: string): Promise<AnonMeDTO> {
  return tx(async (c) => {
    const { room } = await seat(c, userId, conversationId, 'post');
    const alias = await mine(c, room, userId, false);
    const keys = (await c.query('SELECT salt FROM anon_days WHERE room_id = $1', [room.id])).rows.map((d) => authorKey(d, userId));
    const { rows } = await c.query('SELECT id FROM anon_aliases WHERE room_id = $1 AND author_key = ANY($2)', [room.id, keys]);
    return { alias: aliasFrom(alias.id, alias.code), mine: rows.map((r) => r.id), missing: await missing(c, room), mutedUntil: (await mutedUntil(c, room, userId))?.toISOString() ?? null };
  });
}

const find = async (c: Db, conversationId: string, clientMessageId: string) =>
  (await c.query('SELECT * FROM messages WHERE conversation_id = $1 AND author_id = $2 AND client_message_id = $3', [conversationId, ANON_USER_ID, clientMessageId])).rows[0];

export async function send(userId: string, conversationId: string, input: z.output<typeof AnonMessageInput>): Promise<{ message: MessageDTO; duplicate: boolean }> {
  return tx(async (c) => {
    // El grupo queda bloqueado: dos reintentos del mismo mensaje pasan uno detrás del otro.
    const { room, on, words } = await seat(c, userId, conversationId, 'post', true);
    const sent = await find(c, conversationId, input.clientMessageId);
    if (sent) {
      if (!sent.anon || !isMine(await ownerOf(c, sent.anon.key), userId) || sent.body !== input.body) throw conflict('clientMessageId reutilizado con otro contenido');
      return { message: toMessageDTO(sent), duplicate: true };
    }
    if (!on) throw conflict('En este grupo ya no se puede escribir en anónimo');
    await ensureWritable(c, room, words, userId, input.body);
    const alias = await mine(c, room, userId);
    if (input.replyTo && !(await c.query('SELECT 1 FROM messages WHERE id = $1 AND conversation_id = $2', [input.replyTo, conversationId])).rowCount) throw badRequest('El mensaje citado no está en esta conversación');
    if (input.topicId && !(await c.query('SELECT 1 FROM conversation_topics WHERE id = $1 AND conversation_id = $2 AND archived_at IS NULL', [input.topicId, conversationId])).rowCount) throw badRequest('Ese tema no está activo en esta conversación');
    const m = await appendMessage(c, {
      conversationId, authorId: ANON_USER_ID, body: input.body, clientMessageId: input.clientMessageId, replyTo: input.replyTo ?? null, topicId: input.topicId ?? null, hash: contentHash(input.body), extra: withAlias(aliasFrom(alias.id, alias.code)),
    });
    await indexLinks(c, { id: m.id, conversation_id: conversationId, seq: m.seq, author_id: ANON_USER_ID, body: input.body, created_at: m.createdAt });
    await queuePreview(c, m.id, input.body);
    return { message: m, duplicate: false };
  });
}

/** Un mensaje anónimo que sigue ahí, y el lugar de la persona en su grupo. */
async function anonymous(c: Tx, userId: string, messageId: string, need: 'post' | 'manage') {
  const m = (await c.query('SELECT * FROM messages WHERE id = $1 AND anon IS NOT NULL', [messageId])).rows[0];
  if (!m) throw notFound('Mensaje');
  const s = await seat(c, userId, m.conversation_id, need, true);
  return { m, ...s, owner: await ownerOf(c, m.anon.key) };
}
const ownOnly = (o: Owner | undefined, userId: string, what: string) => {
  if (!isMine(o, userId)) throw forbidden(o?.salt ? what : `Pasaron más de ${ANON_KEEP_DAYS} días: ya nadie puede saber de quién es ese mensaje`, o?.salt ? undefined : { reason: 'anon_old' });
};

/** Lo que se corrige o se quita en anónimo tampoco queda en el historial del chat: ahí seguiría escrito justo lo que delataba a la persona. */
const forgetText = (c: Tx, m: { id: string; conversation_id: string; seq: number }) => c.query(
  // Cada mensaje es también un evento: los suyos nunca van antes de su número.
  `UPDATE conversation_events SET payload = jsonb_set(payload #- '{message,displayBody}' #- '{message,linkPreview}' #- '{message,linkPreviews}', '{message,body}', '""')
    WHERE conversation_id = $1 AND event_seq >= $2 AND message_id = $3 AND payload->'message'->>'body' <> ''`, [m.conversation_id, m.seq, m.id]);

export async function edit(userId: string, messageId: string, body: string): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const { m, room, words, owner } = await anonymous(c, userId, messageId, 'post');
    ownOnly(owner, userId, 'Solo lo edita quien lo escribió');
    if (m.deleted_at) throw conflict('El mensaje ya fue eliminado');
    await ensureWritable(c, room, words, userId, body);
    const { rows } = await c.query('UPDATE messages SET body = $2, body_sha256 = $3, edited_at = now(), link_preview = NULL, link_previews = NULL WHERE id = $1 RETURNING *', [messageId, body, createHash('sha256').update(body, 'utf8').digest()]);
    await indexLinks(c, rows[0]);
    await queuePreview(c, messageId, body);
    await forgetText(c, m);
    const message = toMessageDTO(rows[0]);
    await appendEvent(c, m.conversation_id, { type: 'message.updated', conversationId: m.conversation_id, message }, messageId);
    return { message };
  });
}

export async function remove(userId: string, messageId: string): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const { m, owner } = await anonymous(c, userId, messageId, 'post');
    ownOnly(owner, userId, 'Solo lo borra quien lo escribió');
    await forgetText(c, m);
    return { message: m.deleted_at ? toMessageDTO(m) : await wipeMessage(c, m) };
  });
}

/** Cuidar el grupo sin saber de quién es: quitar el mensaje, o dejar ese alias sin poder escribir unos días. */
export async function moderate(userId: string, messageId: string, input: z.infer<typeof AnonMessageModerateInput>) {
  return tx(async (c) => {
    const { m, room, owner } = await anonymous(c, userId, messageId, 'manage');
    if (input.action === 'remove') { await forgetText(c, m); if (!m.deleted_at) await wipeMessage(c, m); }
    else if (!owner?.salt) throw conflict(`Ese mensaje tiene más de ${ANON_KEEP_DAYS} días: ya nadie puede saber de quién es. Puedes quitarlo`, { reason: 'anon_old' });
    else if (input.action === 'unmute') await c.query('DELETE FROM anon_mutes WHERE room_id = $1 AND author_key = $2', [room.id, owner.author_key]);
    else await c.query(
      'INSERT INTO anon_mutes (room_id, author_key, day, until) VALUES ($1,$2,$3, now() + make_interval(days => $4)) ON CONFLICT (room_id, author_key) DO UPDATE SET until = EXCLUDED.until', [room.id, owner.author_key, owner.day, input.days ?? 7]);
    await audit(c, userId, `anon.message_${input.action}`, { type: 'message', id: messageId, workspaceId: room.community_id ?? undefined }, input.action === 'mute' ? { days: input.days ?? 7 } : {});
    return { ok: true };
  });
}
