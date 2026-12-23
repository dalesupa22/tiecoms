/**
 * Confirmar recibido y respuesta obligatoria (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md).
 *
 * Un mensaje puede pedir que confirmen que lo recibieron o que lo contesten. A quien se lo piden no puede seguir
 * escribiendo en ese chat hasta que lo haga (o diga que no puede ahora). Eso se exige solo en lo que la persona escribe
 * (HTTP y socket) desde una app que muestra lo que le piden (`showsAsks`): las anteriores, los programados, los agentes, gg y
 * las integraciones no se frenan.
 *
 * El resumen («3 de 5») viaja dentro del mensaje (messages.ask) con message.updated, como las reacciones. Cuándo lo vio
 * cada quien y la nota de quien no pudo contestar solo los ve quien lo pidió o administra el chat.
 */
import { ASK_PEOPLE_MAX, type AskDTO, type AskHow, type AskInput, type AskKind, type AskProofDTO, type MessageDTO, type PendingAskDTO } from '@tiecoms/contracts';
import { conversationAccess, type ConversationAccess } from '../access.ts';
import { audit, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { sha256 } from '../security.ts';
import { appendEvent, forViewer, toMessageDTO, withMine } from './messages.ts';

/** Mensajes con algo pendiente que una misma persona puede tener a la vez en un chat (sin contar los de «siempre»). */
export const OPEN_ASKS_MAX = 5;
/** Reacciones que valen como «Recibido» en las versiones que aún no traen el botón. */
const RECEIPT_EMOJI = new Set(['👍', '✅', '👌', '✔️', '✔', '🆗', '🫡']);
export const isReceiptEmoji = (emoji: string) => RECEIPT_EMOJI.has(emoji.replace(/[\u{1F3FB}-\u{1F3FF}]/u, ''));

const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
/** Lo que se alcanza a leer de un mensaje: su texto o, si solo trae adjuntos, de qué son. */
const EXCERPT = `COALESCE(NULLIF(left(COALESCE(am.display_body, am.body), 140), ''), CASE
  WHEN am.attachments->0->>'kind' = 'voice' THEN '🎤' WHEN am.attachments->0->>'contentType' LIKE 'image/%' THEN '📷'
  WHEN am.attachments->0->>'contentType' LIKE 'video/%' THEN '🎬' ELSE '📎 ' || COALESCE(am.attachments->0->>'name', '') END)`;
/** Lo pendiente de una persona: ni retirado, ni borrado, ni anterior al historial que puede ver, ni de alguien con quien hay un bloqueo. */
const pendingFrom = (user: string) => `message_ask_people p
  JOIN message_asks a ON a.message_id = p.message_id AND a.withdrawn_at IS NULL
  JOIN messages am ON am.id = a.message_id AND am.deleted_at IS NULL
  JOIN conversation_memberships cm ON cm.conversation_id = a.conversation_id AND cm.user_id = p.user_id AND cm.removed_at IS NULL AND a.seq > cm.history_from_seq
 WHERE p.user_id = ${user} AND p.done_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = p.user_id AND b.blocked_id = a.author_id) OR (b.blocker_id = a.author_id AND b.blocked_id = p.user_id))`;
const PENDING_JSON = `jsonb_strip_nulls(jsonb_build_object('messageId', a.message_id, 'seq', a.seq, 'authorId', a.author_id, 'kind', a.kind,
  'excerpt', ${EXCERPT}, 'createdAt', ${ISO('am.created_at')}, 'auto', CASE WHEN a.auto THEN true END, 'poll', CASE WHEN am.poll IS NOT NULL THEN true END))`;

/** Todo lo que me piden, por chat (para el arranque de la cuenta). */
export async function pendingByConversation(userId: string): Promise<Map<string, PendingAskDTO[]>> {
  const { rows } = await pool.query(`SELECT a.conversation_id, jsonb_agg(${PENDING_JSON} ORDER BY a.seq) AS asks FROM ${pendingFrom('$1')} GROUP BY a.conversation_id`, [userId]);
  return new Map(rows.map((r) => [r.conversation_id as string, r.asks as PendingAskDTO[]]));
}

async function pendingIn(db: Db, userId: string, conversationId: string): Promise<PendingAskDTO[]> {
  const { rows } = await db.query(`SELECT ${PENDING_JSON} AS ask FROM ${pendingFrom('$1')} AND p.conversation_id = $2 ORDER BY a.seq`, [userId, conversationId]);
  return rows.map((r) => r.ask as PendingAskDTO);
}

/** Le cuenta a cada persona qué le queda pendiente en ese chat. Un solo viaje aunque sean muchas. */
async function notifyPending(c: Tx, conversationId: string, userIds: string[]) {
  if (!userIds.length) return;
  await c.query(
    `INSERT INTO outbox (topic, payload)
     SELECT 'account.event', jsonb_build_object('userIds', jsonb_build_array(t.uid), 'event', jsonb_build_object('type', 'ask.updated', 'conversationId', $1::uuid,
       'asks', COALESCE((SELECT jsonb_agg(${PENDING_JSON} ORDER BY a.seq) FROM ${pendingFrom('t.uid')} AND p.conversation_id = $1), '[]'::jsonb)))
       FROM unnest($2::uuid[]) AS t(uid)`, [conversationId, userIds]);
  await c.query("SELECT pg_notify('tiecoms_outbox', '')");
}

// ---------- Pedir ----------
export interface AskDraft { kind: AskKind; forAll: boolean; auto: boolean; ids: string[]; unseen: boolean }

/**
 * En un grupo donde se escribe (o se escribió) también en anónimo no se anota ni se cuenta quién vio qué: la hora diría quién
 * acababa de entrar cuando salió un mensaje con alias. En SQL, sobre `message_asks a`.
 */
const NO_SEEN = 'EXISTS (SELECT 1 FROM anon_rooms ar WHERE ar.conversation_id = a.conversation_id)';

/** A quiénes se les pide. Los bots y quienes me bloquearon no cuentan; quien no puede escribir ahí no puede contestar. */
export async function draftAsk(c: Tx, a: ConversationAccess, authorId: string, input: AskInput): Promise<AskDraft | null> {
  const { rows } = await c.query(
    `SELECT cm.user_id, cm.can_post FROM conversation_memberships cm
       JOIN users u ON u.id = cm.user_id AND u.kind = 'human' AND u.disabled_at IS NULL
       LEFT JOIN workspace_memberships wm ON wm.workspace_id = $3 AND wm.user_id = cm.user_id
      WHERE cm.conversation_id = $1 AND cm.removed_at IS NULL AND cm.user_id <> $2
        AND ($3::uuid IS NULL OR (wm.user_id IS NOT NULL AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())))
        AND NOT EXISTS (SELECT 1 FROM user_blocks b WHERE (b.blocker_id = cm.user_id AND b.blocked_id = $2) OR (b.blocker_id = $2 AND b.blocked_id = cm.user_id))
      ORDER BY cm.joined_at`, [a.id, authorId, a.workspaceId]);
  const wanted = input.userIds ? new Set(input.userIds) : null;
  const here = wanted ? rows.filter((r) => wanted.has(r.user_id)) : rows;
  if (wanted && here.length !== wanted.size) throw badRequest('Solo se lo puedes pedir a quienes están en el chat');
  const able = input.kind === 'answer' ? here.filter((r) => r.can_post) : here;
  if (!able.length) {
    // «Siempre» en un chat donde ya no queda a quién: el mensaje sale normal.
    if (input.auto) return null;
    throw badRequest(here.length ? 'Aquí solo escribe quien administra: pide confirmar recibido' : 'No hay a quién pedírselo en este chat');
  }
  if (!input.auto) {
    const open = await c.query(
      `SELECT count(*)::int AS n FROM message_asks a WHERE a.conversation_id = $1 AND a.author_id = $2 AND a.withdrawn_at IS NULL AND NOT a.auto
          AND EXISTS (SELECT 1 FROM message_ask_people p WHERE p.message_id = a.message_id AND p.done_at IS NULL)`, [a.id, authorId]);
    if (open.rows[0].n >= OPEN_ASKS_MAX) throw conflict(`Ya tienes ${OPEN_ASKS_MAX} mensajes esperando respuesta en este chat. Retira alguno para pedir otro`);
  }
  const unseen = !!(await c.query('SELECT 1 FROM anon_rooms WHERE conversation_id = $1', [a.id])).rowCount;
  return { kind: input.kind, forAll: !wanted, auto: !!input.auto, ids: able.map((r) => r.user_id), unseen };
}

/** Recién enviada: nadie la ha visto. */
export const freshAsk = (d: AskDraft): AskDTO => ({
  kind: d.kind, forAll: d.forAll, total: d.ids.length, done: 0, declined: 0, seen: 0, ...(d.unseen ? { seenHidden: true } : {}), ...(d.auto ? { auto: true } : {}), withdrawnAt: null,
  ...(d.ids.length <= ASK_PEOPLE_MAX ? { people: d.ids.map((userId) => ({ userId, doneAt: null, how: null })) } : {}),
});

export async function saveAsk(c: Tx, m: MessageDTO, d: AskDraft) {
  await c.query('INSERT INTO message_asks (message_id, conversation_id, seq, author_id, kind, for_all, auto) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [m.id, m.conversationId, m.seq, m.authorId, d.kind, d.forAll, d.auto]);
  await c.query('INSERT INTO message_ask_people (message_id, user_id, conversation_id) SELECT $1, u, $2 FROM unnest($3::uuid[]) AS u', [m.id, m.conversationId, d.ids]);
  await notifyPending(c, m.conversationId, d.ids);
}

// ---------- Resumen ----------
export async function loadAsk(db: Db, messageId: string): Promise<AskDTO | null> {
  const { rows } = await db.query(
    `SELECT a.kind, a.for_all, a.auto, ${ISO('a.withdrawn_at')} AS withdrawn_at, ${NO_SEEN} AS no_seen, s.* FROM message_asks a, LATERAL (
       SELECT count(*)::int AS total, count(*) FILTER (WHERE p.done_at IS NOT NULL AND p.how <> 'declined')::int AS done,
              count(*) FILTER (WHERE p.how = 'declined')::int AS declined, count(p.seen_at)::int AS seen,
              CASE WHEN count(*) <= $2 THEN jsonb_agg(jsonb_build_object('userId', p.user_id, 'doneAt', ${ISO('p.done_at')}, 'how', p.how, 'replyId', p.reply_id)
                ORDER BY p.done_at NULLS LAST, p.user_id) END AS people
         FROM message_ask_people p WHERE p.message_id = a.message_id) s
      WHERE a.message_id = $1`, [messageId, ASK_PEOPLE_MAX]);
  const r = rows[0];
  if (!r) return null;
  return {
    kind: r.kind, forAll: r.for_all, total: r.total, done: r.done, declined: r.declined, seen: r.no_seen ? 0 : r.seen, ...(r.no_seen ? { seenHidden: true } : {}), ...(r.auto ? { auto: true } : {}),
    withdrawnAt: r.withdrawn_at, ...(r.people ? { people: r.people } : {}),
  };
}

/** Guarda el resumen en el mensaje y, si `announce`, avisa a todos en el chat ('one': solo si se le pidió a una persona). */
async function refresh(c: Tx, conversationId: string, messageId: string, announce: boolean | 'one' = true): Promise<MessageDTO> {
  const ask = await loadAsk(c, messageId);
  const { rows } = await c.query('UPDATE messages SET ask = $2 WHERE id = $1 RETURNING *', [messageId, ask ? JSON.stringify(ask) : null]);
  const message = toMessageDTO(rows[0]);
  if (announce === 'one' ? ask?.total === 1 : announce) await appendEvent(c, conversationId, { type: 'message.updated', conversationId, message }, messageId);
  return message;
}

/** En qué voy yo en las peticiones con más gente de la que cabe en el mensaje. */
export async function myAskStates(db: Db, userId: string, messageIds: string[]): Promise<Map<string, 'pending' | 'done' | 'declined'>> {
  if (!messageIds.length) return new Map();
  const { rows } = await db.query('SELECT message_id, done_at, how FROM message_ask_people WHERE user_id = $1 AND message_id = ANY($2)', [userId, messageIds]);
  return new Map(rows.map((r) => [r.message_id as string, r.done_at ? (r.how === 'declined' ? 'declined' : 'done') : 'pending']));
}

// ---------- Exigir ----------
/** Lo que la persona escribe no sale mientras le deba algo a ese chat, salvo que sea justo la respuesta (citando el mensaje). */
export async function requireAnswered(c: Tx, userId: string, conversationId: string, replyTo: string | null | undefined) {
  const pending = await pendingIn(c, userId, conversationId);
  if (!pending.length || (replyTo && pending.some((p) => p.messageId === replyTo))) return;
  const first = pending[0]!;
  const author = (await c.query('SELECT name FROM users WHERE id = $1', [first.authorId])).rows[0]?.name ?? 'Alguien';
  const about = first.excerpt.length > 60 ? `${first.excerpt.slice(0, 59)}…` : first.excerpt;
  // «conflict» y no un código nuevo: las apps anteriores reintentan sin fin lo que no conocen y trabarían sus envíos.
  throw new ApiError(409, 'conflict', first.kind === 'answer'
    ? `${author} pide tu respuesta a «${about}». Respóndele citando ese mensaje para seguir escribiendo aquí`
    : `${author} pide que confirmes que recibiste «${about}». Reacciona con 👍 a ese mensaje para seguir escribiendo aquí`,
  { reason: 'answer_required', asks: pending });
}

/**
 * La persona cumplió con un mensaje. Devuelve false si no se lo pedían o ya había cumplido. Con `quiet`, quien llama
 * publica el mensaje (reaccionar y votar ya lo hacen).
 */
export async function doneBy(c: Tx, p: { userId: string; conversationId: string; messageId: string; how: AskHow; replyId?: string; replyText?: string; note?: string | null; quiet?: boolean }): Promise<boolean> {
  const { rows } = await c.query(
    `SELECT a.kind, a.auto, a.author_id, a.seq FROM message_ask_people p JOIN message_asks a ON a.message_id = p.message_id
      WHERE p.message_id = $1 AND p.user_id = $2 AND p.done_at IS NULL AND a.withdrawn_at IS NULL FOR UPDATE OF p`, [p.messageId, p.userId]);
  const ask = rows[0];
  if (!ask) return false;
  // Una reacción o un toque dicen que llegó, no contestan; «no puedo ahora» solo tiene sentido ante una pregunta.
  if (ask.kind === 'answer' && (p.how === 'reaction' || p.how === 'button')) return false;
  if (ask.kind === 'receipt' && p.how === 'declined') return false;
  let ids = [p.messageId];
  if (ask.auto) {
    // «Siempre»: contestar el último cubre los anteriores de la misma persona. Un «Recibido» no contesta una pregunta.
    const before = await c.query(
      `SELECT a.message_id FROM message_asks a JOIN message_ask_people p ON p.message_id = a.message_id AND p.user_id = $1 AND p.done_at IS NULL
        WHERE a.conversation_id = $2 AND a.author_id = $3 AND a.auto AND a.withdrawn_at IS NULL AND a.seq < $4 AND ($5 OR a.kind = 'receipt') ORDER BY a.seq`,
      [p.userId, p.conversationId, ask.author_id, ask.seq, ask.kind === 'answer']);
    ids = [...before.rows.map((r) => r.message_id as string), p.messageId];
  }
  await c.query(
    `UPDATE message_ask_people SET done_at = now(), seen_at = COALESCE(seen_at, now()), how = $3, reply_id = $4, reply_sha256 = $5, note = $6
      WHERE user_id = $1 AND message_id = ANY($2) AND done_at IS NULL`,
    [p.userId, ids, p.how, p.replyId ?? null, p.replyText !== undefined ? sha256(p.replyText) : null, p.note?.trim() || null]);
  for (const id of ids) await refresh(c, p.conversationId, id, !(p.quiet && id === p.messageId));
  await notifyPending(c, p.conversationId, [p.userId]);
  return true;
}

/** Un mensaje que pide algo y que la persona puede ver. */
async function askMessage(c: Tx, userId: string, messageId: string) {
  const { rows } = await c.query('SELECT m.*, a.kind AS ask_kind, a.withdrawn_at FROM messages m LEFT JOIN message_asks a ON a.message_id = m.id WHERE m.id = $1', [messageId]);
  const m = rows[0];
  if (!m) throw notFound('Mensaje');
  const access = await conversationAccess(c, userId, m.conversation_id, 'read', true);
  if (m.seq <= access.historyFromSeq || m.deleted_at || !m.ask_kind) throw notFound('Esa petición');
  return Object.assign(m, { access });
}

const reread = async (c: Tx, userId: string, messageId: string) =>
  (await withMine(c, userId, [forViewer(toMessageDTO((await c.query('SELECT * FROM messages WHERE id = $1', [messageId])).rows[0]), userId)]))[0]!;

/** «Recibido». Repetirlo no falla. */
export async function confirm(userId: string, messageId: string): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const m = await askMessage(c, userId, messageId);
    if (m.ask_kind !== 'receipt') throw badRequest('Ese mensaje pide una respuesta');
    await doneBy(c, { userId, conversationId: m.conversation_id, messageId, how: 'button' });
    return { message: await reread(c, userId, messageId) };
  });
}

