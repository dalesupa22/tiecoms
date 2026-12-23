/**
 * Lo que alguien deja andando en un chat cuando sale o lo sacan, en una comunidad cuando se va de ella, o en todas partes cuando la suspenden.
 * Con cerrarle el chat no basta: seguiría en la llamada, en los hilos que cuelgan del grupo, y adentro por la clave de una integración o la
 * llave de un agente.
 */
import { CLOSED_GROUP, conversationAccess, ifAllowed, lockChats } from '../access.ts';
import { audit, enqueueOutbox, pool, tx, type Tx } from '../db.ts';
import { exitCalls, hangUp, type CallExit } from './calls.ts';
import { dropKey } from './integrations.ts';
import { appendMessage } from './messages.ts';
import { ensureAdmin, membersChanged } from './workspaces.ts';

/** Los hilos que cuelgan de esos chats, a cualquier nivel. Los sidechats no: son chats aparte. */
export async function threadsBelow(c: Tx, chats: string[]): Promise<string[]> {
  const { rows } = await c.query(
    `WITH RECURSIVE t AS (
       SELECT id FROM conversations WHERE parent_conversation_id = ANY($1) AND derive_kind IN ('same','internal','directive')
       UNION SELECT x.id FROM conversations x JOIN t ON x.parent_conversation_id = t.id WHERE x.derive_kind IN ('same','internal','directive'))
     SELECT id FROM t`, [chats]);
  return rows.map((r) => r.id);
}

/**
 * A quien sacan de un grupo sale también de los hilos que cuelgan de él, a cualquier nivel y aunque los haya abierto: ahí manda ahora alguien
 * que se queda. Sin aviso en cada uno: el del grupo lo cuenta. Devuelve todos los hilos, también los que ya había dejado: ahí pudo quedar su
 * clave o su agente, y para volver a entrar cuenta igual que la sacaron.
 */
export async function leaveThreads(c: Tx, conversationId: string, targetId: string, actorId: string): Promise<string[]> {
  const threads = await threadsBelow(c, [conversationId]);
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
 * Quien se va por su cuenta solo deja la llamada y, en un grupo cerrado de una comunidad, también la clave: ahí no queda leyendo nadie que no
 * esté. Si se va de toda la comunidad (`whole`) deja de ver además sus tareas restringidas.
 */
export async function closeDoors(c: Tx, targetId: string, actorId: string, chats: string[] | null, whole = false): Promise<CallExit[]> {
  const kicked = !chats || targetId !== actorId;
  // También lo que dejó en un hilo del que ya se había ido.
  const places = chats && kicked ? [...new Set([...chats, ...await threadsBelow(c, chats)])] : chats;
  const keys = await c.query(
    `SELECT ig.* FROM integrations ig JOIN conversations c ON c.id = ig.conversation_id AND c.archived_at IS NULL LEFT JOIN ${HOLDERS} h ON h.target_id = ig.id
      WHERE ig.revoked_at IS NULL AND ig.token_hint <> '' AND ($1::uuid[] IS NULL OR c.id = ANY($1)) AND ($3 OR ${CLOSED_GROUP}) AND $2 = COALESCE(h.actor_id, ig.created_by) ORDER BY c.id`, [places, targetId, kicked]);
  for (const ig of keys.rows) await dropKey(c, ig, actorId);
  if (!chats) await c.query(`UPDATE mcp_tokens t SET revoked_at = now() FROM ${HOLDERS} h JOIN users u ON u.id = h.target_id AND u.kind = 'agent' WHERE t.user_id = u.id AND h.actor_id = $1 AND t.revoked_at IS NULL`, [targetId]);
  else if (kicked && places) {
    const agents = await c.query(
      `SELECT u.id, array_agg(m.conversation_id) AS chats FROM conversation_memberships m JOIN users u ON u.id = m.user_id AND u.kind = 'agent' JOIN ${HOLDERS} h ON h.target_id = u.id AND h.actor_id = $2
        WHERE m.conversation_id = ANY($1) AND m.removed_at IS NULL GROUP BY u.id`, [places, targetId]);
    for (const a of agents.rows) {
      const lost: string[] = [];
      for (const id of places) if (a.chats.includes(id) && !(await ifAllowed(conversationAccess(c, targetId, id, 'read')))) lost.push(id);
      await agentLeaves(c, a.id, lost, actorId);
    }
  }
  if (chats && (kicked || whole)) {
    const tasks = await c.query(
      "SELECT i.id, i.conversation_id FROM issue_viewers v JOIN issues i ON i.id = v.issue_id WHERE v.user_id = $2 AND i.conversation_id = ANY($1) AND i.visibility <> 'all'", [chats, targetId]);
    for (const t of tasks.rows) await enqueueOutbox(c, 'account.event', { userIds: [targetId], event: { type: 'issue.hidden', issueId: t.id, conversationId: t.conversation_id } });
  }
  return exitCalls(c, targetId, chats, kicked);
}

/**
 * Terceros a quienes se les venció el plazo: salen de todo el espacio y se les cierra lo mismo que a quien sacan. No cuenta como que alguien
 * los sacó (`removed_by`): con un plazo nuevo vuelven por el mismo enlace. Uno por uno, para que uno que falle no deje a los demás adentro.
 */
export async function expireGuests(): Promise<number> {
  const due = await pool.query('SELECT workspace_id AS space, user_id AS id, COALESCE(sponsor_id, user_id) AS by FROM workspace_memberships WHERE expires_at <= now() AND revoked_at IS NULL');
  let gone = 0;
  for (const g of due.rows) {
    const exits = await tx(async (c) => {
      const { rows } = await c.query(
        `SELECT c.id FROM conversations c JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = $2 AND m.removed_at IS NULL
          WHERE c.workspace_id = $1 ORDER BY c.id FOR NO KEY UPDATE OF c`, [g.space, g.id]);
      const chats = rows.map((r) => r.id);
      // Pudieron darle más plazo mientras se esperaba el turno.
      if (!(await c.query('UPDATE workspace_memberships SET revoked_at = now() WHERE workspace_id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at <= now()', [g.space, g.id])).rowCount) return null;
      await c.query('UPDATE conversation_memberships SET removed_at = now(), removed_by = NULL, can_manage = false, tag = NULL WHERE conversation_id = ANY($1) AND user_id = $2', [chats, g.id]);
      for (const id of chats) {
        await enqueueOutbox(c, 'rooms.leave', { conversationId: id, userIds: [g.id] });
        await ensureAdmin(c, id);
        await membersChanged(c, id);
      }
      await enqueueOutbox(c, 'account.event', { userIds: [g.id], event: { type: 'scope.changed', reason: 'guest.expired' } });
      return closeDoors(c, g.id, g.by, chats);
    }).catch((e) => { console.error('[worker] no pude cerrar un plazo vencido', e?.message); return null; });
    if (exits) { gone++; await hangUp(exits); }
  }
  return gone;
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
