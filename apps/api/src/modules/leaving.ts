/**
 * Lo que alguien deja andando en un chat cuando otra persona la saca, o en todos cuando la suspenden. Con cerrarle el chat no basta: seguiría
 * en la llamada, en los hilos que cuelgan del grupo, y adentro por la clave de una integración o la llave de un agente.
 */
import { conversationAccess, ifAllowed, lockChats } from '../access.ts';
import { audit, enqueueOutbox, type Tx } from '../db.ts';
import { exitCalls, type CallExit } from './calls.ts';
import { dropKey } from './integrations.ts';
import { appendMessage } from './messages.ts';
import { ensureAdmin, membersChanged } from './workspaces.ts';

/** Los hilos que cuelgan de ese chat, a cualquier nivel. Los sidechats no: son chats aparte. */
export async function threadsBelow(c: Tx, conversationId: string): Promise<string[]> {
  const { rows } = await c.query(
    `WITH RECURSIVE t AS (
       SELECT id FROM conversations WHERE parent_conversation_id = $1 AND derive_kind IN ('same','internal','directive')
       UNION ALL SELECT x.id FROM conversations x JOIN t ON x.parent_conversation_id = t.id WHERE x.derive_kind IN ('same','internal','directive'))
     SELECT id FROM t`, [conversationId]);
  return rows.map((r) => r.id);
}

/**
 * A quien sacan de un grupo sale también de los hilos que cuelgan de él, a cualquier nivel y aunque los haya abierto: ahí manda ahora alguien
 * que se queda. Sin aviso en cada uno: el del grupo lo cuenta. Devuelve todos los hilos, también los que ya había dejado: ahí pudo quedar su
 * clave o su agente, y para volver a entrar cuenta igual que la sacaron.
 */
export async function leaveThreads(c: Tx, conversationId: string, targetId: string, actorId: string): Promise<string[]> {
  const threads = await threadsBelow(c, conversationId);
  await lockChats(c, threads);
  const { rows } = await c.query('SELECT conversation_id AS id FROM conversation_memberships WHERE conversation_id = ANY($1) AND user_id = $2 AND removed_at IS NULL', [threads, targetId]);
  await c.query('UPDATE conversation_memberships SET removed_at = clock_timestamp(), removed_by = $3, can_manage = false, tag = NULL WHERE conversation_id = ANY($1) AND user_id = $2', [threads, targetId, actorId]);
  for (const { id } of rows) {
    await enqueueOutbox(c, 'rooms.leave', { conversationId: id, userIds: [targetId] });
    await ensureAdmin(c, id);
    await membersChanged(c, id);
  }
  return threads;
}

/** El agente sale de esos chats y queda escrito en cada uno, porque deja de contestar ahí (en texto: las apps instaladas no conocen una clave `sys` nueva). */
async function agentLeaves(c: Tx, agentId: string, conversationIds: string[], actorId: string) {
  const name = (await c.query('SELECT name FROM users WHERE id = $1', [agentId])).rows[0]?.name ?? '';
  for (const id of conversationIds) {
    const r = await c.query('UPDATE conversation_memberships SET removed_at = now(), removed_by = $3 WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL', [id, agentId, actorId]);
    if (!r.rowCount) continue;
    await enqueueOutbox(c, 'rooms.leave', { conversationId: id, userIds: [agentId] });
    await leaveThreads(c, id, agentId, actorId);
    await appendMessage(c, { conversationId: id, authorId: actorId, kind: 'system', body: `${name} salió del chat: quien tiene su llave no está aquí. Para que vuelva, súmenlo de nuevo.` });
    await membersChanged(c, id);
    await audit(c, actorId, 'conversation.member_removed', { type: 'conversation', id }, { targetId: agentId });
  }
}

/** Quién tiene la llave de cada integración y de cada agente: quien la sacó de último, según la auditoría. */
const HOLDERS = `(SELECT DISTINCT ON (a.target_id) a.target_id, a.actor_id FROM audit_events a
   WHERE a.action IN ('integration.created','integration.token_rotated','agent.created','agent.token_rotated') ORDER BY a.target_id, a.id DESC)`;

/**
 * Antes de suspenderla: toma los chats donde habrá que cerrarle algo. Van antes que su cuenta, que es el orden de todos (cuando alguien entra o sale
 * de un chat, la base también toma a la persona después del chat); al revés, cada uno espera lo que tiene el otro, y a quien no para de pedir cosas
 * no habría cómo suspenderla.
 */
