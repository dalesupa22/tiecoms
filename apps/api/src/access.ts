import type { Db } from './db.ts';
import { ApiError, forbidden, notFound } from './errors.ts';
import { ensureNotBlocked } from './modules/safety.ts';
import { OVERSIGHT_SCOPE } from './modules/oversight-scope.ts';

/**
 * Grupo de una comunidad que no es público: los privados, los ocultos y los hilos que salen de ellos. Ahí manda solo quien lo
 * administra por dentro; administrar la comunidad o la empresa no da permiso. En SQL, sobre la conversación `c`.
 */
export const CLOSED_GROUP = `(EXISTS (SELECT 1 FROM communities k WHERE k.workspace_id = c.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM community_groups g WHERE g.conversation_id IN (c.id, c.parent_conversation_id) AND g.access IN ('announcements','everyone','open')))`;
/** `id` es el bot de una integración de un grupo así: lleva el nombre de lo que se conectó, y solo lo conoce quien está en ese grupo. */
export const closedBot = (id: string) => `EXISTS (SELECT 1 FROM integrations ig JOIN conversations c ON c.id = ig.conversation_id WHERE ig.bot_user_id = ${id} AND ${CLOSED_GROUP})`;

/**
 * Una llamada (`k`) que no es de antes de que entrara al chat la persona de la membresía `m`. Se ubica por su mensaje; donde no lo deja (un chat con
 * otras empresas), por su hora.
 */
export const sinceEntered = (m: string, k = 'c') => `(${m}.history_from_seq = 0 OR ${k}.started_at >= ${m}.joined_at
  OR CASE WHEN ${k}.message_id IS NOT NULL THEN (SELECT x.seq FROM messages x WHERE x.id = ${k}.message_id) > ${m}.history_from_seq
     ELSE EXISTS (SELECT 1 FROM messages f WHERE f.conversation_id = ${k}.conversation_id AND f.seq = ${m}.history_from_seq + 1 AND f.created_at <= ${k}.started_at) END)`;

export interface ConversationAccess {
  id: string;
  kind: 'group' | 'internal' | 'direct' | 'multi';
  workspaceId: string | null;
  internalOrgId: string | null;
  lastMessageSeq: number;
  lastEventSeq: number;
  canPost: boolean;
  canManage: boolean;
  historyFromSeq: number;
  workspaceRole: string | null;
  /** Privado u oculto dentro de una comunidad (CLOSED_GROUP). */
  closed: boolean;
  /** Lectura de supervisión: administrador de una empresa participante que no es miembro (solo lectura). */
  oversight?: boolean;
}

/**
 * Toma esos chats, siempre en el mismo orden. Va antes de mirar quién puede y en su propia instrucción: en la misma, quien espera a que terminen
 * de sacarla se decide con la membresía de antes y vuelve a entrar. Un chat se toma con NO KEY: al escribir en un hilo la base comprueba que
 * su grupo exista, y si eso esperara, quien toma el grupo con sus hilos y quien escribe en uno se quedarían esperándose.
 */
export const lockChats = (db: Db, ids: string[]) => db.query('SELECT 1 FROM conversations WHERE id = ANY($1) ORDER BY id FOR NO KEY UPDATE', [ids]);

/**
 * Toma la cuenta de quien entra a una llamada o saca una clave o la llave de un agente. Quien la suspende también la toma: o la espera y le cierra lo
 * que alcanzó a sacar, o ella ya no saca nada. Va después de los chats, como al entrar o salir de uno.
 */
export async function lockAccount(db: Db, userId: string) {
  const { rowCount } = await db.query('SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL FOR NO KEY UPDATE', [userId]);
  if (!rowCount) throw new ApiError(403, 'account_disabled', 'Esta cuenta está desactivada');
}

/**
 * Único punto de autorización para conversaciones. Comprueba membresía activa
 * en la conversación y, si pertenece a un espacio, que la membresía del
 * espacio no esté revocada ni vencida (terceros). Se usa en HTTP, sockets y
 * sincronización. `lock` bloquea la fila de la conversación para asignar seq.
 */