/** «Confirmar los N»: todos los que esperan mi «Recibido» en ese chat. */
export async function confirmAll(userId: string, conversationId: string): Promise<{ confirmed: number; asks: PendingAskDTO[] }> {
  return tx(async (c) => {
    await conversationAccess(c, userId, conversationId, 'read', true);
    let confirmed = 0;
    for (const p of await pendingIn(c, userId, conversationId)) if (p.kind === 'receipt' && await doneBy(c, { userId, conversationId, messageId: p.messageId, how: 'button' })) confirmed++;
    return { confirmed, asks: await pendingIn(c, userId, conversationId) };
  });
}

/** «No puedo responder ahora»: libera el chat y quien preguntó lo ve, con la nota si la dejó. */
export async function decline(userId: string, messageId: string, note?: string): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const m = await askMessage(c, userId, messageId);
    if (m.ask_kind !== 'answer') throw badRequest('Ese mensaje solo pide confirmar que llegó');
    await doneBy(c, { userId, conversationId: m.conversation_id, messageId, how: 'declined', note });
    return { message: await reread(c, userId, messageId) };
  });
}

/** Quien lo pidió (o quien administra) lo retira: nadie más queda frenado. Lo que ya contestaron se conserva. */
export async function withdraw(userId: string, messageId: string): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const m = await askMessage(c, userId, messageId);
    if (m.author_id !== userId && !m.access.canManage) throw forbidden('Lo retira quien lo pidió o quien administra el chat');
    const done = await c.query('UPDATE message_asks SET withdrawn_at = now(), withdrawn_by = $2 WHERE message_id = $1 AND withdrawn_at IS NULL RETURNING message_id', [messageId, userId]);
    if (done.rowCount) {
      await refresh(c, m.conversation_id, messageId);
      const left = await c.query('SELECT user_id FROM message_ask_people WHERE message_id = $1 AND done_at IS NULL', [messageId]);
      await notifyPending(c, m.conversation_id, left.rows.map((r) => r.user_id));
      if (m.author_id !== userId) await audit(c, userId, 'message.ask_withdrawn', { type: 'message', id: messageId, workspaceId: m.access.workspaceId });
    }
    return { message: await reread(c, userId, messageId) };
  });
}

