/**
 * Encuestas (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md). El resultado viaja ya sumado dentro del mensaje (messages.poll),
 * como las reacciones: votar manda message.updated, no sube no leídos ni marca el mensaje como editado.
 *
 * Voto secreto (poll_ballots): una huella para no contar dos veces a la misma persona, y lo que eligió, cifrado. La base de
 * datos sola no dice qué votó nadie, aunque se cruce con quién estaba escribiendo o contestando a esa hora. Las publicaciones
 * anónimas usan siempre esa forma (modules/anon.ts).
 *
 * En un chat, el resultado de una secreta no viaja hasta que cierra, y solo si votaron al menos POLL_SECRET_MIN: ahí se ve
 * quién acaba de llegar, y si además todos tenían que votar, quién contestó y en qué momento. En vivo, eso era ver su voto.
 */
import { randomUUID } from 'node:crypto';
import { POLL_SECRET_MIN, pollClosed, type MessageDTO, type PollDTO, type PollInput } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { fingerprint, seal, unseal } from '../fingerprint.ts';
import { appendEvent, forViewer, toMessageDTO, withMine } from './messages.ts';
import { doneBy } from './asks.ts';

/** Hasta aquí viajan los nombres de quienes votaron; con más, solo cuántos (la lista completa se pide aparte). */
const NAMES_MAX = 60;

export interface PollDraft { id: string; question: string; multiple: boolean; secret: boolean; closesAt: string | null; options: { id: string; text: string }[] }

export function draftPoll(input: PollInput): PollDraft {
  const closesAt = input.closesAt ?? null;
  if (closesAt && Date.parse(closesAt) < Date.now() + 60_000) throw badRequest('La hora de cierre ya pasó');
  return {
    id: randomUUID(), question: input.question, multiple: !!input.multiple, secret: !!input.secret,
    closesAt: closesAt ? new Date(closesAt).toISOString() : null, options: input.options.map((text) => ({ id: randomUUID(), text })),
  };
}

/** Recién hecha en un chat: sin votos. */
export const emptyPoll = (d: PollDraft): PollDTO => ({
  id: d.id, question: d.question, multiple: d.multiple, secret: d.secret, voters: 0, closesAt: d.closesAt, closedAt: null, ...(d.secret ? { hidden: true } : {}),
  options: d.options.map((o) => ({ id: o.id, text: o.text, votes: 0, ...(d.secret ? {} : { voterIds: [] }) })),
});

