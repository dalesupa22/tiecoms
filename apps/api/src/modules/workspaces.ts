import { GG_ID } from './gg.ts';
import type { z } from 'zod';
import {
  isGmail, mailbox, sameMailbox,
  type AcceptInvitationInput, type AddMembersInput, type CreateConversationInput, type CreateInvitationInput, type CreateWorkspaceInput, type InvitationPreviewDTO,
} from '@tiecoms/contracts';
import { signupMode } from '../config.ts';
import { CLOSED_GROUP, conversationAccess, ifAllowed, lockChats, workspaceAccess } from '../access.ts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { inviteCodeHash, maskEmail, normalizeInviteCode, randomInviteCode, randomToken, sha256 } from '../security.ts';
import { deliverInvitation, invitationUrl, prepareInvitationFor, spendInviteMails } from './invitations.ts';
import { appendEvent, appendMessage, toMessageDTO } from './messages.ts';
import { ensureNotBlocked } from './safety.ts';
import { claimedBy, emailDomain, enterCompany, isPublicDomain, KIN, orgVerification } from './domains.ts';
import { getSummarizer } from './voice-providers.ts';
import { consumeHistoricalSide, type HistoricalSideContext } from './recovery-side-context.ts';
import { verifyHistoricalSide } from './recovery-side-verify.ts';
import { hangUp } from './calls.ts';
import { adoptGroup, communityOf, isAnnouncements, joinedCommunity } from './communities.ts';
import { closeDoors, leaveThreads, threadsBelow } from './leaving.ts';
import { spaceNameFor, spaceNameOpen } from './space-name.ts';
import { isContactFor } from './company-profile.ts';

/** Mensaje de sistema estructurado: cada cliente lo muestra en su idioma. */
const sys = (k: string, p: Record<string, unknown> = {}) => JSON.stringify({ k, ...p });

export async function primaryOrg(c: Tx, userId: string, orgId?: string) {
  const { rows } = await c.query(
    `SELECT om.org_id, u.name FROM organization_memberships om JOIN users u ON u.id = om.user_id
      WHERE om.user_id = $1 AND ($2::uuid IS NULL OR om.org_id = $2)
      ORDER BY (om.org_id = u.primary_org_id) DESC LIMIT 1`,
    [userId, orgId ?? null],
  );
  if (!rows[0]) throw forbidden('Debes pertenecer a una empresa para hacer esto');
  return { orgId: rows[0].org_id as string, userName: rows[0].name as string };
}

async function activeMemberIds(c: Tx, conversationId: string): Promise<string[]> {
  const { rows } = await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL ORDER BY joined_at', [conversationId]);
  return rows.map((r) => r.user_id);
}

async function activeAdminIds(c: Tx, conversationId: string): Promise<string[]> {
  const { rows } = await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL AND can_manage ORDER BY joined_at', [conversationId]);
  return rows.map((r) => r.user_id);
}

/**
 * Rol de cada persona activa, con sus palabras (solo quienes tienen uno). En un hilo del grupo vale el que escogió allá, mientras no ponga
 * otro aquí: James es «Secretario del comité» en las dos partes. En una consulta aparte o una decisión de la dirección no se trae: ahí puede haber
 * quien no esté en el grupo. La misma regla que `member_tags` en bootstrap.ts.
 */
async function activeMemberTags(c: Tx, conversationId: string): Promise<Record<string, string>> {
  const { rows } = await c.query(
    `SELECT x.user_id, COALESCE(x.tag, g.tag) AS tag FROM conversation_memberships x JOIN conversations c ON c.id = x.conversation_id
       LEFT JOIN conversation_memberships g ON c.derive_kind IN ('same','internal') AND g.conversation_id = c.parent_conversation_id AND g.user_id = x.user_id AND g.removed_at IS NULL
      WHERE x.conversation_id = $1 AND x.removed_at IS NULL AND COALESCE(x.tag, g.tag) IS NOT NULL ORDER BY x.joined_at`, [conversationId]);
  return Object.fromEntries(rows.map((r) => [r.user_id, r.tag]));
}

/** Evento de miembros: la lista, quiénes la administran y sus roles (adminIds y memberTags son aditivos; los clientes viejos los ignoran). */
export async function membersChanged(c: Tx, conversationId: string) {
  await appendEvent(c, conversationId, {
    type: 'members.changed', conversationId, memberIds: await activeMemberIds(c, conversationId), adminIds: await activeAdminIds(c, conversationId),
    memberTags: await activeMemberTags(c, conversationId),
  });
}

/** Grupos (group/internal/multi) con admins al estilo WhatsApp. Los directos no tienen admins. */
const ADMIN_KINDS = new Set(['group', 'internal', 'multi']);

/**
 * Nunca un grupo sin admin: si ya no queda ninguno, el miembro más antiguo que no es tercero ni bot pasa a serlo (en un hilo, antes
 * quien lleva el grupo de donde salió). Devuelve a quién se promovió, para el aviso del chat.
 */
export async function ensureAdmin(c: Tx, conversationId: string): Promise<string | null> {
  const { rows } = await c.query(
    `SELECT m.user_id FROM conversation_memberships m
       JOIN conversations cv ON cv.id = m.conversation_id
       JOIN users u ON u.id = m.user_id AND u.kind = 'human' AND u.disabled_at IS NULL
       LEFT JOIN workspace_memberships wm ON wm.workspace_id = cv.workspace_id AND wm.user_id = m.user_id
      WHERE m.conversation_id = $1 AND m.removed_at IS NULL AND COALESCE(wm.role, 'member') <> 'guest'
        AND NOT EXISTS (SELECT 1 FROM conversation_memberships a WHERE a.conversation_id = $1 AND a.removed_at IS NULL AND a.can_manage)
      ORDER BY EXISTS (SELECT 1 FROM conversation_memberships p WHERE p.conversation_id = cv.parent_conversation_id AND p.user_id = m.user_id AND p.removed_at IS NULL AND p.can_manage) DESC,
               m.joined_at LIMIT 1`,
    [conversationId],
  );
  if (!rows[0]) return null;
  await c.query('UPDATE conversation_memberships SET can_manage = true WHERE conversation_id = $1 AND user_id = $2', [conversationId, rows[0].user_id]);
  return rows[0].user_id;
}

/**
 * Nombrar o quitar admin (como WhatsApp): cualquier admin del grupo (o del espacio) lo hace con cualquier miembro.
 * Reglas: los terceros y los bots no son admins; a quien creó el grupo no se le quita; un admin puede dejar de serlo
 * él mismo, pero si era el último, el grupo recibe otro admin.
 */
export async function setMemberAdmin(userId: string, conversationId: string, targetId: string, admin: boolean) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, conversationId, targetId === userId && !admin ? 'read' : 'manage', true);
    if (!ADMIN_KINDS.has(a.kind)) throw badRequest('Los directos no tienen admins');
    if (await isAnnouncements(c, conversationId)) throw badRequest('En los avisos escribe quien administra la comunidad: cámbialo en la comunidad');
    const { rows } = await c.query(
      `SELECT m.can_manage, u.kind, u.name, cv.created_by, wm.role
         FROM conversation_memberships m JOIN users u ON u.id = m.user_id JOIN conversations cv ON cv.id = m.conversation_id
         LEFT JOIN workspace_memberships wm ON wm.workspace_id = cv.workspace_id AND wm.user_id = m.user_id
        WHERE m.conversation_id = $1 AND m.user_id = $2 AND m.removed_at IS NULL`,
      [conversationId, targetId],
    );
    const t = rows[0];
    if (!t) throw notFound('Participante');
    if (admin && t.kind !== 'human') throw badRequest('Un bot no puede ser admin');
    if (admin && t.role === 'guest') throw badRequest('Las personas invitadas de fuera no pueden ser admins del grupo');
    if (!admin && t.created_by === targetId && targetId !== userId) throw forbidden('A quien creó el grupo no se le quita el admin');
    if (t.can_manage === admin) return { adminIds: await activeAdminIds(c, conversationId) };
    await c.query('UPDATE conversation_memberships SET can_manage = $3 WHERE conversation_id = $1 AND user_id = $2', [conversationId, targetId, admin]);
    await appendMessage(c, { conversationId, authorId: userId, kind: 'system', body: sys(admin ? 'admin.added' : 'admin.removed', { name: t.name }) });
    if (!admin) {
      const promoted = await ensureAdmin(c, conversationId);
      if (promoted) {
        const name = (await c.query('SELECT name FROM users WHERE id = $1', [promoted])).rows[0]?.name ?? '';
        await appendMessage(c, { conversationId, authorId: userId, kind: 'system', body: sys('admin.added', { name }) });
      }
    }
    await membersChanged(c, conversationId);
    await audit(c, userId, admin ? 'conversation.admin_added' : 'conversation.admin_removed', { type: 'conversation', id: conversationId, workspaceId: a.workspaceId }, { targetId });
    return { adminIds: await activeAdminIds(c, conversationId) };
  });
}

/**
 * CH125 El rol de una persona en el grupo («Líder de proyecto»), como la etiqueta de miembro de WhatsApp. Cada quien pone
 * el suyo; el de los demás, quien administra el grupo. No da permisos ni deja aviso en el chat: a los demás les llega
 * con el evento de miembros.
 */
export async function setMemberTag(userId: string, conversationId: string, targetId: string, tag: string | null) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, conversationId, targetId === userId ? 'read' : 'manage', true);
    if (!ADMIN_KINDS.has(a.kind)) throw badRequest('Los directos no tienen roles');
    const cur = (await c.query('SELECT tag FROM conversation_memberships WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL', [conversationId, targetId])).rows[0];
    if (!cur) throw notFound('Participante');
    if (cur.tag !== tag) {
      await c.query('UPDATE conversation_memberships SET tag = $3 WHERE conversation_id = $1 AND user_id = $2', [conversationId, targetId, tag]);
      await membersChanged(c, conversationId);
      await audit(c, userId, tag ? 'conversation.member_tag_set' : 'conversation.member_tag_removed', { type: 'conversation', id: conversationId, workspaceId: a.workspaceId }, { targetId });
    }
    return { memberTags: await activeMemberTags(c, conversationId) };
  });
}

/** Avisa a los sockets de estos usuarios que entren a la sala y que refresquen su alcance. */
export async function scopeChanged(c: Tx, userIds: string[], reason: string, join?: { conversationId: string }, leave?: { conversationId: string }) {
  if (!userIds.length) return;
  if (join) await enqueueOutbox(c, 'rooms.join', { userIds, conversationId: join.conversationId });
  if (leave) await enqueueOutbox(c, 'rooms.leave', { userIds, conversationId: leave.conversationId });
  await enqueueOutbox(c, 'account.event', { userIds, event: { type: 'scope.changed', reason } });
}

/**
 * Desde dónde lee quien entra: 'now', solo lo nuevo; 'all', lo que ve quien lo suma, o lo que veía si ya se fue (quien entró «desde ahora»
 * no puede mostrarle a otra persona lo de antes); 'open', lo que en ese grupo es de todos, cuando entra sin que nadie le abra la historia.
 * Con `capped`, quien vuelve no queda viendo más de lo que veía.
 */
export async function addConversationMembers(c: Tx, conversationId: string, userIds: string[], addedBy: string, history: 'now' | 'all' | 'open', manage = false, capped = history === 'open') {
  const { rows } = await c.query(
    `SELECT c.last_message_seq AS now, (SELECT m.history_from_seq FROM conversation_memberships m WHERE m.conversation_id = c.id AND m.user_id = $2) AS mine,
            COALESCE((SELECT g.open_from_seq FROM community_groups g WHERE g.conversation_id = c.id), 0) AS open
       FROM conversations c WHERE c.id = $1 FOR NO KEY UPDATE OF c`, [conversationId, addedBy]);
  const from = history === 'now' ? rows[0].now : history === 'all' ? rows[0].mine ?? rows[0].open : rows[0].open;
  const added: string[] = [];
  for (const uid of userIds) {
    // Reingresar no restaura silenciosamente el historial anterior (se fija de nuevo) ni el rol que tenía.
    const r = await c.query(
      `INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, history_from_seq, added_by)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (conversation_id, user_id) DO UPDATE
         SET removed_at = NULL, removed_by = NULL, removed_with_space = false, joined_at = now(), added_by = EXCLUDED.added_by, tag = NULL,
             history_from_seq = GREATEST(EXCLUDED.history_from_seq, CASE WHEN $6::boolean THEN conversation_memberships.history_from_seq END)
         WHERE conversation_memberships.removed_at IS NOT NULL
       RETURNING user_id`,
      [conversationId, uid, manage, from, addedBy, capped],
    );
    if (r.rowCount) added.push(uid);
  }
  if (added.length) {
    // Quien había pedido entrar a un grupo privado de una comunidad ya está adentro.
    await c.query('DELETE FROM community_join_requests WHERE conversation_id = $1 AND user_id = ANY($2)', [conversationId, added]);
    await membersChanged(c, conversationId);
    await scopeChanged(c, added, 'conversation.joined', { conversationId });
  }
  return added;
}

