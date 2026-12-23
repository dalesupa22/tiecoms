/**
 * En qué grupos normales se puede escribir también en anónimo (anon-chat.ts), sean de una comunidad o no. Un cuarto por
 * grupo: archivado quiere decir que ya no se puede, y se queda porque lo escrito antes sigue protegido (nada de «visto» ni horas).
 */
import { ANON_NOTICE } from '@tiecoms/contracts';
import { pool, type Tx } from '../db.ts';
import { appendMessage } from './messages.ts';

/** SQL: ahora mismo se puede escribir en anónimo en ese grupo. */
export const LETS_ANON = (conversation: string) => `EXISTS (SELECT 1 FROM anon_rooms ar WHERE ar.conversation_id = ${conversation} AND ar.archived_at IS NULL)`;
export const letsAnon = async (conversationId: string): Promise<boolean> => (await pool.query(`SELECT ${LETS_ANON('$1')} AS yes`, [conversationId])).rows[0].yes;

/** Lo permite o lo quita. `by`: el grupo ya existía, así que queda dicho en el chat que cambió la regla. */
export async function letAnon(c: Tx, conversationId: string, on: boolean, communityId: string | null, by?: string) {
  if (on) await c.query('INSERT INTO anon_rooms (community_id, conversation_id) VALUES ($1,$2) ON CONFLICT (conversation_id) DO UPDATE SET archived_at = NULL', [communityId, conversationId]);
  else await c.query('UPDATE anon_rooms SET archived_at = now() WHERE conversation_id = $1 AND archived_at IS NULL', [conversationId]);
  // Texto y no una clave: las versiones publicadas mostrarían la clave tal cual. Las nuevas lo traducen.
  if (by) await appendMessage(c, { conversationId, authorId: by, kind: 'system', body: on ? ANON_NOTICE.on : ANON_NOTICE.off });
}

/** Los grupos de la persona donde puede escribir en anónimo. */
export async function anonGroups(userId: string): Promise<Set<string>> {
  const { rows } = await pool.query(
    'SELECT ar.conversation_id FROM anon_rooms ar JOIN conversation_memberships cm ON cm.conversation_id = ar.conversation_id AND cm.user_id = $1 AND cm.removed_at IS NULL WHERE ar.archived_at IS NULL', [userId]);
  return new Set(rows.map((r) => r.conversation_id as string));
}