export async function savePoll(c: Tx, d: PollDraft, target: { messageId?: string; postId?: string }) {
  await c.query('INSERT INTO polls (id, message_id, post_id, question, multiple, secret, closes_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [d.id, target.messageId ?? null, target.postId ?? null, d.question, d.multiple, d.secret, d.closesAt]);
  await c.query('INSERT INTO poll_options (id, poll_id, position, text) SELECT o.id, $1, o.n, o.t FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS o(id, t, n)',
    [d.id, d.options.map((o) => o.id), d.options.map((o) => o.text)]);
  // La secreta que cierra sola: a esa hora sale su resultado (closeOnTime).
  if (target.messageId && d.secret && d.closesAt) await c.query("INSERT INTO jobs (kind, payload, run_at) VALUES ('poll.close', $1, $2)", [{ pollId: d.id }, d.closesAt]);
}

/** Resultado de varias encuestas: con quiénes votaron, o con lo único que se puede contar de una secreta. */
export async function loadPolls(db: Db, ids: string[], namesMax = NAMES_MAX): Promise<Map<string, PollDTO>> {
  const out = new Map<string, PollDTO>();
  if (!ids.length) return out;
  const { rows } = await db.query(
    `SELECT p.id, p.question, p.multiple, p.secret, p.closes_at, p.closed_at, p.message_id IS NOT NULL AS in_chat,
            (SELECT count(DISTINCT v.user_id)::int FROM poll_votes v WHERE v.poll_id = p.id) AS voters,
            (SELECT jsonb_agg(jsonb_build_object('id', o.id, 'text', o.text,
                      'voterIds', (SELECT COALESCE(jsonb_agg(v.user_id ORDER BY v.voted_at), '[]') FROM poll_votes v WHERE v.option_id = o.id)) ORDER BY o.position)
               FROM poll_options o WHERE o.poll_id = p.id) AS options
       FROM polls p WHERE p.id = ANY($1)`, [ids]);
  const secret = await ballots(db, rows.filter((r) => r.secret).map((r) => r.id));
  for (const r of rows) {
    const marks = secret.get(r.id);
    const voters = marks ? marks.length : r.voters;
    const names = !marks && voters <= namesMax;
    const when = { closesAt: r.closes_at ? new Date(r.closes_at).toISOString() : null, closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null };
    const hidden = r.secret && r.in_chat && (!pollClosed(when) || voters < POLL_SECRET_MIN);
    out.set(r.id, {
      id: r.id, question: r.question, multiple: r.multiple, secret: r.secret, voters, ...when, ...(hidden ? { hidden: true } : {}),
      options: r.options.map((o: any, i: number) => ({ id: o.id, text: o.text, votes: hidden ? 0 : marks ? marks.filter((m) => m[i] === '1').length : o.voterIds.length, ...(names ? { voterIds: o.voterIds } : {}) })),
    });
  }
  return out;
}

// ---------- Voto secreto ----------
const voterKey = (pollId: string, userId: string) => fingerprint('poll', pollId, userId);
const about = (pollId: string, key: string) => `poll:${pollId}:${key}`;
/** Lo elegido, como «0100»: una marca por opción, en su orden. Todas miden igual: ni el largo dice cuántas marcó. */
async function ballots(db: Db, pollIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(pollIds.map((id) => [id, []]));
  if (!pollIds.length) return out;
  const { rows } = await db.query('SELECT poll_id, voter_key, sealed FROM poll_ballots WHERE poll_id = ANY($1)', [pollIds]);
  for (const r of rows) out.get(r.poll_id)!.push(unseal(about(r.poll_id, r.voter_key), r.sealed) ?? '');
  return out;
}

/** Lo que elegí en cada encuesta (sirve también para las secretas: solo yo puedo volver a calcular mi huella). */
export async function myVotes(db: Db, userId: string, polls: Pick<PollDTO, 'id' | 'secret' | 'options'>[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>(polls.map((p) => [p.id, []]));
  const [open, secret] = [polls.filter((p) => !p.secret), polls.filter((p) => p.secret)];
  if (open.length) for (const r of (await db.query('SELECT poll_id, option_id FROM poll_votes WHERE poll_id = ANY($1) AND user_id = $2', [open.map((p) => p.id), userId])).rows) out.get(r.poll_id)!.push(r.option_id);
  if (secret.length) {
    const { rows } = await db.query(
      'SELECT b.poll_id, b.voter_key, b.sealed FROM unnest($1::uuid[], $2::text[]) AS k(poll_id, voter_key) JOIN poll_ballots b ON b.poll_id = k.poll_id AND b.voter_key = k.voter_key',
      [secret.map((p) => p.id), secret.map((p) => voterKey(p.id, userId))]);
    for (const r of rows) {
      const marks = unseal(about(r.poll_id, r.voter_key), r.sealed) ?? '';
      out.set(r.poll_id, secret.find((p) => p.id === r.poll_id)!.options.filter((_, i) => marks[i] === '1').map((o) => o.id));
    }
  }
  return out;
}

/** Cambia mi voto dentro de una transacción ya autorizada. La fila de la encuesta queda bloqueada: los votos entran de a uno. */
export async function castVote(c: Tx, pollId: string, userId: string, optionIds: string[]) {
  const p = (await c.query('SELECT id, multiple, secret, closes_at, closed_at FROM polls WHERE id = $1 FOR UPDATE', [pollId])).rows[0];
  if (!p) throw notFound('Encuesta');
  if (pollClosed({ closesAt: p.closes_at ? new Date(p.closes_at).toISOString() : null, closedAt: p.closed_at })) throw conflict('La encuesta ya cerró');
  const chosen = [...new Set(optionIds)];
  if (!p.multiple && chosen.length > 1) throw badRequest('En esta encuesta se elige una sola opción');
  const options = (await c.query('SELECT id FROM poll_options WHERE poll_id = $1 ORDER BY position', [pollId])).rows.map((r) => r.id as string);
  if (!chosen.every((id) => options.includes(id))) throw badRequest('Esa opción no es de esta encuesta');
  if (p.secret) {
    const key = voterKey(pollId, userId);
    if (!chosen.length) await c.query('DELETE FROM poll_ballots WHERE poll_id = $1 AND voter_key = $2', [pollId, key]);
    else await c.query('INSERT INTO poll_ballots (poll_id, voter_key, sealed) VALUES ($1,$2,$3) ON CONFLICT (poll_id, voter_key) DO UPDATE SET sealed = EXCLUDED.sealed',
      [pollId, key, seal(about(pollId, key), options.map((id) => (chosen.includes(id) ? '1' : '0')).join(''))]);
    return chosen;
  }
  await c.query('DELETE FROM poll_votes WHERE poll_id = $1 AND user_id = $2 AND option_id <> ALL($3)', [pollId, userId, chosen]);
  if (chosen.length) await c.query('INSERT INTO poll_votes (poll_id, option_id, user_id) SELECT $1, o, $3 FROM unnest($2::uuid[]) AS o ON CONFLICT DO NOTHING', [pollId, chosen, userId]);
  return chosen;
}

/** El mensaje con su encuesta, visible para la persona. Vota cualquiera que esté en el chat, también donde solo escriben los admins. */
async function pollMessage(c: Tx, userId: string, messageId: string) {
  const m = (await c.query('SELECT m.id, m.conversation_id, m.seq, m.author_id, m.deleted_at, p.id AS poll_id FROM messages m LEFT JOIN polls p ON p.message_id = m.id WHERE m.id = $1', [messageId])).rows[0];
  if (!m) throw notFound('Mensaje');
  const access = await conversationAccess(c, userId, m.conversation_id, 'read', true);
  if (m.seq <= access.historyFromSeq || m.deleted_at || !m.poll_id) throw notFound('Encuesta');
  if (access.oversight) throw forbidden('Solo vota quien está en el chat');
  return { ...m, access } as { id: string; conversation_id: string; seq: number; author_id: string; poll_id: string; access: typeof access };
}

async function publish(c: Tx, conversationId: string, messageId: string, pollId: string): Promise<MessageDTO> {
  const poll = (await loadPolls(c, [pollId])).get(pollId)!;
  const { rows } = await c.query('UPDATE messages SET poll = $2 WHERE id = $1 RETURNING *', [messageId, JSON.stringify(poll)]);
  const message = toMessageDTO(rows[0]);
  await appendEvent(c, conversationId, { type: 'message.updated', conversationId, message }, messageId);
  return message;
}

export async function votePoll(userId: string, messageId: string, optionIds: string[]): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const m = await pollMessage(c, userId, messageId);
    const chosen = await castVote(c, m.poll_id, userId, optionIds);
    // Si además pedía respuesta obligatoria, votar es contestar.
    if (chosen.length) await doneBy(c, { userId, conversationId: m.conversation_id, messageId, how: 'vote' });
    const message = await publish(c, m.conversation_id, messageId, m.poll_id);
    // Mis otros dispositivos: en vivo no viaja qué elegí. Si es secreta tampoco va aquí, para que no quede escrito ni un rato: cada uno lo pregunta.
    const secret = !!message.poll?.secret;
    await enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'poll.voted', conversationId: m.conversation_id, messageId, ...(secret ? {} : { optionIds: chosen }) } });
    return { message: (await withMine(c, userId, [forViewer(message, userId)]))[0]! };
  });
}