export async function createWorkspace(userId: string, input: z.infer<typeof CreateWorkspaceInput>) {
  return tx(async (c) => {
    const { orgId } = await primaryOrg(c, userId, input.orgId);
    const w = await c.query(
      'INSERT INTO workspaces (owning_org_id, name, department, glyph, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [orgId, input.name, input.department ?? null, input.glyph ?? null, userId],
    );
    const workspaceId: string = w.rows[0].id;
    await c.query('INSERT INTO workspace_organizations (workspace_id, org_id) VALUES ($1,$2)', [workspaceId, orgId]);
    await c.query("INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role) VALUES ($1,$2,$3,'lead')", [workspaceId, userId, orgId]);
    const general = await c.query(
      "INSERT INTO conversations (workspace_id, kind, level, name, created_by) VALUES ($1,'group','operativo','General',$2) RETURNING id",
      [workspaceId, userId],
    );
    const internal = await c.query(
      "INSERT INTO conversations (workspace_id, kind, name, internal_org_id, created_by) VALUES ($1,'internal','Equipo interno',$2,$3) RETURNING id",
      [workspaceId, orgId, userId],
    );
    for (const conv of [general.rows[0].id, internal.rows[0].id]) {
      await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$2)', [conv, userId]);
      await enqueueOutbox(c, 'rooms.join', { userIds: [userId], conversationId: conv });
    }
    await appendMessage(c, { conversationId: general.rows[0].id, authorId: userId, kind: 'system', body: sys('workspace.created', { name: input.name }) });
    await enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'scope.changed', reason: 'workspace.created' } });
    await audit(c, userId, 'workspace.created', { type: 'workspace', id: workspaceId, workspaceId });
    return { id: workspaceId, generalConversationId: general.rows[0].id as string };
  });
}