/** El mensaje se borra: ya no pide nada. Se llama dentro del borrado, con la fila aún sin limpiar. */
export async function dropAsk(c: Tx, conversationId: string, messageId: string) {
  const left = await c.query('SELECT user_id FROM message_ask_people WHERE message_id = $1 AND done_at IS NULL', [messageId]);
  await c.query('DELETE FROM message_asks WHERE message_id = $1', [messageId]);
  await notifyPending(c, conversationId, left.rows.map((r) => r.user_id));
}

/** Con alguien que ya confirmó o contestó, el texto queda como estaba: si no, la confirmación no probaría nada. */
export async function ensureEditable(c: Tx, messageId: string) {
  const { rowCount } = await c.query("SELECT 1 FROM message_ask_people WHERE message_id = $1 AND done_at IS NOT NULL AND how <> 'declined' LIMIT 1", [messageId]);
  if (rowCount) throw conflict('Ya hay quien lo confirmó o lo contestó: el texto no se puede cambiar');
}

// ---------- Visto ----------
/** Mensajes con petición que quedan leídos al avanzar hasta `seq` y aún no figuraban como vistos. */
export async function unseenAsks(c: Tx, userId: string, conversationId: string, seq: number): Promise<string[]> {
  const { rows } = await c.query(
    `SELECT p.message_id FROM message_ask_people p JOIN message_asks a ON a.message_id = p.message_id
      WHERE p.user_id = $1 AND p.conversation_id = $2 AND p.seen_at IS NULL AND a.seq <= $3 AND NOT ${NO_SEEN} ORDER BY a.seq`, [userId, conversationId, seq]);
  return rows.map((r) => r.message_id as string);
}
export async function seenBy(c: Tx, userId: string, conversationId: string, ids: string[]) {
  const { rows } = await c.query('UPDATE message_ask_people SET seen_at = now() WHERE user_id = $1 AND message_id = ANY($2) AND seen_at IS NULL RETURNING message_id', [userId, ids]);
  // El chat solo dice «Visto» cuando se le pidió a una persona. En un grupo se cuenta en el detalle: avisar cada vez sería mandarle
  // el mensaje entero a todos, tantas veces como personas lo abran.
  for (const r of rows) await refresh(c, conversationId, r.message_id, 'one');
}

