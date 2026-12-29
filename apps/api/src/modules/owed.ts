/**
 * «Ya está» (CH140): lo que alguien esperaba de mí se resolvió por otro lado (una llamada, en persona) y deja de salir en «Sin responder».
 * Vale hasta la fecha de lo que se vio: si escribe algo después, vuelve a faltar. Solo lo veo yo.
 * Qué falta por responder lo dice cada canal (people-said.ts, wa-people.ts, teams-people.ts, mail-threads.ts) con las reglas de contracts/people.ts.
 */
import { pool } from '../db.ts';

export type OwedChannel = 'chaggu' | 'whatsapp' | 'teams' | 'mail';
/** El chat de WhatsApp (cuenta y jid) o el hilo de correo (cuenta e hilo). En chaggu es el id del directo y en Teams, el del chat. */
export const owedRef = (account: string, id: string) => `${account}|${id}`;

/** Hasta cuándo dije «Ya está» en cada uno, en milisegundos. */
export async function doneIn(userId: string, channel: OwedChannel, refs: string[]): Promise<Map<string, number>> {
  if (!refs.length) return new Map();
  const { rows } = await pool.query('SELECT ref, until FROM owed_done WHERE user_id = $1 AND channel = $2 AND ref = ANY($3::text[])', [userId, channel, refs]);
  return new Map(rows.map((r) => [r.ref as string, new Date(r.until).getTime()]));
}
/**
 * Lo último que le escribí a cada quien en nuestro directo de chaggu, en milisegundos. Contestar por chaggu también es contestar: lo que
 * esa persona preguntó antes por WhatsApp deja de faltar, lo conteste desde el equipo que lo conteste.
 */
export async function answeredIn(userId: string, people: string[]): Promise<Map<string, number>> {
  if (!people.length) return new Map();
  const { rows } = await pool.query(
    `SELECT o.user_id AS who, max(x.created_at) AS at FROM conversation_memberships cm JOIN conversations c ON c.id = cm.conversation_id AND c.kind = 'direct'
       JOIN conversation_memberships o ON o.conversation_id = c.id AND o.user_id = ANY($2::uuid[])
       JOIN LATERAL (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id AND m.seq > c.last_message_seq - 1000 AND m.author_id = $1 AND m.kind = 'text' AND m.deleted_at IS NULL ORDER BY m.seq DESC LIMIT 1) x ON true
      WHERE cm.user_id = $1 AND cm.removed_at IS NULL GROUP BY o.user_id`, [userId, people]);
  return new Map(rows.map((r) => [r.who as string, new Date(r.at).getTime()]));
}
export async function saveDone(userId: string, channel: OwedChannel, ref: string, at: string, undo: boolean) {
  if (undo) await pool.query('DELETE FROM owed_done WHERE user_id = $1 AND channel = $2 AND ref = $3', [userId, channel, ref]);
  // Nunca más allá de ahora: si no, taparía lo que escriba mañana.
  else await pool.query(`INSERT INTO owed_done (user_id, channel, ref, until) VALUES ($1,$2,$3, LEAST($4::timestamptz, now()))
    ON CONFLICT (user_id, channel, ref) DO UPDATE SET until = GREATEST(owed_done.until, EXCLUDED.until)`, [userId, channel, ref, at]);
}