/** La cierra antes de tiempo quien la hizo o quien administra el chat. */
export async function closePoll(userId: string, messageId: string): Promise<{ message: MessageDTO }> {
  return tx(async (c) => {
    const m = await pollMessage(c, userId, messageId);
    if (m.author_id !== userId && !m.access.canManage) throw forbidden('La cierra quien hizo la encuesta o quien administra el chat');
    await c.query('UPDATE polls SET closed_at = COALESCE(closed_at, now()) WHERE id = $1', [m.poll_id]);
    const message = await publish(c, m.conversation_id, messageId, m.poll_id);
    return { message: (await withMine(c, userId, [forViewer(message, userId)]))[0]! };
  });
}

/** Llegó la hora de una encuesta secreta (worker): su resultado, que no había salido, les llega a todos. */
export async function closeOnTime(pollId: string) {
  await tx(async (c) => {
    const m = (await c.query('SELECT m.id, m.conversation_id FROM polls p JOIN messages m ON m.id = p.message_id WHERE p.id = $1', [pollId])).rows[0];
    if (!m) return;
    // En el mismo orden que un voto (primero el chat, después la encuesta), para que no se traben entre sí.
    await c.query('SELECT 1 FROM conversations WHERE id = $1 FOR UPDATE', [m.conversation_id]);
    const { rowCount } = await c.query('UPDATE polls SET closed_at = closes_at WHERE id = $1 AND closed_at IS NULL AND closes_at <= now()', [pollId]);
    if (rowCount) await publish(c, m.conversation_id, m.id, pollId);
  });
}

/** Quiénes votaron qué, sin tope de nombres. */
export async function pollVoters(userId: string, messageId: string): Promise<{ poll: PollDTO }> {
  const m = (await pool.query('SELECT m.conversation_id, m.seq, m.deleted_at, p.id AS poll_id FROM messages m JOIN polls p ON p.message_id = m.id WHERE m.id = $1', [messageId])).rows[0];
  if (!m) throw notFound('Encuesta');
  const a = await conversationAccess(pool, userId, m.conversation_id, 'read');
  if (m.seq <= a.historyFromSeq || m.deleted_at) throw notFound('Encuesta');
  const poll = (await loadPolls(pool, [m.poll_id], Infinity)).get(m.poll_id)!;
  return { poll: { ...poll, mine: (await myVotes(pool, userId, [poll])).get(poll.id) } };
}