export async function holdDoors(c: Tx, targetId: string) {
  const { rows } = await c.query(
    `SELECT ig.conversation_id AS id FROM integrations ig LEFT JOIN ${HOLDERS} h ON h.target_id = ig.id WHERE ig.revoked_at IS NULL AND ig.token_hint <> '' AND $1 = COALESCE(h.actor_id, ig.created_by)
     UNION SELECT k.conversation_id FROM calls k JOIN call_participants p ON p.call_id = k.id AND p.user_id = $1 WHERE k.ended_at IS NULL`, [targetId]);
  await lockChats(c, rows.map((r) => r.id));
}

/**
 * Le cierra lo que tenía en esos chats (`chats` null: la suspendieron, en todos) y devuelve lo que falta colgar después del commit (`hangUp`):
 * - las claves de integraciones que tiene dejan de servir;
 * - los agentes que maneja con su llave salen de los chats que ella ya no puede leer. Suspendida, la llave deja de servir y el agente se queda;
 * - deja de ver las tareas restringidas de ahí (issues.ts) y sale de la llamada en curso.
 */
export async function closeDoors(c: Tx, targetId: string, actorId: string, chats: string[] | null): Promise<CallExit[]> {
  const keys = await c.query(
    `SELECT ig.* FROM integrations ig JOIN conversations c ON c.id = ig.conversation_id AND c.archived_at IS NULL LEFT JOIN ${HOLDERS} h ON h.target_id = ig.id
      WHERE ig.revoked_at IS NULL AND ig.token_hint <> '' AND ($1::uuid[] IS NULL OR c.id = ANY($1)) AND $2 = COALESCE(h.actor_id, ig.created_by) ORDER BY c.id`, [chats, targetId]);
  for (const ig of keys.rows) await dropKey(c, ig, actorId);
  if (!chats) await c.query(`UPDATE mcp_tokens t SET revoked_at = now() FROM ${HOLDERS} h JOIN users u ON u.id = h.target_id AND u.kind = 'agent' WHERE t.user_id = u.id AND h.actor_id = $1 AND t.revoked_at IS NULL`, [targetId]);
  else {
    const agents = await c.query(
      `SELECT u.id, array_agg(m.conversation_id) AS chats FROM conversation_memberships m JOIN users u ON u.id = m.user_id AND u.kind = 'agent' JOIN ${HOLDERS} h ON h.target_id = u.id AND h.actor_id = $2
        WHERE m.conversation_id = ANY($1) AND m.removed_at IS NULL GROUP BY u.id`, [chats, targetId]);
    for (const a of agents.rows) {
      const lost: string[] = [];
      for (const id of chats) if (a.chats.includes(id) && !(await ifAllowed(conversationAccess(c, targetId, id, 'read')))) lost.push(id);
      await agentLeaves(c, a.id, lost, actorId);
    }
    const tasks = await c.query(
      "SELECT i.id, i.conversation_id FROM issue_viewers v JOIN issues i ON i.id = v.issue_id WHERE v.user_id = $2 AND i.conversation_id = ANY($1) AND i.visibility <> 'all'", [chats, targetId]);
    for (const t of tasks.rows) await enqueueOutbox(c, 'account.event', { userIds: [targetId], event: { type: 'issue.hidden', issueId: t.id, conversationId: t.conversation_id } });
  }
  return exitCalls(c, targetId, chats, true);
}

/**
 * La llave de un agente pasa a otra persona, y con ella se lee lo que lee el agente: sale de los chats que esa persona no puede leer, y en los
 * demás lee desde donde ella lee. Los directos siguen abiertos, desde ahora.
 */
export async function keyChangesHands(c: Tx, agentId: string, holderId: string) {
  if ((await c.query(`SELECT 1 FROM ${HOLDERS} h WHERE h.target_id = $1 AND h.actor_id = $2`, [agentId, holderId])).rowCount) return;
  const { rows } = await c.query(
    `SELECT c.id, c.kind, c.last_message_seq AS now FROM conversation_memberships m JOIN conversations c ON c.id = m.conversation_id AND c.archived_at IS NULL
      WHERE m.user_id = $1 AND m.removed_at IS NULL ORDER BY c.parent_conversation_id NULLS FIRST, c.id FOR NO KEY UPDATE OF c`, [agentId]);
  const lost: string[] = [];
  for (const chat of rows) {
    const a = await ifAllowed(conversationAccess(c, holderId, chat.id, 'read'));
    if (!a && chat.kind !== 'direct') lost.push(chat.id);
    else await c.query('UPDATE conversation_memberships SET history_from_seq = GREATEST(history_from_seq, $3) WHERE conversation_id = $1 AND user_id = $2', [chat.id, agentId, a ? a.historyFromSeq : chat.now]);
  }
  await agentLeaves(c, agentId, lost, holderId);
}