export async function conversationAccess(
  db: Db, userId: string, conversationId: string, need: 'read' | 'post' | 'manage', lock = false,
): Promise<ConversationAccess> {
  if (lock) await lockChats(db, [conversationId]);
  const { rows } = await db.query(
    `SELECT c.id, c.kind, c.workspace_id, c.internal_org_id, c.last_message_seq, c.last_event_seq,
            m.can_post, m.can_manage, m.history_from_seq, wm.role AS workspace_role, ${CLOSED_GROUP} AS closed
       FROM conversations c
       JOIN conversation_memberships m
         ON m.conversation_id = c.id AND m.user_id = $2 AND m.removed_at IS NULL
       JOIN users actor ON actor.id = m.user_id AND actor.disabled_at IS NULL
       LEFT JOIN workspace_memberships wm
         ON wm.workspace_id = c.workspace_id AND wm.user_id = $2
      WHERE c.id = $1 AND c.archived_at IS NULL
        AND (c.workspace_id IS NULL OR (wm.user_id IS NOT NULL AND wm.revoked_at IS NULL
             AND (wm.expires_at IS NULL OR wm.expires_at > now())))`,
    [conversationId, userId],
  );
  const r = rows[0];
  if (!r) {
    if (need === 'read') {
      const o = await oversightAccess(db, userId, conversationId);
      if (o) return o;
    }
    throw notFound('Conversación');
  }
  const a: ConversationAccess = {
    id: r.id, kind: r.kind, workspaceId: r.workspace_id, internalOrgId: r.internal_org_id,
    lastMessageSeq: r.last_message_seq, lastEventSeq: r.last_event_seq,
    canPost: r.can_post, canManage: r.can_manage || (!r.closed && ['lead', 'admin'].includes(r.workspace_role)),
    historyFromSeq: r.history_from_seq, workspaceRole: r.workspace_role, closed: r.closed,
  };
  if (need === 'post' && !a.canPost) throw forbidden('No puedes publicar en esta conversación');
  if (need === 'post' && a.kind === 'direct') {
    const peers = await db.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND user_id <> $2 AND removed_at IS NULL', [conversationId, userId]);
    await ensureNotBlocked(db, userId, peers.rows.map((p) => p.user_id as string));
  }
  if (need === 'manage' && !a.canManage) throw forbidden('No puedes administrar esta conversación');
  return a;
}

/**
 * Supervisión: quien administra una empresa (owner/admin) puede leer, sin escribir, los grupos donde
 * participa su gente (misma regla que la lista de supervisión, OVERSIGHT_SCOPE en modules/groups.ts).
 */
async function oversightAccess(db: Db, userId: string, conversationId: string): Promise<ConversationAccess | null> {
  const { rows } = await db.query(
    `SELECT c.id, c.kind, c.workspace_id, c.internal_org_id, c.last_message_seq, c.last_event_seq
       FROM conversations c JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
      WHERE c.id = $1 AND EXISTS (
        SELECT 1 FROM organization_memberships adm WHERE adm.user_id = $2 AND adm.role IN ('owner','admin')
           AND ${OVERSIGHT_SCOPE.replaceAll('$ORG', 'adm.org_id')})`,
    [conversationId, userId],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id, kind: r.kind, workspaceId: r.workspace_id, internalOrgId: r.internal_org_id,
    lastMessageSeq: r.last_message_seq, lastEventSeq: r.last_event_seq,
    canPost: false, canManage: false, historyFromSeq: 0, workspaceRole: null, closed: false, oversight: true,
  };
}

/** Una de estas reglas, como pregunta: null si hoy no puede. */
export async function ifAllowed<T>(rule: Promise<T>): Promise<T | null> {
  try { return await rule; } catch (e) {
    if (e instanceof ApiError && [403, 404].includes(e.status)) return null;
    throw e;
  }
}

export interface WorkspaceAccess { workspaceId: string; role: string; orgId: string | null }

export async function workspaceAccess(db: Db, userId: string, workspaceId: string, need: 'member' | 'nonguest' | 'admin'): Promise<WorkspaceAccess> {
  const { rows } = await db.query(
    `SELECT wm.role, wm.org_id FROM workspace_memberships wm JOIN workspaces w ON w.id = wm.workspace_id JOIN users actor ON actor.id = wm.user_id AND actor.disabled_at IS NULL
      WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND wm.revoked_at IS NULL
        AND (wm.expires_at IS NULL OR wm.expires_at > now()) AND w.archived_at IS NULL`,
    [workspaceId, userId],
  );
  const r = rows[0];
  if (!r) throw notFound('Espacio');
  if (need === 'nonguest' && r.role === 'guest') throw forbidden('Los terceros invitados no pueden hacer esto');
  if (need === 'admin' && !['lead', 'admin'].includes(r.role)) throw forbidden('Solo quien lidera o administra el espacio');
  return { workspaceId, role: r.role, orgId: r.org_id };
}