// ---------- Detalle y constancia ----------
/** Quién va en qué. Completo (visto, notas y sin tope) para quien lo pidió o administra; los demás ven el mismo resumen del mensaje. */
export async function detail(userId: string, messageId: string): Promise<{ ask: AskDTO }> {
  const m = (await pool.query('SELECT m.author_id, m.conversation_id, m.seq, m.deleted_at FROM messages m JOIN message_asks a ON a.message_id = m.id WHERE m.id = $1', [messageId])).rows[0];
  if (!m) throw notFound('Esa petición');
  const a = await conversationAccess(pool, userId, m.conversation_id, 'read');
  if (m.seq <= a.historyFromSeq || m.deleted_at) throw notFound('Esa petición');
  const ask = (await loadAsk(pool, messageId))!;
  if (m.author_id !== userId && !a.canManage) {
    const mine = (await myAskStates(pool, userId, [messageId])).get(messageId) ?? null;
    return { ask: { ...ask, mine } };
  }
  const { rows } = await pool.query(
    `SELECT p.user_id, ${ISO('p.seen_at')} AS seen_at, ${ISO('p.done_at')} AS done_at, p.how, p.reply_id, p.note FROM message_ask_people p JOIN users u ON u.id = p.user_id
      WHERE p.message_id = $1 ORDER BY p.done_at NULLS LAST, u.name`, [messageId]);
  return { ask: { ...ask, people: rows.map((r) => ({ userId: r.user_id, seenAt: ask.seenHidden ? null : r.seen_at, doneAt: r.done_at, how: r.how, replyId: r.reply_id, note: r.note })) } };
}