export async function createConversation(userId: string, workspaceId: string, input: z.infer<typeof CreateConversationInput>) {
  return tx(async (c) => {
    const wa = await workspaceAccess(c, userId, workspaceId, 'nonguest');
    const internalOrgId = input.kind === 'internal' ? wa.orgId : null;
    if (input.kind === 'internal' && !internalOrgId) throw badRequest('No perteneces a una empresa en este espacio');
    const others = [...new Set(input.memberIds.filter((id) => id !== userId))];
    await ensureNotBlocked(c, userId, others);
    if (others.length) {
      const { rows } = await c.query(
        `SELECT user_id, org_id FROM workspace_memberships
          WHERE workspace_id = $1 AND user_id = ANY($2) AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
        [workspaceId, others],
      );
      if (rows.length !== others.length) throw badRequest('Todas las personas deben participar en el espacio');
      if (internalOrgId && rows.some((r) => r.org_id !== internalOrgId)) throw badRequest('Un grupo interno solo admite personas de tu empresa');
    }
    const conv = await c.query(
      'INSERT INTO conversations (workspace_id, kind, level, name, internal_org_id, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [workspaceId, input.kind, input.level, input.name, internalOrgId, userId],
    );
    const conversationId: string = conv.rows[0].id;
    await adoptGroup(c, userId, workspaceId, conversationId, input.kind === 'internal');
    await addConversationMembers(c, conversationId, [userId], userId, 'all', true);
    if (others.length) await addConversationMembers(c, conversationId, others, userId, 'all');
    await appendMessage(c, { conversationId, authorId: userId, kind: 'system', body: sys('group.created', { name: input.name }) });
    await audit(c, userId, 'conversation.created', { type: 'conversation', id: conversationId, workspaceId });
    return { id: conversationId };
  });
}

export async function addMembers(userId: string, conversationId: string, input: z.infer<typeof AddMembersInput>) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, conversationId, 'manage', true);
    if (a.kind === 'direct') throw badRequest('Los directos no admiten más personas');
    await ensureNotBlocked(c, userId, input.userIds);
    if (a.closed) {
      const { rowCount } = await c.query(
        `SELECT 1 FROM conversations t, unnest($2::uuid[]) AS x(id) WHERE t.id = $1 AND t.parent_conversation_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM conversation_memberships m WHERE m.conversation_id = t.parent_conversation_id AND m.user_id = x.id AND m.removed_at IS NULL)`, [conversationId, input.userIds]);
      if (rowCount) throw forbidden('A un hilo de un grupo privado solo entra gente que está en ese grupo', { reason: 'thread_outsider' });
    }
    let rows: { user_id: string; org_id: string | null; name: string }[];
    const side = a.kind === 'multi' ? (await c.query("SELECT parent_conversation_id, parent_message_id FROM conversations WHERE id = $1 AND derive_kind = 'side'", [conversationId])).rows[0] : null;
    if (side) {
      // Lateral: la misma regla que al abrirla (participantes del origen o colegas de mis empresas).
      const { outsiders } = await sideAudience(c, userId, side.parent_conversation_id, side.parent_message_id, [...new Set(input.userIds)]);
      if (outsiders.length) throw sideOutsider(outsiders);
      rows = (await c.query('SELECT id AS user_id, primary_org_id AS org_id, name FROM users WHERE id = ANY($1)', [input.userIds])).rows;
    } else if (a.kind === 'multi') {
      // Chat grupal: basta con que quien suma comparta un espacio o la empresa con cada persona.
      const ok = await reachable(c, userId, [...new Set(input.userIds)]);
      if (ok.length !== new Set(input.userIds).size) throw forbidden('Solo puedes sumar personas con las que compartes un espacio o tu empresa');
      rows = (await c.query('SELECT id AS user_id, primary_org_id AS org_id, name FROM users WHERE id = ANY($1)', [ok])).rows;
    } else {
      const inSpace = () => c.query(
        `SELECT wm.user_id, wm.org_id, u.name FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id
          WHERE wm.workspace_id = $1 AND wm.user_id = ANY($2) AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())`,
        [a.workspaceId, input.userIds],
      ).then((r) => r.rows);
      rows = await inSpace();
      const missing = [...new Set(input.userIds)].filter((id) => !rows.some((r) => r.user_id === id));
      if (missing.length) {
        // Colegas de mi empresa que aún no están en el espacio (p. ej. «Tu organización»): entran como gente de mi empresa.
        const mine = (await c.query("SELECT org_id FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2 AND role <> 'guest' AND org_id IS NOT NULL", [a.workspaceId, userId])).rows[0]?.org_id;
        const mates = mine ? (await c.query('SELECT user_id FROM organization_memberships WHERE org_id = $1 AND user_id = ANY($2)', [mine, missing])).rows : [];
        if (!mine || mates.length !== missing.length) throw badRequest('Todas las personas deben participar en el espacio');
        // Entrar a la comunidad lo decide quien la administra, no quien lleva uno de sus grupos.
        if (await communityOf(c, a.workspaceId)) await workspaceAccess(c, userId, a.workspaceId!, 'admin');
        for (const { user_id } of mates) {
          await c.query(
            `INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role) VALUES ($1,$2,$3,'member')
             ON CONFLICT (workspace_id, user_id) DO UPDATE SET revoked_at = NULL, revoked_by = NULL, expires_at = NULL, org_id = EXCLUDED.org_id,
               role = CASE WHEN workspace_memberships.role = 'guest' OR workspace_memberships.revoked_at IS NOT NULL THEN 'member' ELSE workspace_memberships.role END,
               joined_at = CASE WHEN workspace_memberships.revoked_at IS NULL THEN workspace_memberships.joined_at ELSE now() END`,
            [a.workspaceId, user_id, mine],
          );
        }
        await joinedCommunity(c, a.workspaceId!, missing, userId);
        rows = await inSpace();
      }
    }
    if (a.kind === 'internal' && rows.some((r) => r.org_id !== a.internalOrgId)) throw badRequest('Un grupo interno solo admite personas de su empresa');
    const added = await addConversationMembers(c, conversationId, input.userIds, userId, input.history);
    if (added.length) {
      const names = rows.filter((r) => added.includes(r.user_id)).map((r) => r.name).join(', ');
      await appendMessage(c, { conversationId, authorId: userId, kind: 'system', body: sys('members.added', { names, history: input.history }) });
      await audit(c, userId, 'conversation.members_added', { type: 'conversation', id: conversationId, workspaceId: a.workspaceId }, { added, history: input.history });
    }
    return { added };
  });
}

/** Salir de un grupo o sacar a alguien. Sale también de la llamada en curso y, si la sacan, de los hilos que cuelgan del grupo. */
export async function removeMember(userId: string, conversationId: string, targetId: string) {
  const exits = await tx(async (c) => {
    // A quien sacan sale también de los hilos: se toman todos juntos y antes que su cuenta. Si no, se traba con lo que ella esté haciendo en uno.
    await lockChats(c, [conversationId, ...(targetId === userId ? [] : await threadsBelow(c, [conversationId]))]);
    const a = await conversationAccess(c, userId, conversationId, targetId === userId ? 'read' : 'manage');
    if (a.kind === 'direct') throw badRequest('No se puede salir de un directo');
    if (await isAnnouncements(c, conversationId)) throw badRequest(targetId === userId ? 'Los avisos van con la comunidad: para dejar de recibirlos, sal de ella o siléncialos' : 'Los avisos son de todas las personas: sácala de la comunidad');
    const conv = (await c.query('SELECT created_by FROM conversations WHERE id = $1', [conversationId])).rows[0];
    // Como WhatsApp: los admins sacan a cualquiera (también a otros admins) menos a quien creó el grupo.
    if (targetId !== userId && conv?.created_by === targetId && a.kind !== 'multi') throw forbidden('A quien creó el grupo no se le puede sacar');
    // La hora de ahora y no la de cuando empezó la petición: un enlace hecho mientras esperaba el turno es de antes.
    const r = await c.query(
      'UPDATE conversation_memberships SET removed_at = clock_timestamp(), removed_by = $3 WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL RETURNING user_id',
      [conversationId, targetId, userId],
    );
    if (!r.rowCount) throw notFound('Participante');
    const name = (await c.query('SELECT name FROM users WHERE id = $1', [targetId])).rows[0]?.name ?? 'Alguien';
    await appendMessage(c, { conversationId, authorId: userId, kind: 'system', body: sys(targetId === userId ? 'member.left' : 'member.removed', { name }) });
    await c.query('UPDATE conversation_memberships SET can_manage = false, tag = NULL WHERE conversation_id = $1 AND user_id = $2', [conversationId, targetId]);
    if (ADMIN_KINDS.has(a.kind)) {
      const promoted = await ensureAdmin(c, conversationId);
      if (promoted) {
        const pname = (await c.query('SELECT name FROM users WHERE id = $1', [promoted])).rows[0]?.name ?? '';
        await appendMessage(c, { conversationId, authorId: userId, kind: 'system', body: sys('admin.added', { name: pname }) });
      }
    }
    await membersChanged(c, conversationId);
    const threads = targetId !== userId ? await leaveThreads(c, conversationId, targetId, userId) : [];
    await scopeChanged(c, [targetId], 'conversation.left', undefined, { conversationId });
    await audit(c, userId, 'conversation.member_removed', { type: 'conversation', id: conversationId, workspaceId: a.workspaceId }, { targetId });
    return closeDoors(c, targetId, userId, [conversationId, ...threads]);
  });
  await hangUp(exits);
}

/**
 * A quién puedes escribir: personas con las que compartes un espacio activo o
 * tu empresa. Devuelve el subconjunto alcanzable de ids.
 */
/** Personas con las que `userId` comparte un espacio o su empresa (y sin bloqueos). */
export async function reachable(c: Tx, userId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  await ensureNotBlocked(c, userId, ids);
  const { rows } = await c.query(
    `SELECT DISTINCT u.id FROM users u
      WHERE u.id = ANY($2) AND u.disabled_at IS NULL AND (
        EXISTS (SELECT 1 FROM workspace_memberships a JOIN workspace_memberships b ON b.workspace_id = a.workspace_id
                 WHERE a.user_id = $1 AND b.user_id = u.id AND a.revoked_at IS NULL AND b.revoked_at IS NULL
                   AND (a.expires_at IS NULL OR a.expires_at > now()) AND (b.expires_at IS NULL OR b.expires_at > now()))
        OR EXISTS (SELECT 1 FROM organization_memberships a JOIN organization_memberships b ON b.org_id = a.org_id
                    WHERE a.user_id = $1 AND b.user_id = u.id))`,
    [userId, ids],
  );
  return rows.map((r) => r.id as string);
}

/** Nuevo chat: una persona → directo; varias (de una o varias empresas) → chat grupal fuera de los espacios. */
export async function createChat(userId: string, input: { userIds: string[]; name?: string }) {
  const others = [...new Set(input.userIds)].filter((u) => u !== userId);
  if (!others.length) throw badRequest('Elige al menos a una persona');
  if (others.length === 1 && !input.name) return { ...(await getOrCreateDirect(userId, others[0]!)), kind: 'direct' as const };
  return tx(async (c) => {
    const ok = await reachable(c, userId, others);
    if (ok.length !== others.length) throw forbidden('Solo puedes sumar personas con las que compartes un espacio o tu empresa');
    // Sin nombre, un chat con exactamente las mismas personas es el mismo chat (como WhatsApp o Slack): se
    // retoma el que ya existe en vez de crear otro (Danny, 30-sep-2026: «Josué, Harold» salía repetido).
    // Con nombre es un grupo nuevo a propósito. Los chats derivados (hilos, sidechats) no cuentan.
    if (!input.name) {
      const members = [userId, ...others].sort();
      const same = await c.query(
        `SELECT c.id FROM conversations c
          WHERE c.kind = 'multi' AND c.workspace_id IS NULL AND c.name IS NULL AND c.archived_at IS NULL AND c.parent_conversation_id IS NULL
            AND (SELECT array_agg(m.user_id::text ORDER BY m.user_id::text COLLATE "C") FROM conversation_memberships m
                  WHERE m.conversation_id = c.id AND m.removed_at IS NULL) = $1::text[]
          ORDER BY c.last_message_at DESC NULLS LAST LIMIT 1`,
        [members],
      );
      if (same.rows[0]) return { id: same.rows[0].id as string, created: false, kind: 'multi' as const };
    }
    const { rows } = await c.query("INSERT INTO conversations (kind, name, created_by) VALUES ('multi', $1, $2) RETURNING id", [input.name ?? null, userId]);
    const id: string = rows[0].id;
    // Quien crea administra; el resto participa y puede sumar a más gente.
    await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$2)', [id, userId]);
    for (const uid of others) await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$3)', [id, uid, userId]);
    const { rows: names } = await c.query('SELECT name FROM users WHERE id = ANY($1) ORDER BY name', [others]);
    await appendMessage(c, { conversationId: id, authorId: userId, kind: 'system', body: sys('chat.created', { names: names.map((r) => r.name).join(', ') }) });
    await audit(c, userId, 'conversation.created', { type: 'conversation', id }, { kind: 'multi', members: others.length + 1 });
    await scopeChanged(c, [userId, ...others], 'chat.created', { conversationId: id });
    return { id, created: true, kind: 'multi' as const };
  });
}

/**
 * Directo con otra persona. Dos casos especiales (docs/GG-CHAT.md): otherId = userId es «Tú» (notas para ti, con un solo
 * miembro) y otherId = gg es tu chat con gg (gg no necesita compartir empresa).
 */
export async function getOrCreateDirect(userId: string, otherId: string) {
  const self = otherId === userId;
  const gg = otherId === GG_ID;
  return tx(async (c) => {
    if (!self && !gg && (await reachable(c, userId, [otherId])).length !== 1 && !(await isContactFor(c, userId, otherId))) throw forbidden('Solo puedes escribir a personas con las que compartes un espacio o tu empresa');
    const key = [userId, otherId].sort().join(':');
    const ins = await c.query(
      "INSERT INTO conversations (kind, dm_key, created_by) VALUES ('direct',$1,$2) ON CONFLICT (dm_key) DO NOTHING RETURNING id",
      [key, userId],
    );
    if (ins.rowCount) {
      const id: string = ins.rows[0].id;
      for (const uid of self ? [userId] : [userId, otherId]) {
        await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, added_by) VALUES ($1,$2,$3)', [id, uid, userId]);
      }
      await scopeChanged(c, self || gg ? [userId] : [userId, otherId], 'direct.created', { conversationId: id });
      return { id, created: true };
    }
    const { rows } = await c.query('SELECT id FROM conversations WHERE dm_key = $1', [key]);
    return { id: rows[0].id as string, created: false };
  });
}

// ---------- Invitaciones ----------
/** Quién invita a un espacio: si es una comunidad, o para dar el rol de administrar, quien lo administra; si no, cualquiera que no sea tercero. */
export async function ensureMayInvite(db: Db | Tx, userId: string, workspaceId: string, role: string) {
  return workspaceAccess(db, userId, workspaceId, role === 'admin' || (await communityOf(db, workspaceId)) ? 'admin' : 'nonguest');
}
/** Quién invita a una empresa: quien la administra, como quiera; los demás, solo colegas y desde un grupo. Devuelve si la administra. */
export async function ensureMayInviteToOrg(db: Db | Tx, userId: string, orgId: string, role: string, groups: number): Promise<boolean> {
  const { rows } = await db.query('SELECT om.role, o.solo FROM organization_memberships om JOIN organizations o ON o.id = om.org_id JOIN users u ON u.id = om.user_id AND u.disabled_at IS NULL WHERE om.org_id = $1 AND om.user_id = $2 AND om.suspended_at IS NULL', [orgId, userId]);
  if (!rows[0]) throw notFound('Empresa');
  if (rows[0].solo) throw forbidden('Tu cuenta está a tu nombre, no de una empresa: invita a las personas a tus grupos.', { reason: 'solo_team' });
  const admin = ['owner', 'admin'].includes(rows[0].role);
  if (!admin && (!groups || role !== 'member')) throw forbidden('Solo quien administra la empresa puede invitar colegas');
  return admin;
}
/** Quien invita (`m`) lleva el grupo `c` o, si es un hilo, el grupo de donde salió: abrir un hilo no da permiso para meter gente de afuera. */
const RUNS_GROUP = `EXISTS (WITH RECURSIVE up(id, parent) AS (SELECT c.id, c.parent_conversation_id
    UNION ALL SELECT x.id, x.parent_conversation_id FROM up JOIN conversations x ON x.id = up.parent)
  SELECT 1 FROM up JOIN conversation_memberships p ON p.conversation_id = up.id AND p.user_id = m.user_id AND p.removed_at IS NULL AND p.can_manage WHERE up.parent IS NULL)`;
/**
 * De los grupos de una invitación, los que quien invita puede abrir AHORA: en un grupo de siempre, si sigue adentro; en una comunidad, si la
 * administra y, cuando el grupo no es público, si además lo lleva. Se mira al usar el enlace y no solo al crearlo: a quien sacan de un grupo
 * no le queda una puerta guardada. A quien se fue por su cuenta y sigue administrando el espacio, sus enlaces le siguen valiendo. Con `guest`
 * tampoco cuentan los grupos de donde sacaron a esa persona después de hecho el enlace.
 */
export async function opensGroups(db: Db | Tx, inviterId: string, conversationIds: (string | null)[], guest?: { userId: string; since: Date }): Promise<{ id: string; name: string | null }[]> {
  const ids = [...new Set((conversationIds ?? []).filter((x): x is string => !!x))];
  if (!ids.length) return [];
  const { rows } = await db.query(
    `SELECT c.id, c.name FROM conversations c
       JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = $1
       JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
       JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = m.user_id AND wm.role <> 'guest' AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())
       CROSS JOIN LATERAL (SELECT ${CLOSED_GROUP} AS closed, EXISTS (SELECT 1 FROM communities k WHERE k.workspace_id = c.workspace_id) AS community) g
      WHERE c.id = ANY($2) AND c.archived_at IS NULL
        AND (m.removed_at IS NULL OR (m.removed_by = m.user_id AND wm.role IN ('lead','admin') AND NOT g.closed))
        AND (NOT g.community OR (wm.role IN ('lead','admin') AND (NOT g.closed OR ${RUNS_GROUP})))
        AND NOT EXISTS (SELECT 1 FROM conversation_memberships x WHERE x.conversation_id = c.id AND x.user_id = $3::uuid AND x.removed_at > $4::timestamptz AND x.removed_by <> x.user_id)
      ORDER BY c.created_at`, [inviterId, ids, guest?.userId ?? null, guest?.since ?? null]);
  return rows;
}
const deadInvite = () => conflict('La invitación ya no es válida. Pide una nueva', { reason: 'invite_dead' });
/** A los grupos de una comunidad invita quien la administra; a los privados, quien además los lleva. */
async function ensureOpens(c: Tx, userId: string, workspaceId: string, conversationIds: string[]) {
  if (await communityOf(c, workspaceId) && (await opensGroups(c, userId, conversationIds)).length !== new Set(conversationIds).size) {
    throw forbidden('A un grupo de una comunidad invita quien la administra, y a uno privado, quien además lo lleva');
  }
}
/**
 * Lo que abre hoy el enlace de un espacio (`lobby`: los avisos, si es una comunidad), o null si ya no vale. Vale mientras quien lo hizo
 * pueda hacer ese mismo enlace y, si nombra grupos, le quede alguno por abrir. A una comunidad se entra por sus avisos.
 */
export async function inviteOpens(db: Db | Tx, inv: { invited_by: string; workspace_id: string; role: string; conversation_ids: string[] }, guest?: { userId: string; since: Date }) {
  if (!(await ifAllowed(ensureMayInvite(db, inv.invited_by, inv.workspace_id, inv.role)))) return null;
  const lobby = (await communityOf(db, inv.workspace_id))?.announcementsId ?? null;
  const open = await opensGroups(db, inv.invited_by, [lobby, ...inv.conversation_ids], guest);
  if (lobby ? !open.some((g) => g.id === lobby) : inv.conversation_ids.length && !open.length) return null;
  return { lobby, groups: open.filter((g) => g.id !== lobby) };
}
/** Desde cuándo cuenta un enlace: reenviarlo es volver a invitar. */
const madeAt = (inv: { created_at: Date; renewed_at?: Date | null }) => inv.renewed_at ?? inv.created_at;
/** De los grupos de un enlace que ya no abre nada, en los que esta persona ya está: a ella la sigue llevando a su grupo. */
async function alreadyIn(c: Tx, userId: string, ids: (string | null)[]): Promise<string[]> {
  const { rows } = await c.query(
    `SELECT c.id FROM conversations c JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = $1 AND m.removed_at IS NULL
       JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = $1 AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())
      WHERE c.id = ANY($2) AND c.archived_at IS NULL ORDER BY c.created_at`, [userId, ids.filter(Boolean)]);
  return rows.map((r) => r.id);
}

/** Sin cuenta, lo que alguien hizo a su nombre no le abre la puerta a un correo personal: si es para cualquiera o para uno así, hay que decirlo. */
export async function workEmailOnly(db: Db | Tx, inviterId: string, email: string | null | undefined): Promise<boolean> {
  return signupMode() !== 'open' && (!email || isPublicDomain(emailDomain(email))) && !(await fromCompany(db, inviterId));
}

/** `counted`: quien llama ya la descontó del tope del día (un grupo nuevo con varios invitados). */
export async function createInvitation(userId: string, workspaceId: string, input: z.infer<typeof CreateInvitationInput>, counted = false) {
  const inv = await tx(async (c) => {
    await ensureMayInvite(c, userId, workspaceId, input.role);
    if (input.conversationIds.length) {
      // Solo puedes invitar a conversaciones donde tú mismo participas.
      const { rows } = await c.query(
        `SELECT c.id FROM conversations c JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = $2 AND m.removed_at IS NULL
          WHERE c.workspace_id = $1 AND c.id = ANY($3) AND c.kind = 'group'`,
        [workspaceId, userId, input.conversationIds],
      );
      if (rows.length !== new Set(input.conversationIds).size) throw badRequest('Solo puedes invitar a grupos compartidos donde participas');
      await ensureOpens(c, userId, workspaceId, input.conversationIds);
    }
    if (input.role === 'guest' && !input.conversationIds.length) throw badRequest('Un tercero invitado debe entrar a grupos concretos');
    // «Tu organización» no suma otras empresas: quien viene de fuera entra como tercero invitado.
    const home = await c.query('SELECT 1 FROM workspaces WHERE id = $1 AND is_org_home', [workspaceId]);
    if (home.rowCount && input.role !== 'guest') throw badRequest('En los grupos de tu organización, las personas de fuera entran como invitadas');
    if (input.multiUse && input.email) throw badRequest('Un enlace para varias personas no lleva correo');
    if (input.email) await prepareInvitationFor(c, 'workspace', workspaceId, input.email);
    if (input.email && !counted) await spendInviteMails(c, userId, [input.email]);
    const token = randomToken(24);
    // Sin correo es un enlace para compartir: también lleva un código corto para escribirlo en la app.
    const code = input.email ? null : randomInviteCode();
    const { rows } = await c.query(
      `INSERT INTO invitations (token_hash, workspace_id, invited_by, email, role, conversation_ids, history, access_until, expires_at, lang, code_hash, multi_use)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(days => $9), $10, $11, $12) RETURNING id, expires_at`,
      [sha256(token), workspaceId, userId, input.email ?? null, input.role, input.conversationIds, input.history, input.accessUntil ?? null, input.expiresInDays, input.lang,
        code ? inviteCodeHash(normalizeInviteCode(code)!) : null, Boolean(input.multiUse && !input.email)],
    );
    await audit(c, userId, 'invitation.created', { type: 'invitation', id: rows[0].id, workspaceId }, { role: input.role, email: input.email ?? null, multiUse: Boolean(input.multiUse) });
    return { id: rows[0].id as string, token, code, expiresAt: rows[0].expires_at as Date, ...(await workEmailOnly(c, userId, input.email) ? { workEmailOnly: true as const } : {}) };
  });
  const mail = input.email ? await deliverInvitation('workspace', inv.id, inv.token) : null;
  return { ...inv, url: invitationUrl('workspace', inv.token), emailSent: mail?.status === 'sent', emailStatus: mail?.status ?? null };
}

/** El token de /invite/<token>. Un enlace mal copiado no es una invitación. */
function inviteToken(next: string | null | undefined): string | null {
  const m = /^\/invite\/([^/?#]+)/.exec(next ?? '');
  try { return m ? decodeURIComponent(m[1]!) : null; } catch { return null; }
}

/**
 * CH102e ¿`next` es el enlace vigente de un grupo (/invite/<token>, para varias personas y sin correo) hecho por alguien de la empresa `orgId`? Con uno
 * así, quien se registra entra a esa empresa aunque pida invitación. El que hizo otra gente no vale: a cualquiera le bastaría hacerse uno.
 */
export async function groupLinkOf(db: Db | Tx, next: string | null | undefined, orgId: string): Promise<boolean> {
  const token = inviteToken(next);
  if (!token) return false;
  const { rows: [inv] } = await db.query(
    `SELECT i.* FROM invitations i JOIN organization_memberships m ON m.user_id = i.invited_by AND m.org_id = $3 AND m.suspended_at IS NULL
      WHERE ${INVITE_MATCH} AND i.email IS NULL AND i.role <> 'guest'`, [...inviteKeys(token), orgId]);
  const opens = inv && inviteValid(inv) ? await inviteOpens(db, inv) : null;
  return !!opens && (!!opens.groups.length || inv.conversation_ids.includes(opens.lobby));
}

/** El grupo o el espacio del enlace con el que alguien pidió su cuenta, y de quién es: al confirmar también entra ahí, y tiene que verlo antes. */
export async function linkGroup(next: string | null | undefined): Promise<{ name: string; by: string } | null> {
  const token = inviteToken(next), p = token ? await previewInvitation(token).catch(() => null) : null;
  return p?.valid ? { name: p.groupNames?.length ? p.groupNames.join(', ') : p.orgName ?? p.workspaceName, by: p.invitedByName } : null;
}

/** Con qué invitaron a quien crea su cuenta: 'mine' = el enlace que trae es para su correo; 'link' = es uno para varias personas; 'mail' = llega sin enlace, pero a su correo lo invitaron. */
export type Invited = 'mine' | 'link' | 'mail' | null;
/** Está en chaggu con una empresa. Quien entró a su nombre invita a quien ya tiene cuenta, pero no le abre una a otro con un correo personal. */
export async function fromCompany(db: Db | Tx, userId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `SELECT 1 FROM organization_memberships om JOIN organizations o ON o.id = om.org_id WHERE om.user_id = $1 AND om.suspended_at IS NULL AND NOT o.solo LIMIT 1`, [userId]);
  return !!rowCount;
}
/** La invitación (`i`) es para el buzón $n (su valor: `mailbox(correo)`). Los de Gmail son el mismo con puntos, sin ellos o con «+algo». */
const toMailbox = (email: string, n: number) => (isGmail(email)
  ? `(split_part(lower(i.email::text), '@', 2) IN ('gmail.com','googlemail.com') AND replace(split_part(split_part(lower(i.email::text), '@', 1), '+', 1), '.', '') || '@gmail.com' = $${n})`
  : `lower(i.email::text) = $${n}`);
const INVITE_KINDS = [['invitations', inviteOpens], ['org_invitations', orgInviteStands]] as const;
/** CH125 ¿Alguien invitó a esta persona? Solo cuenta la invitación que hoy abre algo. `next`: a dónde iba (/invite/<token>). */
export async function invitedToChaggu(db: Db | Tx, email: string, next: string | null | undefined): Promise<Invited> {
  const personal = isPublicDomain(emailDomain(email));
  const token = inviteToken(next);
  const opens = async (sql: string, values: unknown[], found: 'link' | 'mail'): Promise<Invited> => {
    for (const [table, still] of INVITE_KINDS) {
      const { rows } = await db.query(`SELECT i.* FROM ${table} i WHERE ${sql} AND i.revoked_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC LIMIT 5`, values);
      for (const inv of rows) {
        if (!inviteValid(inv) || (inv.email && !sameMailbox(inv.email, email))) continue;
        if (await still(db, inv) && (!personal || await fromCompany(db, inv.invited_by))) return found === 'mail' ? 'mail' : inv.email ? 'mine' : 'link';
      }
    }
    return null;
  };
  return (token ? await opens(INVITE_MATCH, inviteKeys(token), 'link') : null) ?? opens(toMailbox(email, 1), [mailbox(email)], 'mail');
}
/** El enlace con el que llegó: a qué correo va y si lo hizo alguien con empresa, o que ya no abre nada. Para explicar por qué no le sirve. */
export async function linkFacts(db: Db | Tx, next: string | null | undefined): Promise<{ email: string | null; company: boolean } | 'dead' | null> {
  const token = inviteToken(next);
  if (!token) return null;
  for (const [table, still] of INVITE_KINDS) {
    const { rows: [inv] } = await db.query(`SELECT i.* FROM ${table} i WHERE ${INVITE_MATCH}`, inviteKeys(token));
    if (inv && inviteValid(inv) && await still(db, inv)) return { email: inv.email, company: await fromCompany(db, inv.invited_by) };
  }
  return 'dead';
}
/**
 * Las invitaciones vigentes al equipo de una empresa que le mandaron a ese buzón, con el nombre de la empresa (`org_name`). Con el correo de una
 * empresa, primero la de donde ya hay alguien de ese dominio: es la que más parece la suya. Si no, la última.
 */
export async function mailedTeams(db: Db | Tx, email: string): Promise<any[]> {
  const kin = isPublicDomain(emailDomain(email)) ? '' : `${KIN('i.org_id', "split_part($1, '@', 2)")} DESC, `;
  const { rows } = await db.query(
    `SELECT i.*, o.name AS org_name FROM org_invitations i JOIN organizations o ON o.id = i.org_id WHERE ${toMailbox(email, 1)}
        AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() ORDER BY ${kin}i.created_at DESC LIMIT 5`, [mailbox(email)]);
  const live: any[] = [];
  for (const inv of rows) if (await orgInviteStands(db, inv) && await fromCompany(db, inv.invited_by)) live.push(inv);
  return live;
}
/**
 * El equipo al que entra sin preguntarle: con un correo personal, el que la invitó; con el de una empresa, solo el de la que comprobó ese dominio
 * (`ownerId`). Invitar a la gente de otra empresa no la vuelve de la mía.
 */
export const surelyTheirs = (teams: any[], email: string, ownerId: string | null | undefined): any | null =>
  teams.find((inv) => isPublicDomain(emailDomain(email)) || inv.org_id === ownerId) ?? null;
/** Esa invitación al equipo de una empresa, si hoy sirve. */
export async function liveTeamInvite(db: Db | Tx, id: string): Promise<{ orgId: string; orgName: string } | null> {
  const { rows: [inv] } = await db.query('SELECT i.*, o.name AS org_name FROM org_invitations i JOIN organizations o ON o.id = i.org_id WHERE i.id = $1', [id]);
  return inv && inviteValid(inv) && await orgInviteStands(db, inv) ? { orgId: inv.org_id, orgName: inv.org_name } : null;
}
const otherMailbox = (email: string) => new ApiError(403, 'invite_other_email', `Esta invitación es para ${maskEmail(email)}. Entra con la cuenta de ese correo o pide que te inviten a este.`, { email: maskEmail(email), reason: 'other_email' });

/** Recién creada la cuenta, entra por el enlace que traía (`next`: /invite/<token>). Devuelve a qué grupo llevarlo. */
export async function acceptLink(userId: string, next: string | null | undefined): Promise<string | null> {
  const token = inviteToken(next);
  if (!token) return null;
  try { return (await acceptInvitation(userId, token, {})).conversationIds[0] ?? null; } catch { return null; }
}
/**
 * Abrió su cuenta con un correo al que lo habían invitado y no trajo el enlace: queda adentro de esos grupos y en el equipo que lo invitó, si no hay
 * que preguntarle (`surelyTheirs`). Devuelve a qué grupo llevarlo.
 */
export async function acceptMailed(userId: string): Promise<string | null> {
  const { rows: [me] } = await pool.query('SELECT email FROM users WHERE id = $1', [userId]);
  const { rows } = await pool.query(
    `SELECT i.id FROM invitations i WHERE ${toMailbox(me.email, 1)} AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC LIMIT 5`, [mailbox(me.email)]);
  let first: string | null = null;
  const accept = async (by: { id: string }) => { try { const at = (await acceptInvitation(userId, by, {})).conversationIds[0]; first ??= at ?? null; } catch { /* la que ya no abre nada no estorba */ } };
  for (const r of rows) await accept({ id: r.id });
  const team = surelyTheirs(await mailedTeams(pool, me.email), me.email, (await claimedBy(pool, emailDomain(me.email)))?.orgId);
  if (team) await accept({ id: team.id });
  return first;
}

/** El enlace trae el token; en la app también se puede escribir el código corto. Ambos se buscan por hash. */
const INVITE_MATCH = '(i.token_hash = $1 OR i.code_hash = $2)';
function inviteKeys(tokenOrCode: string): [Buffer, Buffer | null] {
  const code = normalizeInviteCode(tokenOrCode);
  return [sha256(tokenOrCode), code ? inviteCodeHash(code) : null];
}
const inviteValid = (r: { accepted_at: Date | null; revoked_at: Date | null; expires_at: Date; multi_use: boolean }) =>
  (r.multi_use || !r.accepted_at) && !r.revoked_at && new Date(r.expires_at) > new Date();

export async function previewInvitation(token: string): Promise<InvitationPreviewDTO> {
  const { rows } = await pool.query(
    `SELECT i.role, i.email, i.expires_at, i.accepted_at, i.revoked_at, i.multi_use, i.invited_by, i.conversation_ids, i.workspace_id, w.name, w.counterpart_name, w.is_org_home, own.name AS owning_name,
            u.name AS inviter, o.id AS inviter_org_id, o.name AS inviter_org, k.workspace_id AS community_id, k.description, k.icon, k.color, k.avatar_file_id,
            CASE WHEN k.workspace_id IS NOT NULL THEN (SELECT count(*)::int FROM workspace_memberships wm WHERE wm.workspace_id = w.id AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())) END AS members
       FROM invitations i JOIN workspaces w ON w.id = i.workspace_id JOIN organizations own ON own.id = w.owning_org_id JOIN users u ON u.id = i.invited_by
       LEFT JOIN communities k ON k.workspace_id = w.id
       LEFT JOIN organizations o ON o.id = u.primary_org_id AND NOT o.solo WHERE ${INVITE_MATCH}`,
    inviteKeys(token),
  );
  const r = rows[0];
  if (!r) return previewOrgInvite(token);
  const [opens, firm, onlyWork] = await Promise.all([inviteOpens(pool, r), r.inviter_org_id ? orgVerification(pool, [r.inviter_org_id]) : null, workEmailOnly(pool, r.invited_by, r.email)]);
  return {
    workspaceName: spaceNameOpen(r), invitedByName: r.inviter, invitedByOrg: r.inviter_org ?? '', role: r.role, email: r.email,
    expiresAt: new Date(r.expires_at).toISOString(),
    valid: inviteValid(r) && !!opens,
    groupNames: (opens?.groups ?? []).map((g) => g.name).filter((x): x is string => !!x), multiUse: r.multi_use, orgHome: r.is_org_home,
    ...(r.community_id ? { community: { id: r.community_id, description: r.description, icon: r.icon, color: r.color, photoUrl: r.avatar_file_id ? `/api/v1/avatars/${r.avatar_file_id}` : null, memberCount: r.members } } : {}),
    // El nombre de una empresa es lo que alguien escribió: a quien no la conoce se le muestra el dominio que comprobó, o que no lo ha hecho.
    ...(firm ? { invitedByDomain: firm.get(r.inviter_org_id)?.mail ?? null } : {}), ...(onlyWork ? { workEmailOnly: true as const } : {}),
  };
}

/** `by`: el token o el código que trae la persona; por `id` (de un espacio o de una empresa), solo el servidor (acceptMailed). */
export async function acceptInvitation(userId: string, by: string | { id: string }, input: z.infer<typeof AcceptInvitationInput>) {
  return tx(async (c) => {
    const { rows } = typeof by === 'string' ? await c.query(`SELECT * FROM invitations i WHERE ${INVITE_MATCH} FOR UPDATE`, inviteKeys(by))
      : await c.query('SELECT * FROM invitations WHERE id = $1 FOR UPDATE', [by.id]);
    const inv = rows[0];
    if (!inv) return acceptOrgInvite(c, userId, by);
    const me = await c.query('SELECT email, name FROM users WHERE id = $1', [userId]), valid = inviteValid(inv);
    if (valid && inv.email && !sameMailbox(inv.email, String(me.rows[0].email))) throw otherMailbox(inv.email);
    const { orgId } = await primaryOrg(c, userId, input.orgId);
    const lobbyId = (await communityOf(c, inv.workspace_id))?.announcementsId;
    await lockChats(c, [...inv.conversation_ids, ...(lobbyId ? [lobbyId] : [])]);
    const opens = valid ? await inviteOpens(c, inv, { userId, since: madeAt(inv) }) : null;
    // Ya se usó, venció o no abre nada: a quien vuelve por el mismo enlace y sigue adentro lo lleva a su grupo.
    if (!opens) {
      const here = await alreadyIn(c, userId, inv.conversation_ids), lobby = here.length ? null : (await communityOf(c, inv.workspace_id))?.announcementsId;
      if (lobby) here.push(...await alreadyIn(c, userId, [lobby]));
      if (here.length) return { workspaceId: inv.workspace_id as string | null, conversationIds: here, kind: 'workspace' as const };
      throw deadInvite();
    }
    const open = opens.groups;
    if (opens.lobby) return acceptCommunity(c, inv, opens.lobby, open.map((g) => g.id), userId, orgId, me.rows[0].name);
    // CH102f Un solo enlace para todos: quien entra con el correo de una empresa entra con su empresa; con un correo
    // personal (gmail, hotmail…) y una empresa que aún no está en la relación, o a su nombre, entra como invitado a título propio.
    // Con un enlace a su correo, quien va a su nombre es la otra parte de una relación que aún no la tiene, pero no una empresa más.
    let solo = false;
    if (inv.role === 'member') {
      const { rows: [own] } = await c.query(
        `SELECT o.solo, wo.org_id IS NOT NULL AS here, EXISTS (SELECT 1 FROM org_domains WHERE org_id = o.id AND verified_at IS NOT NULL) AS proven,
                w.is_org_home OR EXISTS (SELECT 1 FROM workspace_organizations x WHERE x.workspace_id = w.id AND x.org_id <> w.owning_org_id AND x.left_at IS NULL) AS complete
           FROM organizations o JOIN workspaces w ON w.id = $1 LEFT JOIN workspace_organizations wo ON wo.workspace_id = w.id AND wo.org_id = o.id AND wo.left_at IS NULL WHERE o.id = $2`, [inv.workspace_id, orgId]);
      const many = inv.multi_use && !inv.email;
      solo = own.solo;
      if (!own.here && (own.solo ? many || own.complete : many && !own.proven && isPublicDomain(emailDomain(String(me.rows[0].email ?? ''))))) inv.role = 'guest';
    }
    const existing = await c.query('SELECT role, revoked_at FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2', [inv.workspace_id, userId]);
    // Viralidad: la primera persona de una empresa nueva en la relación queda como coadministradora, para que su
    // empresa invite a su gente y arme sus propios grupos sin depender de quien la invitó.
    const firstOfOrg = inv.role !== 'guest' && !(await c.query(
      'SELECT 1 FROM workspace_organizations WHERE workspace_id = $1 AND org_id = $2 AND left_at IS NULL', [inv.workspace_id, orgId])).rowCount;
    const role = firstOfOrg && inv.role === 'member' ? 'admin' : inv.role;
    if (existing.rows[0] && !existing.rows[0].revoked_at && existing.rows[0].role !== 'guest' && inv.role === 'guest') {
      // Ya es participante pleno: no se degrada a tercero.
    } else {
      await c.query(
        `INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role, sponsor_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (workspace_id, user_id) DO UPDATE SET org_id = EXCLUDED.org_id, sponsor_id = EXCLUDED.sponsor_id,
           -- Abrir el enlace de otro grupo no le quita el cargo que ya tenía.
           role = CASE WHEN workspace_memberships.revoked_at IS NULL AND (workspace_memberships.role = 'lead' OR (workspace_memberships.role = 'admin' AND EXCLUDED.role = 'member'))
                       THEN workspace_memberships.role ELSE EXCLUDED.role END,
           expires_at = EXCLUDED.expires_at, revoked_at = NULL, joined_at = CASE WHEN workspace_memberships.revoked_at IS NULL THEN workspace_memberships.joined_at ELSE now() END`,
        [inv.workspace_id, userId, inv.role === 'guest' ? null : orgId, role, inv.invited_by, inv.role === 'guest' ? inv.access_until : null],
      );
    }
    // Un tercero no suma su empresa al espacio: participa a título propio.
    if (inv.role !== 'guest') {
      await c.query(
        'INSERT INTO workspace_organizations (workspace_id, org_id) VALUES ($1,$2) ON CONFLICT (workspace_id, org_id) DO UPDATE SET left_at = NULL',
        [inv.workspace_id, orgId],
      );
    }
    // CH102 Bienvenida: si es la primera persona de su empresa en la relación, el aviso lleva las dos empresas y los
    // clientes nuevos lo pintan como tarjeta de bienvenida; los viejos siguen mostrando «se unió por invitación».
    let welcome: Record<string, unknown> = {};
    if (firstOfOrg && !solo) {
      const names = await c.query(
        `SELECT (SELECT name FROM organizations WHERE id = $1) AS company,
                (SELECT o.name FROM workspaces w JOIN organizations o ON o.id = w.owning_org_id WHERE w.id = $2) AS host`,
        [orgId, inv.workspace_id]);
      if (names.rows[0]?.company) welcome = { company: names.rows[0].company, companyId: orgId, host: names.rows[0].host ?? '' };
    }
    for (const { id: convId } of open) {
      const added = await addConversationMembers(c, convId, [userId], inv.invited_by, inv.history);
      if (added.length) await appendMessage(c, { conversationId: convId, authorId: userId, kind: 'system', body: sys('member.joined', { name: me.rows[0].name, ...welcome }) });
    }
    // Un enlace para varias personas sigue vigente: solo cuenta los usos.
    if (inv.multi_use) await c.query('UPDATE invitations SET uses = uses + 1 WHERE id = $1', [inv.id]);
    else await c.query('UPDATE invitations SET accepted_by = $2, accepted_at = now() WHERE id = $1', [inv.id, userId]);
    // Los demás participantes del espacio ven a la persona nueva en su directorio.
    const others = await c.query('SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND revoked_at IS NULL', [inv.workspace_id]);
    await scopeChanged(c, others.rows.map((r) => r.user_id), 'workspace.member_joined');
    await audit(c, userId, 'invitation.accepted', { type: 'invitation', id: inv.id, workspaceId: inv.workspace_id }, { role: inv.role, orgId });
    return { workspaceId: inv.workspace_id as string | null, conversationIds: open.map((g) => g.id), kind: 'workspace' as const };
  });
}

/**
 * Entrar a una comunidad por su enlace. A diferencia de una relación, da igual de qué empresa sea: nadie queda como
 * invitado, su empresa no se suma al espacio y nadie pasa a administrar por ser el primero de la suya.
 */
async function acceptCommunity(c: Tx, inv: any, announcementsId: string, named: string[], userId: string, orgId: string, name: string) {
  const joined = await c.query(
    `INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role, sponsor_id) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET org_id = EXCLUDED.org_id, role = EXCLUDED.role, sponsor_id = EXCLUDED.sponsor_id, expires_at = NULL, revoked_at = NULL, revoked_by = NULL, joined_at = now()
       WHERE workspace_memberships.revoked_at IS NOT NULL OR workspace_memberships.expires_at < now() RETURNING user_id`,
    [inv.workspace_id, userId, orgId, inv.role === 'admin' ? 'admin' : 'member', inv.invited_by]);
  if (joined.rowCount) await joinedCommunity(c, inv.workspace_id, [userId], inv.invited_by);
  // Además de los avisos y los generales, los grupos que nombre la invitación.
  for (const convId of named) {
    const added = await addConversationMembers(c, convId, [userId], inv.invited_by, inv.history);
    if (added.length) await appendMessage(c, { conversationId: convId, authorId: userId, kind: 'system', body: sys('member.joined', { name }) });
  }
  if (inv.multi_use) await c.query('UPDATE invitations SET uses = uses + 1 WHERE id = $1', [inv.id]);
  else await c.query('UPDATE invitations SET accepted_by = $2, accepted_at = now() WHERE id = $1', [inv.id, userId]);
  await audit(c, userId, 'invitation.accepted', { type: 'invitation', id: inv.id, workspaceId: inv.workspace_id }, { role: inv.role, orgId, community: true });
  return { workspaceId: inv.workspace_id as string | null, conversationIds: named.length ? named : [announcementsId], kind: 'workspace' as const };
}

// ---------- Invitación a la empresa con grupos (org_invitations, migración 024) ----------
/**
 * Valida los grupos de una invitación a la empresa: todos del mismo espacio (si viene `workspaceId`, ese),
 * group o internal de esta empresa, donde quien invita participa, y en un espacio donde quien invita
 * está como persona de esta empresa. Devuelve el espacio.
 */
export async function checkOrgInviteGroups(c: Tx, userId: string, orgId: string, conversationIds: string[], workspaceId?: string): Promise<string> {
  const ids = [...new Set(conversationIds)];
  const { rows } = await c.query(
    `SELECT c.id, c.workspace_id FROM conversations c
       JOIN conversation_memberships m ON m.conversation_id = c.id AND m.user_id = $1 AND m.removed_at IS NULL
       JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
       JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = $1 AND wm.org_id = $2
        AND wm.role <> 'guest' AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())
      WHERE c.id = ANY($3) AND c.archived_at IS NULL
        AND (c.kind = 'group' OR (c.kind = 'internal' AND c.internal_org_id = $2))`,
    [userId, orgId, ids],
  );
  const spaces = new Set(rows.map((r) => r.workspace_id as string));
  if (rows.length !== ids.length || spaces.size !== 1) throw badRequest('Solo puedes invitar a grupos de un mismo espacio donde participas como parte de tu empresa');
  const ws = [...spaces][0]!;
  if (workspaceId && workspaceId !== ws) throw badRequest('Los grupos no son de ese espacio');
  await ensureOpens(c, userId, ws, ids);
  return ws;
}

const orgInviteValid = inviteValid;
/**
 * El enlace de una empresa vale mientras quien lo hizo pueda hacer ese mismo enlace. Quien no la administra solo invita desde un grupo, así
 * que además debe poder abrir alguno: a quien sacan del grupo (o de la empresa) no le queda un enlace que siga metiendo gente.
 */
export async function orgInviteStands(db: Db | Tx, inv: { org_id: string; invited_by: string; role: string; conversation_ids: string[] }, guest?: { userId: string; since: Date }): Promise<boolean> {
  const groups = inv.conversation_ids ?? [];
  const admin = await ifAllowed(ensureMayInviteToOrg(db, inv.invited_by, inv.org_id, inv.role, groups.length));
  return admin === null ? false : admin || (await opensGroups(db, inv.invited_by, groups, guest)).length > 0;
}

async function findOrgInvite(c: Tx | typeof pool, by: string | { id: string }, lock: boolean) {
  const values: unknown[] = typeof by === 'string' ? inviteKeys(by) : [by.id];
  const { rows } = await c.query(`SELECT * FROM org_invitations i WHERE ${typeof by === 'string' ? INVITE_MATCH : 'i.id = $1'} ${lock ? 'FOR UPDATE' : ''}`, values);
  return rows[0] ?? null;
}

/** Vista previa de una invitación a la empresa por el mismo `/invitations/:token` (token o código). */
async function previewOrgInvite(token: string): Promise<InvitationPreviewDTO> {
  const inv = await findOrgInvite(pool, token, false);
  if (!inv) throw notFound('Invitación');
  const [open, stands, firm] = await Promise.all([opensGroups(pool, inv.invited_by, inv.conversation_ids), orgInviteStands(pool, inv), orgVerification(pool, [inv.org_id])]);
  const { rows } = await pool.query(
    `SELECT o.name AS org_name, u.name AS inviter, w.name, w.counterpart_name, w.is_org_home, w.owning_org_id, own.name AS owning_name
       FROM organizations o JOIN users u ON u.id = $2 LEFT JOIN workspaces w ON w.id = $3 LEFT JOIN organizations own ON own.id = w.owning_org_id WHERE o.id = $1`,
    [inv.org_id, inv.invited_by, open.length ? inv.workspace_id : null],
  );
  const r = rows[0];
  return {
    workspaceName: r.is_org_home || !r.name ? r.org_name : spaceNameFor(r, r.owning_org_id === inv.org_id, [r.org_name]), invitedByName: r.inviter, invitedByOrg: r.org_name,
    role: inv.role, email: inv.email, expiresAt: new Date(inv.expires_at).toISOString(), valid: orgInviteValid(inv) && stands,
    groupNames: open.map((g) => g.name).filter((x): x is string => !!x), multiUse: inv.multi_use, orgHome: Boolean(r.is_org_home), kind: 'org', orgName: r.org_name,
    invitedByDomain: firm.get(inv.org_id)?.mail ?? null,
  };
}

/** Grupos de una invitación a la empresa, para `/org-invitations/:token` (registro). */
export async function orgInviteGroupNames(inviterId: string, conversationIds: string[]): Promise<string[]> {
  return (await opensGroups(pool, inviterId, conversationIds)).map((g) => g.name).filter((x): x is string => !!x);
}

/**
 * Tras entrar a la empresa por una invitación: al espacio como persona de esa empresa y a sus grupos,
 * con el historial elegido. Si el espacio o un grupo ya no existen, o quien invitó ya no puede abrirlos, se omiten.
 */
export async function joinOrgInviteGroups(c: Tx, userId: string, inv: { org_id: string; invited_by: string; workspace_id: string | null; conversation_ids: string[]; history: 'now' | 'all'; created_at: Date; renewed_at?: Date | null }) {
  if (!inv.workspace_id || !inv.conversation_ids?.length) return { workspaceId: null as string | null, conversationIds: [] as string[] };
  // A una comunidad se entra por sus avisos: si quien invitó ya no la administra, o de ella sacaron a esta persona, no entra.
  const com = await communityOf(c, inv.workspace_id);
  const can = new Set((await opensGroups(c, inv.invited_by, [...inv.conversation_ids, com?.announcementsId ?? null], { userId, since: madeAt(inv) })).map((g) => g.id));
  const open = inv.conversation_ids.filter((id) => can.has(id));
  if (!open.length || (com && !can.has(com.announcementsId))) return { workspaceId: null, conversationIds: [] };
  const w = await c.query('SELECT 1 FROM workspaces WHERE id = $1 AND archived_at IS NULL', [inv.workspace_id]);
  if (!w.rowCount) return { workspaceId: null, conversationIds: [] };
  const inside = await c.query('SELECT 1 FROM workspace_memberships WHERE workspace_id = $1 AND user_id = $2 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())', [inv.workspace_id, userId]);
  await c.query(
    `INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role, sponsor_id) VALUES ($1,$2,$3,'member',$4)
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET revoked_at = NULL, revoked_by = NULL, expires_at = NULL, org_id = EXCLUDED.org_id,
       role = CASE WHEN workspace_memberships.role = 'guest' OR workspace_memberships.revoked_at IS NOT NULL THEN 'member' ELSE workspace_memberships.role END,
       joined_at = CASE WHEN workspace_memberships.revoked_at IS NULL THEN workspace_memberships.joined_at ELSE now() END`,
    [inv.workspace_id, userId, inv.org_id, inv.invited_by],
  );
  if (com) { if (!inside.rowCount) await joinedCommunity(c, inv.workspace_id, [userId], inv.invited_by); }
  else {
    await c.query(
      'INSERT INTO workspace_organizations (workspace_id, org_id) VALUES ($1,$2) ON CONFLICT (workspace_id, org_id) DO UPDATE SET left_at = NULL',
      [inv.workspace_id, inv.org_id],
    );
  }
  const { rows: convs } = await c.query(
    `SELECT id FROM conversations WHERE id = ANY($1) AND workspace_id = $2 AND archived_at IS NULL
        AND (kind = 'group' OR (kind = 'internal' AND internal_org_id = $3)) ORDER BY created_at`,
    [open, inv.workspace_id, inv.org_id],
  );
  const name = (await c.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0].name;
  const joined: string[] = [];
  for (const { id } of convs) {
    const added = await addConversationMembers(c, id, [userId], inv.invited_by, inv.history);
    if (added.length) await appendMessage(c, { conversationId: id, authorId: userId, kind: 'system', body: sys('member.joined', { name }) });
    joined.push(id);
  }
  const others = await c.query('SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND revoked_at IS NULL', [inv.workspace_id]);
  await scopeChanged(c, others.rows.map((r) => r.user_id), 'workspace.member_joined');
  return { workspaceId: inv.workspace_id, conversationIds: joined };
}

/** Marca el uso de una invitación a la empresa (un enlace para varias personas solo cuenta usos). */
export async function consumeOrgInvite(c: Tx, inv: { id: string; multi_use: boolean }, userId: string) {
  if (inv.multi_use) await c.query('UPDATE org_invitations SET uses = uses + 1 WHERE id = $1', [inv.id]);
  else await c.query('UPDATE org_invitations SET accepted_by = $2, accepted_at = now() WHERE id = $1', [inv.id, userId]);
}

/**
 * Con sesión: aceptar una invitación a la empresa (enlace o código). Quien ya tiene cuenta entra a la
 * empresa como otra membresía (su empresa principal no cambia, salvo que estuviera a su nombre) y a los grupos de la invitación.
 * Si ya era de la empresa, solo entra a los grupos.
 */
export async function acceptOrgInvite(c: Tx, userId: string, by: string | { id: string }) {
  const inv = await findOrgInvite(c, by, true);
  if (!inv) throw notFound('Invitación');
  // Los chats que abre se toman antes de mirar si todavía vale: a quien están sacando no la vuelve a meter.
  const lobby = inv.workspace_id ? (await communityOf(c, inv.workspace_id))?.announcementsId : null;
  await lockChats(c, [...(inv.conversation_ids ?? []), ...(lobby ? [lobby] : [])]);
  /** No le abre nada: si ya está en uno de sus grupos, la lleva allá. */
  const nothing = async () => {
    const here = await alreadyIn(c, userId, inv.conversation_ids ?? []);
    if (here.length) return { workspaceId: inv.workspace_id as string | null, conversationIds: here, kind: 'workspace' as const };
    throw deadInvite();
  };
  if (!orgInviteValid(inv)) {
    const { rowCount: mate } = await c.query('SELECT 1 FROM organization_memberships WHERE org_id = $1 AND user_id = $2 AND suspended_at IS NULL', [inv.org_id, userId]);
    return mate && !inv.conversation_ids?.length ? { workspaceId: null, conversationIds: [], orgId: inv.org_id as string, kind: 'org' as const } : nothing();
  }
  if (!(await orgInviteStands(c, inv, { userId, since: madeAt(inv) }))) return nothing();
  const me = await c.query('SELECT email FROM users WHERE id = $1', [userId]);
  if (inv.email && !sameMailbox(inv.email, String(me.rows[0].email))) throw otherMailbox(inv.email);
  const joinedOrg = await enterCompany(c, userId, inv.org_id, inv.role);
  const joined = await joinOrgInviteGroups(c, userId, inv);
  // Ya era de la empresa y no le queda grupo por abrir.
  if (!joinedOrg && inv.conversation_ids?.length && !joined.conversationIds.length) return nothing();
  await consumeOrgInvite(c, inv, userId);
  await audit(c, userId, 'org_invitation.accepted', { type: 'organization', id: inv.org_id }, { invitationId: inv.id, joinedOrg, groups: joined.conversationIds.length });
  return { workspaceId: joined.workspaceId, conversationIds: joined.conversationIds, orgId: inv.org_id as string, kind: 'org' as const };
}

// ---------- Bifurcaciones: derivar y devolver ----------
/**
 * Deriva una conversación nueva desde un mensaje, para resolver algo aparte sin
 * mover el hilo original:
 *  - same: misma audiencia que el origen.
 *  - internal: solo las personas de mi empresa que están en el origen.
 *  - directive: quien deriva, el autor del mensaje y quienes lideran o administran el espacio.
 * La derivada empieza sin historial. En el origen queda un aviso sin el nombre,
 * porque no todos los del origen pueden ver la derivada.
 */
export async function deriveConversation(userId: string, parentId: string, input: { messageId: string; kind: 'same' | 'internal' | 'directive'; name?: string; reason?: string }) {
  return tx(async (c) => {
    const a = await conversationAccess(c, userId, parentId, 'post', true);
    const msg = await c.query('SELECT id, author_id, body, kind, seq FROM messages WHERE id = $1 AND conversation_id = $2', [input.messageId, parentId]);
    const m = msg.rows[0];
    if (!m || m.seq <= a.historyFromSeq || m.kind !== 'text') throw badRequest('Solo se deriva desde un mensaje visible de esta conversación');
    if (!a.workspaceId) return threadOutsideWorkspace(c, userId, parentId, m, input);
    const wa = await workspaceAccess(c, userId, a.workspaceId, 'nonguest');
    const parent = (await c.query('SELECT name, level FROM conversations WHERE id = $1', [parentId])).rows[0];

    const members = (await c.query(
      `SELECT cm.user_id, wm.org_id, wm.role FROM conversation_memberships cm
         JOIN workspace_memberships wm ON wm.workspace_id = $2 AND wm.user_id = cm.user_id AND wm.revoked_at IS NULL
          AND (wm.expires_at IS NULL OR wm.expires_at > now())
        WHERE cm.conversation_id = $1 AND cm.removed_at IS NULL`,
      [parentId, a.workspaceId],
    )).rows as { user_id: string; org_id: string | null; role: string }[];
    let ids: string[];
    let kind: 'group' | 'internal' = 'group';
    let level: string | null = parent.level ?? 'operativo';
    let internalOrgId: string | null = null;
    if (input.kind === 'same') ids = members.map((x) => x.user_id);
    else if (input.kind === 'internal') {
      if (!wa.orgId) throw badRequest('No perteneces a una empresa en este espacio');
      kind = 'internal'; level = null; internalOrgId = wa.orgId;
      ids = members.filter((x) => x.org_id === wa.orgId).map((x) => x.user_id);
    } else {
      level = 'directivo';
      const inside = new Set(members.map((x) => x.user_id));
      // En un grupo privado de una comunidad la dirección es quien lleva ese grupo: quien administra la comunidad puede no estar adentro.
      const leads = (a.closed ? await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL AND can_manage', [parentId])
        : await c.query("SELECT user_id FROM workspace_memberships WHERE workspace_id = $1 AND role IN ('lead','admin') AND revoked_at IS NULL", [a.workspaceId])).rows.map((r) => r.user_id);
      // Quien escribió entra si sigue en el chat. Un mensaje anónimo no es de nadie del chat: sumarlo diría quién es.
      ids = [...(inside.has(m.author_id) ? [m.author_id] : []), ...leads.filter((u) => !a.closed || inside.has(u))];
    }
    ids = [...new Set([userId, ...ids])];
    await ensureNotBlocked(c, userId, ids.filter((id) => id !== userId));

    const excerpt = String(m.body).replace(/\s+/g, ' ').trim().slice(0, 80);
    const prefix = input.kind === 'internal' ? 'Diagnóstico' : input.kind === 'directive' ? 'Decisión' : 'Derivada';
    const name = input.name ?? `${prefix} · ${excerpt.slice(0, 40).replace(/\s+\S*$/, '')}`;
    const conv = await c.query(
      `INSERT INTO conversations (workspace_id, kind, level, name, internal_org_id, created_by, parent_conversation_id, parent_message_id, derive_kind, derive_reason, derived_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$6) RETURNING id`,
      [a.workspaceId, kind, level, name, internalOrgId, userId, parentId, m.id, input.kind, input.reason ?? null],
    );
    const childId: string = conv.rows[0].id;
    await addConversationMembers(c, childId, [userId], userId, 'all', true);
    const others = ids.filter((x) => x !== userId);
    if (others.length) await addConversationMembers(c, childId, others, userId, 'all');
    await appendMessage(c, { conversationId: childId, authorId: userId, kind: 'system', body: sys('derived.here', { parent: parent.name, excerpt, reason: input.reason ?? null }) });
    await appendMessage(c, { conversationId: parentId, authorId: userId, kind: 'system', body: sys('derived.from', { kind: input.kind, childId, messageId: m.id }) });
    await audit(c, userId, 'conversation.derived', { type: 'conversation', id: childId, workspaceId: a.workspaceId }, { parentId, kind: input.kind });
    return { id: childId };
  });
}

/**
 * Hilo desde un directo o un chat grupal (sin espacio): un chat grupal con las mismas personas, colgado del
 * mensaje (como en Slack). Solo existe el tipo «same»: sin espacio no hay empresa ni líderes a quienes llevarlo.
 */
async function threadOutsideWorkspace(c: Tx, userId: string, parentId: string, m: { id: string; body: string },
  input: { kind: 'same' | 'internal' | 'directive'; name?: string; reason?: string }) {
  if (input.kind !== 'same') throw badRequest('En un chat fuera de un espacio el hilo es con las mismas personas');
  const parent = (await c.query('SELECT name, parent_conversation_id FROM conversations WHERE id = $1', [parentId])).rows[0];
  if (parent?.parent_conversation_id) throw badRequest('Un hilo no se deriva otra vez: responde dentro del mismo hilo');
  const ids = (await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL', [parentId])).rows
    .map((r) => r.user_id as string);
  const others = [...new Set(ids)].filter((u) => u !== userId);
  await ensureNotBlocked(c, userId, others);
  const excerpt = String(m.body).replace(/\s+/g, ' ').trim().slice(0, 80);
  const name = input.name ?? `Hilo · ${excerpt.slice(0, 40).replace(/\s+\S*$/, '')}`;
  const { rows } = await c.query(
    `INSERT INTO conversations (kind, name, created_by, parent_conversation_id, parent_message_id, derive_kind, derive_reason, derived_by)
     VALUES ('multi', $1, $2, $3, $4, 'same', $5, $2) RETURNING id`,
    [name, userId, parentId, m.id, input.reason ?? null],
  );
  const childId: string = rows[0].id;
  await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$2)', [childId, userId]);
  for (const uid of others) await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$3)', [childId, uid, userId]);
  // Un directo no tiene nombre: el origen se nombra con las personas del chat.
  const names = parent?.name ? null : (await c.query('SELECT name FROM users WHERE id = ANY($1) ORDER BY name', [[userId, ...others]])).rows.map((r) => r.name as string);
  const parentName: string = parent?.name ?? names!.join(' · ');
  await appendMessage(c, { conversationId: childId, authorId: userId, kind: 'system', body: sys('derived.here', { parent: parentName, excerpt, reason: input.reason ?? null }) });
  await appendMessage(c, { conversationId: parentId, authorId: userId, kind: 'system', body: sys('derived.from', { kind: 'same', childId, messageId: m.id }) });
  await audit(c, userId, 'conversation.derived', { type: 'conversation', id: childId, workspaceId: null }, { parentId, kind: 'same' });
  await scopeChanged(c, [userId, ...others], 'side.created', { conversationId: childId });
  return { id: childId };
}

/** Devuelve el resultado de una derivada a su origen: publica el cierre allí y marca el reencuentro. */
export async function returnResult(userId: string, childId: string, summary: string) {
  return tx(async (c) => {
    await conversationAccess(c, userId, childId, 'post', true);
    const { rows } = await c.query('SELECT name, parent_conversation_id, returned_at, derive_kind FROM conversations WHERE id = $1', [childId]);
    const child = rows[0];
    if (!child?.parent_conversation_id) throw badRequest('Esta conversación no se derivó de otra');
    if (child.returned_at) throw conflict('Esta derivada ya devolvió su resultado');
    // Quien devuelve también debe poder escribir en el origen.
    await conversationAccess(c, userId, child.parent_conversation_id, 'post', true);
    const msg = await appendMessage(c, { conversationId: child.parent_conversation_id, authorId: userId, body: summary, mergedFrom: childId });
    if (child.derive_kind) {
      // El origen sabe de qué tipo vino (p. ej. «Desde un sidechat») aunque no pueda abrir la conversación.
      const { rows: up } = await c.query('UPDATE messages SET merged_kind = $2 WHERE id = $1 RETURNING *', [msg.id, child.derive_kind]);
      const message = toMessageDTO(up[0]);
      await appendEvent(c, child.parent_conversation_id, { type: 'message.updated', conversationId: child.parent_conversation_id, message }, msg.id);
    }
    await c.query('UPDATE conversations SET returned_at = now(), returned_message_id = $2 WHERE id = $1', [childId, msg.id]);
    await appendMessage(c, { conversationId: childId, authorId: userId, kind: 'system', body: sys('returned', {}) });
    const members = (await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = ANY($1) AND removed_at IS NULL', [[childId, child.parent_conversation_id]])).rows.map((r) => r.user_id);
    await scopeChanged(c, [...new Set(members)], 'conversation.returned');
    await audit(c, userId, 'conversation.returned', { type: 'conversation', id: childId }, { parentId: child.parent_conversation_id });
    return { parentId: child.parent_conversation_id as string, messageId: msg.id };
  });
}

// ---------- Conversaciones laterales ----------
const sideOutsider = (userIds: string[]) =>
  new ApiError(403, 'side_outsider', 'Solo puedes sumar a participantes de la conversación de origen o a colegas de tu empresa', { userIds });

/** Recorta un extracto a un límite sin cortar la última palabra (si hace falta recortar). */
function clip(text: string, max: number) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max).replace(/\s+\S*$/, '');
  return `${cut || text.slice(0, max)}…`;
}

/**
 * Quién puede entrar a una lateral: participantes del origen que ven el mensaje ancla
 * y colegas de mis empresas. Nadie más, para que el contenido no pase a otra empresa.
 */
async function sideAudience(c: Tx, actorId: string, parentId: string | null, anchorId: string | null, ids: string[]) {
  const anchorSeq = anchorId ? (await c.query('SELECT seq FROM messages WHERE id = $1', [anchorId])).rows[0]?.seq ?? null : null;
  const { rows } = await c.query(
    `SELECT u.id, EXISTS (SELECT 1 FROM organization_memberships a JOIN organization_memberships b ON b.org_id = a.org_id
                           WHERE a.user_id = $1 AND b.user_id = u.id) AS colleague
       FROM users u WHERE u.id = ANY($2) AND u.disabled_at IS NULL`,
    [actorId, ids],
  );
  const known = new Map(rows.map((r) => [r.id as string, r.colleague as boolean]));
  const readsOrigin = new Set<string>();
  const outsiders: string[] = [];
  for (const id of ids) {
    let inOrigin = false;
    if (parentId && known.has(id)) {
      try {
        const acc = await conversationAccess(c, id, parentId, 'read');
        inOrigin = anchorSeq === null || anchorSeq > acc.historyFromSeq;
      } catch { inOrigin = false; }
    }
    if (inOrigin) readsOrigin.add(id);
    if (!inOrigin && !known.get(id)) outsiders.push(id);
  }
  return { outsiders, readsOrigin };
}

/**
 * Abre una conversación lateral desde un mensaje: un chat multi privado con
 * parentId/parentMessageId del origen y deriveKind 'side'. En el origen no se
 * publica nada; solo sus miembros la ven (y su cliente pinta el chip bajo el ancla).
 */
export async function createSideConversation(userId: string, parentId: string, input: { messageId?: string; issueId?: string; userIds: string[]; question?: string }, existing?: Tx, historicalContext?: HistoricalSideContext) {
  if (historicalContext && !existing) throw new Error('historical_side_requires_transaction');
  const run = async (c: Tx) => {
    const a = await conversationAccess(c, userId, parentId, 'read', true);
    if (historicalContext) {
      const recovery = consumeHistoricalSide(historicalContext,c,userId,parentId,input.issueId);
      const { manifest:m,graph:g } = recovery;
      const record=g.record;
      if (record.id!==m.sideId || record.side_issue_id!==m.issueId || record.parent_conversation_id!==parentId || record.kind!=='multi' || record.derive_kind!=='side' || record.workspace_id!==null || record.internal_org_id || record.dm_key || record.parent_message_id || record.returned_message_id || record.avatar_file_id) throw new Error('historical_side_record_invalid');
      const issue=await c.query("SELECT 1 FROM issues WHERE id=$1 AND conversation_id=$2 AND visibility='all'",[m.issueId,parentId]);
      if (!issue.rowCount) throw new Error('historical_side_issue_invalid');
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`historical-side:${m.sideId}`]);
      const prior=await c.query('SELECT signature_digest,graph_sha256,batch_id FROM historical_side_recovery WHERE side_id=$1',[m.sideId]);
      const memberIds=g.membershipRecords.map(x=>x.user_id);
      if(!memberIds.length||new Set(memberIds).size!==memberIds.length||g.membershipRecords.some(x=>x.conversation_id!==m.sideId))throw Error('historical_side_members_invalid');
      const members=await c.query(`SELECT u.id,u.kind,u.disabled_at,EXISTS(SELECT 1 FROM historical_author h WHERE h.user_id=u.id) historical,
        EXISTS(SELECT 1 FROM conversation_memberships cm WHERE cm.conversation_id=$2 AND cm.user_id=u.id AND cm.removed_at IS NULL) parent_member
        FROM users u WHERE u.id=ANY($1::uuid[])`,[memberIds,parentId]);
      if(members.rowCount!==memberIds.length||members.rows.some(x=>x.kind==='human'?(x.disabled_at||!x.parent_member):(!x.historical||!x.disabled_at)))throw Error('historical_side_audience_invalid');
      const humans=new Set(members.rows.filter(x=>x.kind==='human').map(x=>x.id));
      if(!humans.size)throw Error('historical_side_human_missing');
      const messageIds=new Set(g.messageRecords.map(x=>x.id));
      if(messageIds.size!==g.messageRecords.length||g.messageRecords.some(x=>x.conversation_id!==m.sideId||!memberIds.includes(x.author_id)||(x.reply_to&&!messageIds.has(x.reply_to))||x.view_once||x.forwarded||x.topic_id||x.topic_by||(x.mentions?.length)||(x.reactions&&Object.keys(x.reactions).length)||(x.refs?.length)))throw Error('historical_side_messages_invalid');
      const seqs=g.messageRecords.map(x=>Number(x.seq));
      if(seqs.some(x=>!Number.isSafeInteger(x)||x<1)||new Set(seqs).size!==seqs.length||Math.max(0,...seqs)!==Number(record.last_message_seq))throw Error('historical_side_sequence_invalid');
      const eventSeqs=g.conversationEventRecords.map(x=>Number(x.event_seq));
      if(eventSeqs.some(x=>!Number.isSafeInteger(x)||x<1)||new Set(eventSeqs).size!==eventSeqs.length||Math.max(0,...eventSeqs)!==Number(record.last_event_seq)||g.conversationEventRecords.some(x=>x.conversation_id!==m.sideId||!['message.created','message.updated'].includes(x.type)||!messageIds.has(x.message_id)||x.payload?.message?.id!==x.message_id||x.payload?.conversationId!==m.sideId||!memberIds.includes(x.payload?.message?.authorId)))throw Error('historical_side_events_invalid');
      if(g.cursorRecords.some(x=>x.conversation_id!==m.sideId||!memberIds.includes(x.user_id)||Number(x.last_read_seq)>Number(record.last_message_seq)))throw Error('historical_side_cursors_invalid');
      if(prior.rowCount){
        if(prior.rows[0].signature_digest!==recovery.signatureDigest||prior.rows[0].graph_sha256!==m.graphSha256||prior.rows[0].batch_id!==m.batchId)throw Error('historical_side_conflict');
        await verifyHistoricalSide(c,g,humans);return {id:m.sideId};
      }
      // The author is retained in archival metadata/scope, NOT as an active
      // participant or workspace member. Only the previously authorized human
      // members receive operative sidechat membership.
      const allow:Record<string,Set<string>>={
        conversations:new Set('id workspace_id kind level name internal_org_id dm_key created_by created_at archived_at last_message_seq last_event_seq last_message_at parent_conversation_id parent_message_id derive_kind derive_reason derived_by returned_at returned_message_id avatar_file_id side_issue_id task_columns ticket_intake'.split(' ')),
        conversation_memberships:new Set('conversation_id user_id can_post can_manage history_from_seq added_by joined_at removed_at'.split(' ')),
        messages:new Set('id conversation_id seq author_id client_message_id kind body body_sha256 reply_to source_channel external_id created_at edited_at deleted_at merged_from_conversation_id forwarded link_preview attachments merged_kind mentions reactions external_reactions link_previews topic_id topic_by refs view_once view_once_body view_once_opened view_once_purged_at display_body'.split(' ')),
        conversation_events:new Set('conversation_id event_seq type message_id payload created_at'.split(' ')),
        read_cursors:new Set('conversation_id user_id last_read_seq updated_at revision'.split(' ')),
      };
      const json=new Set('task_columns ticket_intake forwarded link_preview attachments mentions reactions external_reactions link_previews refs view_once_opened payload'.split(' '));
      const insert=async(table:string,row:Record<string,any>)=>{const keys=Object.keys(row);if(!allow[table]||!keys.length||keys.some(k=>!allow[table]!.has(k)))throw Error('historical_side_column_invalid');
        await c.query(`INSERT INTO ${table} (${keys.map(k=>'"'+k+'"').join(',')}) VALUES (${keys.map((_,i)=>'$'+(i+1)).join(',')})`,keys.map(k=>row[k]!==null&&json.has(k)?JSON.stringify(row[k]):row[k]));};
      await insert('conversations',record);
      for(const member of members.rows)if(member.historical)await c.query('INSERT INTO historical_author_scope(user_id,conversation_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[member.id,m.sideId]);
      for(const member of g.membershipRecords){
        const cursor=g.cursorRecords.find(x=>x.user_id===member.user_id)??null;
        await c.query('INSERT INTO historical_side_membership_recovery(side_id,user_id,source_metadata) VALUES ($1,$2,$3)',[m.sideId,member.user_id,JSON.stringify({membership:member,cursor})]);
        if(humans.has(member.user_id))await insert('conversation_memberships',member);
      }
      for(const msg of [...g.messageRecords].sort((x,y)=>Number(x.seq)-Number(y.seq)))await insert('messages',msg);
      for(const event of g.conversationEventRecords)await insert('conversation_events',event);
      for(const cursor of g.cursorRecords)if(humans.has(cursor.user_id))await insert('read_cursors',cursor);
      await c.query('INSERT INTO historical_side_recovery(side_id,issue_id,signature_digest,graph_sha256,batch_id) VALUES ($1,$2,$3,$4,$5)',[m.sideId,m.issueId,recovery.signatureDigest,m.graphSha256,m.batchId]);
      await audit(c,userId,'conversation.historical_side_imported',{type:'conversation',id:m.sideId,workspaceId:a.workspaceId},{batchId:m.batchId,sourceSideId:m.sideId,sourceMembers:memberIds.length,messages:g.messageRecords.length});
      return {id:m.sideId};
    }
    // Desde un asunto: se ancla a su mensaje de origen si lo hay (y lo veo); el extracto es el título del asunto.
    let issue: { id: string; title: string; origin_message_id: string | null } | null = null;
    if (input.issueId) {
      const { rows: ir } = await c.query("SELECT id, title, origin_message_id, conversation_id, visibility FROM issues WHERE id = $1", [input.issueId]);
      if (!ir[0] || ir[0].conversation_id !== parentId || ir[0].visibility !== 'all') throw badRequest('La tarea no está en esta conversación');
      issue = ir[0];
    }
    const anchorId = input.messageId ?? issue?.origin_message_id ?? null;
    const { rows: mr } = anchorId ? await c.query(
      "SELECT m.id, m.author_id, m.body, m.kind, m.seq, m.deleted_at, COALESCE(m.anon->>'name', u.name) AS author_name FROM messages m JOIN users u ON u.id = m.author_id WHERE m.id = $1 AND m.conversation_id = $2",
      [anchorId, parentId],
    ) : { rows: [] as any[] };
    const visibleAnchor = mr[0] && mr[0].seq > a.historyFromSeq && mr[0].kind === 'text' && !mr[0].deleted_at ? mr[0] : null;
    if (!issue && !visibleAnchor) throw badRequest('Solo se abre una lateral desde un mensaje visible de esta conversación');
    const me = issue ? (await c.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0] : null;
    const m = visibleAnchor ?? { id: null, body: issue!.title, author_name: me?.name ?? '' };
    const others = [...new Set(input.userIds)].filter((u) => u !== userId);
    if (!others.length) throw badRequest('Elige al menos a una persona');
    await ensureNotBlocked(c, userId, others);
    const { outsiders, readsOrigin } = await sideAudience(c, userId, parentId, m.id, others);
    if (outsiders.length) throw sideOutsider(outsiders);

    const parent = (await c.query('SELECT name FROM conversations WHERE id = $1', [parentId])).rows[0];
    const excerpt = clip(String(issue ? issue.title : m.body).replace(/\s+/g, ' ').trim(), 80);
    const name = `Sidechat · ${clip(excerpt.replace(/…$/, ''), 40)}`;
    const { rows } = await c.query(
      `INSERT INTO conversations (kind, name, created_by, parent_conversation_id, parent_message_id, derive_kind, derived_by, side_issue_id)
       VALUES ('multi', $1, $2, $3, $4, 'side', $2, $5) RETURNING id`,
      [name, userId, parentId, m.id, issue?.id ?? null],
    );
    const id: string = rows[0].id;
    // Como en los chats grupales: todos pueden sumar a alguien más (con la misma regla de la lateral).
    await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$2)', [id, userId]);
    for (const uid of others) await c.query('INSERT INTO conversation_memberships (conversation_id, user_id, can_manage, added_by) VALUES ($1,$2,true,$3)', [id, uid, userId]);
    // El nombre del origen solo se muestra si todos los de la lateral pueden leerlo.
    const everyoneReads = others.every((u) => readsOrigin.has(u));
    await appendMessage(c, { conversationId: id, authorId: userId, kind: 'system', body: sys('side.started', {
      excerpt, authorName: m.author_name, parentName: everyoneReads ? parent?.name ?? null : null, messageId: m.id,
      ...(issue ? { issueId: issue.id } : {}),
    }) });
    if (input.question) await appendMessage(c, { conversationId: id, authorId: userId, body: input.question });
    await audit(c, userId, 'conversation.side_created', { type: 'conversation', id, workspaceId: a.workspaceId }, { parentId, members: others.length + 1 });
    await scopeChanged(c, [userId, ...others], 'side.created', { conversationId: id });
    return { id };
  };
  return existing ? run(existing) : tx(run);
}

/**
 * Resumen sugerido para «Llevar al hilo» un sidechat. Con DeepSeek: redactado con autor y contexto;
 * sin llave (o si falla): las últimas respuestas de los demás. No publica nada.
 */
export async function suggestSideReturn(userId: string, sideId: string, lang: 'es' | 'en', aiConsent = false) {
  const { historyFromSeq } = await conversationAccess(pool, userId, sideId, 'post');
  const { rows } = await pool.query(
    `SELECT c.parent_conversation_id, c.parent_message_id, c.derive_kind, p.name AS parent_name, am.seq AS anchor_seq, am.body AS anchor_body, am.deleted_at AS anchor_deleted, COALESCE(am.anon->>'name', au.name) AS anchor_author
       FROM conversations c LEFT JOIN conversations p ON p.id = c.parent_conversation_id
       LEFT JOIN messages am ON am.id = c.parent_message_id LEFT JOIN users au ON au.id = am.author_id WHERE c.id = $1`,
    [sideId],
  );
  const side = rows[0];
  if (!side?.parent_conversation_id) throw badRequest('Esta conversación no se derivó de otra');
  const me = (await pool.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0]?.name ?? '';
  // Al resumen va solo lo que quien lo pide puede leer: aquí, y en el chat de origen.
  const origin = await ifAllowed(conversationAccess(pool, userId, side.parent_conversation_id, 'read'));
  const anchor = origin && side.anchor_seq > origin.historyFromSeq && !side.anchor_deleted;
  const msgs = (await pool.query(
    `SELECT m.author_id, m.body, u.name FROM messages m JOIN users u ON u.id = m.author_id
      WHERE m.conversation_id = $1 AND m.seq > $2 AND m.kind = 'text' AND m.deleted_at IS NULL AND m.body <> '' ORDER BY m.seq DESC LIMIT 40`,
    [sideId, historyFromSeq],
  )).rows.reverse();
  const fallback = () => {
    const replies = msgs.filter((m) => m.author_id !== userId).slice(-3);
    const pick = replies.length ? replies : msgs.slice(-3);
    return pick.map((m) => (pick.every((x) => x.author_id === pick[0]!.author_id) ? m.body : `${m.name}: ${m.body}`)).join('\n').slice(0, 4000);
  };
  const ai = aiConsent ? getSummarizer() : null;
  if (ai?.suggestSideReturn && msgs.length) {
    try {
      const summary = await ai.suggestSideReturn({
        language: lang, publisherName: me, originName: origin ? side.parent_name ?? null : null,
        anchor: { authorName: anchor ? side.anchor_author ?? '' : '', text: anchor ? String(side.anchor_body ?? '') : '' },
        messages: msgs.map((m) => ({ authorName: m.name, text: m.body })),
      });
      if (summary) return { summary, source: 'ai' as const };
    } catch (e: any) { console.error('[side] resumen sugerido', e?.message); }
  }
  return { summary: fallback(), source: 'fallback' as const };
}