const hex = (text: string) => sha256(text).toString('hex');

/**
 * Constancia para guardar o enviar: el texto exacto, cuándo salió, quién confirmó o contestó y cuándo, y la huella
 * SHA-256 de cada texto. Quien lo pidió o administra la ve completa; quien contestó, la suya.
 */
export async function proof(userId: string, messageId: string): Promise<AskProofDTO> {
  const m = (await pool.query(
    `SELECT m.id, m.author_id, m.conversation_id, m.seq, m.body, m.display_body, m.attachments, m.created_at, m.deleted_at, a.kind, ${ISO('a.withdrawn_at')} AS withdrawn_at, ${NO_SEEN} AS no_seen,
            c.name AS conv_name, u.name AS author_name, o.name AS author_org
       FROM messages m JOIN message_asks a ON a.message_id = m.id JOIN conversations c ON c.id = m.conversation_id JOIN users u ON u.id = m.author_id
       LEFT JOIN organizations o ON o.id = u.primary_org_id AND NOT o.solo WHERE m.id = $1`, [messageId])).rows[0];
  if (!m) throw notFound('Esa petición');
  const a = await conversationAccess(pool, userId, m.conversation_id, 'read');
  if (m.seq <= a.historyFromSeq || m.deleted_at) throw notFound('Esa petición');
  const all = m.author_id === userId || a.canManage;
  const { rows } = await pool.query(
    `SELECT u.name, o.name AS org, ${ISO('p.seen_at')} AS seen_at, ${ISO('p.done_at')} AS done_at, p.how, p.note, encode(p.reply_sha256, 'hex') AS reply_hash,
            r.deleted_at AS reply_deleted, r.body AS reply_body
       FROM message_ask_people p JOIN users u ON u.id = p.user_id LEFT JOIN organizations o ON o.id = u.primary_org_id AND NOT o.solo LEFT JOIN messages r ON r.id = p.reply_id
      WHERE p.message_id = $1 AND ($2 OR p.user_id = $3) ORDER BY p.done_at NULLS LAST, u.name`, [messageId, all, userId]);
  if (!all && !rows.length) throw forbidden('La constancia la ve quien lo pidió, quien administra el chat o a quien se lo pidieron');
  const text = String(m.display_body ?? m.body);
  return {
    messageId: m.id, conversationName: m.conv_name, kind: m.kind, text, textSha256: hex(text),
    attachments: (m.attachments ?? []).map((x: any) => ({ name: x.name ?? '', sizeBytes: Number(x.sizeBytes ?? 0) })),
    author: { name: m.author_name, org: m.author_org }, sentAt: new Date(m.created_at).toISOString(), withdrawnAt: m.withdrawn_at,
    people: rows.map((r) => {
      const reply = r.reply_hash ? (r.reply_deleted ? null : String(r.reply_body)) : null;
      return {
        name: r.name, org: r.org, seenAt: m.no_seen ? null : r.seen_at, doneAt: r.done_at, how: r.how, note: r.note, reply, replySha256: r.reply_hash,
        ...(r.reply_hash && (reply === null || hex(reply) !== r.reply_hash) ? { replyChanged: true } : {}),
      };
    }),
    generatedAt: new Date().toISOString(),
  };
}
