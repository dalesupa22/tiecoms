/**
 * Comunidades (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md): un espacio con varios grupos. Todos entran al grupo de avisos,
 * donde solo escribe quien administra. A un grupo público entra quien quiera; a uno privado se pide entrar y lo decide
 * quien administra ESE grupo, aunque quien pida administre la comunidad: lo privado es de quienes están adentro.
 *
 * Por debajo es un espacio normal (workspaces), así que mensajes, avisos, llamadas y tareas funcionan igual, y las apps
 * anteriores ven sus grupos como cualquier otro. Las empresas de quienes entran NO se suman al espacio: si se sumaran,
 * cada persona que llega haría aparecer una relación falsa con su empresa.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  ANON_ROOMS_MAX, openAccess, type AnonRoomInput, type CommunityAccess, type CommunityCardDTO, type CommunityDTO, type CommunityGroupInput, type CommunityInfoDTO, type CreateCommunityInput,
  type SellerDTO, type SocialAccountEvent, type UpdateAnonRoomInput, type UpdateCommunityGroupInput, type UpdateCommunityInput,
} from '@tiecoms/contracts';
import { closedBot, workspaceAccess } from '../access.ts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFoundBecause, notFound } from '../errors.ts';
import { deleteObject, objectKey, putObject } from '../storage.ts';
import { anonGroups, LETS_ANON, letAnon } from './anon-rooms.ts';
import { forgetSeen, seenOnEntry } from './anon-seen.ts';
import { communityExtras, purchasesAt } from './community-extras.ts';
import { appendMessage } from './messages.ts';
import { checkImage } from './profile.ts';
import { addPhoto, communityShow, dropUnused, nextShow, type StoredShow } from './showcase.ts';
import { closeDoors } from './leaving.ts';
import { hangUp } from './calls.ts';
import { addConversationMembers, createInvitation, ensureAdmin, membersChanged, primaryOrg, scopeChanged } from './workspaces.ts';

const sys = (k: string, p: Record<string, unknown> = {}) => JSON.stringify({ k, ...p });
const ACTIVE_WM = 'wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())';
/** Alguien la sacó (no salió por su cuenta): no vuelve sola, la tienen que sumar o darle un enlace nuevo. */
const EXPELLED = '(wm.revoked_at IS NOT NULL AND wm.revoked_by <> wm.user_id)';
/** De este grupo la sacó otra persona (no salió sola ni con toda la comunidad): aunque sea público o de todos, vuelve pidiéndolo. */
const KICKED = (m: string) => `COALESCE(${m}.removed_at IS NOT NULL AND ${m}.removed_by <> ${m}.user_id AND NOT ${m}.removed_with_space, false)`;
const GROUPS_MAX = 100;
const photoUrl = (fileId: string | null) => (fileId ? `/api/v1/avatars/${fileId}` : null);

interface Row {
  workspace_id: string; name: string; owning_org_id: string; description: string; icon: string | null; color: string | null; avatar_file_id: string | null;
  announcements_id: string; join_policy: 'invite' | 'org'; members_create: boolean; anon_words: string[]; pay_note: string; seller: SellerDTO | null; showcase: StoredShow;
}
export interface CommunityAccessInfo { row: Row; role: string; canManage: boolean }

/** Único punto de autorización de una comunidad: estar activo en ella (y administrarla, si se pide). */
export async function communityAccess(db: Db, userId: string, id: string, need: 'member' | 'admin' = 'member', lock = false): Promise<CommunityAccessInfo> {
  const wa = await workspaceAccess(db, userId, id, 'member');
  const { rows } = await db.query(`SELECT c.*, w.name, w.owning_org_id FROM communities c JOIN workspaces w ON w.id = c.workspace_id WHERE c.workspace_id = $1 ${lock ? 'FOR UPDATE OF c' : ''}`, [id]);
  if (!rows[0]) throw notFound('Comunidad');
  const canManage = ['lead', 'admin'].includes(wa.role);
  if (need === 'admin' && !canManage) throw forbidden('Solo quien administra la comunidad puede hacer esto');
  return { row: rows[0] as Row, role: wa.role, canManage };
}

/** ¿El espacio es una comunidad? null si es uno normal. */
export async function communityOf(db: Db, workspaceId: string | null): Promise<{ announcementsId: string; membersCreate: boolean } | null> {
  if (!workspaceId) return null;
  const { rows } = await db.query('SELECT announcements_id, members_create FROM communities WHERE workspace_id = $1', [workspaceId]);
  return rows[0] ? { announcementsId: rows[0].announcements_id, membersCreate: rows[0].members_create } : null;
}
export async function isAnnouncements(db: Db, conversationId: string): Promise<boolean> {
  return !!(await db.query("SELECT 1 FROM community_groups WHERE conversation_id = $1 AND access = 'announcements'", [conversationId])).rowCount;
}

/** Aviso a todos los que están en la comunidad, por la sala de su grupo de avisos (así no se nombra a nadie). */
export const tellCommunity = (c: Tx, announcementsId: string, event: SocialAccountEvent) => enqueueOutbox(c, 'room.account', { conversationId: announcementsId, event });
const updated = (c: Tx, row: Pick<Row, 'workspace_id' | 'announcements_id'>) => tellCommunity(c, row.announcements_id, { type: 'community.updated', communityId: row.workspace_id });

/** Lo que viaja con el espacio en el arranque de la cuenta. */
const communityInfo = (r: any, extras: Pick<CommunityInfoDTO, 'anon'> & Partial<CommunityInfoDTO>): CommunityInfoDTO => ({
  description: r.description, icon: r.icon, color: r.color, photoUrl: photoUrl(r.avatar_file_id), coverUrl: photoUrl(r.showcase?.cover ?? null), announcementsId: r.announcements_id, joinPolicy: r.join_policy, membersCreate: r.members_create, ...extras,
});
/** Comunidades de la persona, para el arranque: espacio → datos, grupo → cómo se entra, y en qué grupos se puede escribir en anónimo (de comunidad o no). */
export async function communitiesFor(userId: string): Promise<{ info: Map<string, CommunityInfoDTO>; access: Map<string, CommunityAccess>; anon: Set<string> }> {
  const [{ rows }, extras, anon] = await Promise.all([
    pool.query(
      `SELECT c.*, (SELECT jsonb_object_agg(g.conversation_id, g.access) FROM community_groups g WHERE g.workspace_id = c.workspace_id) AS groups
         FROM communities c JOIN workspace_memberships wm ON wm.workspace_id = c.workspace_id AND wm.user_id = $1 AND ${ACTIVE_WM}`, [userId]),
    communityExtras(pool, userId), anonGroups(userId),
  ]);
  const access = new Map<string, CommunityAccess>();
  for (const r of rows) for (const [id, how] of Object.entries(r.groups ?? {}) as [string, CommunityAccess][]) access.set(id, how);
  return { info: new Map(rows.map((r) => [r.workspace_id as string, communityInfo(r, extras(r.workspace_id))])), access, anon };
}

// ---------- Personas ----------
/** En los avisos escribe quien administra la comunidad; el resto lee, reacciona, vota y confirma. */
async function syncAnnouncements(c: Tx, workspaceId: string, announcementsId: string) {
  const { rowCount } = await c.query(
    `UPDATE conversation_memberships cm SET can_post = (wm.role IN ('lead','admin')), can_manage = (wm.role IN ('lead','admin'))
       FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND wm.user_id = cm.user_id AND cm.conversation_id = $2 AND cm.removed_at IS NULL
        AND (cm.can_post, cm.can_manage) IS DISTINCT FROM (wm.role IN ('lead','admin'), wm.role IN ('lead','admin'))`, [workspaceId, announcementsId]);
  if (rowCount) await membersChanged(c, announcementsId);
}

/**
 * Quien llega puede leer lo anterior (si la dejó entrar quien dirige el grupo, lo que ve esa persona), pero nada le aparece como
 * «sin leer»: esos mensajes no eran para él.
 */
async function enterGroup(c: Tx, conversationId: string, userIds: string[], addedBy: string, history: 'open' | 'all' = 'open') {
  const added = await addConversationMembers(c, conversationId, userIds, addedBy, history, false, true);
  if (added.length) await c.query(
    `INSERT INTO read_cursors (conversation_id, user_id, last_read_seq, revision) SELECT cv.id, u, cv.last_message_seq, 1 FROM conversations cv, unnest($2::uuid[]) AS u WHERE cv.id = $1
     ON CONFLICT (conversation_id, user_id) DO UPDATE SET last_read_seq = GREATEST(read_cursors.last_read_seq, EXCLUDED.last_read_seq), revision = read_cursors.revision + 1, updated_at = now()`, [conversationId, added]);
  return added;
}

/** A un grupo de todos se entra solo, menos a quien habían sacado de él: espera a que alguien que lo dirige le diga que sí. */
async function enterShared(c: Tx, conversationId: string, userIds: string[], addedBy: string) {
  const { rows } = await c.query(`SELECT x.user_id FROM conversation_memberships x WHERE x.conversation_id = $1 AND x.user_id = ANY($2) AND ${KICKED('x')}`, [conversationId, userIds]);
  const kicked = new Set(rows.map((r) => r.user_id));
  await enterGroup(c, conversationId, userIds.filter((u) => !kicked.has(u)), addedBy);
}

/**
 * Alguien ya activo en el espacio queda en lo que es de todos: avisos y grupos generales. Si el espacio no es una
 * comunidad no hace nada, así se puede llamar desde cualquier alta de personas.
 */
export async function joinedCommunity(c: Tx, workspaceId: string, userIds: string[], addedBy: string) {
  if (!userIds.length) return;
  const row = (await c.query('SELECT workspace_id, announcements_id FROM communities WHERE workspace_id = $1', [workspaceId])).rows[0];
  if (!row) return;
  const { rows } = await c.query(
    `SELECT g.conversation_id FROM community_groups g JOIN conversations c ON c.id = g.conversation_id AND c.archived_at IS NULL
      WHERE g.workspace_id = $1 AND g.access IN ('announcements','everyone') ORDER BY g.position, g.conversation_id`, [workspaceId]);
  for (const g of rows) await enterShared(c, g.conversation_id, userIds, addedBy);
  await syncAnnouncements(c, workspaceId, row.announcements_id);
  // Lo que ya estaba publicado en los grupos anónimos no aparece como nuevo.
  await seenOnEntry(c, workspaceId, userIds);
  await updated(c, row);
}

/** Entra directo la gente de mi empresa; a los demás se les manda el enlace. */
async function addColleagues(c: Tx, workspaceId: string, orgId: string, userIds: string[], addedBy: string) {
  const ids = [...new Set(userIds)];
  if (!ids.length) return [];
  const { rows } = await c.query("SELECT om.user_id FROM organization_memberships om JOIN users u ON u.id = om.user_id AND u.kind = 'human' AND u.disabled_at IS NULL WHERE om.org_id = $1 AND om.user_id = ANY($2)", [orgId, ids]);
  if (rows.length !== ids.length) throw badRequest('Solo puedes sumar directamente a personas de tu empresa; a las demás mándales el enlace');
  const added = await c.query(
    `INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role, sponsor_id) SELECT $1, u, $2, 'member', $4 FROM unnest($3::uuid[]) AS u
     ON CONFLICT (workspace_id, user_id) DO UPDATE SET revoked_at = NULL, revoked_by = NULL, expires_at = NULL, org_id = EXCLUDED.org_id, role = 'member', joined_at = now()
       WHERE workspace_memberships.revoked_at IS NOT NULL OR workspace_memberships.role = 'guest' RETURNING user_id`, [workspaceId, orgId, ids, addedBy]);
  const fresh = added.rows.map((r) => r.user_id as string);
  await joinedCommunity(c, workspaceId, fresh, addedBy);
  return fresh;
}

export async function addMembers(userId: string, id: string, userIds: string[]) {
  return tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, 'admin', true);
    const { orgId } = await primaryOrg(c, userId);
    const added = await addColleagues(c, id, orgId, userIds.filter((u) => u !== userId), userId);
    if (added.length) await audit(c, userId, 'community.members_added', { type: 'community', id, workspaceId: id }, { added });
    return { added, communityId: row.workspace_id };
  });
}

/** Comunidades de mi empresa a las que puedo entrar sin invitación. */
export async function discover(userId: string): Promise<CommunityCardDTO[]> {
  const { rows } = await pool.query(
    `SELECT c.workspace_id AS id, w.name, c.description, c.icon, c.color, c.avatar_file_id,
            (SELECT count(*)::int FROM workspace_memberships wm WHERE wm.workspace_id = w.id AND ${ACTIVE_WM}) AS members,
            (SELECT count(*)::int FROM community_groups g JOIN conversations cv ON cv.id = g.conversation_id AND cv.archived_at IS NULL WHERE g.workspace_id = w.id AND g.access <> 'hidden') AS groups
       FROM communities c JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
       JOIN organization_memberships om ON om.org_id = w.owning_org_id AND om.user_id = $1
      WHERE c.join_policy = 'org' AND NOT EXISTS (SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = w.id AND wm.user_id = $1 AND (${ACTIVE_WM} OR ${EXPELLED}))
      ORDER BY w.name LIMIT 50`, [userId]);
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, icon: r.icon, color: r.color, photoUrl: photoUrl(r.avatar_file_id), memberCount: r.members, groupCount: r.groups }));
}

export async function join(userId: string, id: string) {
  return tx(async (c) => {
    const { rows } = await c.query(
      `SELECT w.owning_org_id FROM communities c JOIN workspaces w ON w.id = c.workspace_id AND w.archived_at IS NULL
         JOIN organization_memberships om ON om.org_id = w.owning_org_id AND om.user_id = $2 WHERE c.workspace_id = $1 AND c.join_policy = 'org'`, [id, userId]);
    if (!rows[0]) throw notFound('Comunidad');
    if ((await c.query(`SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND ${EXPELLED}`, [id, userId])).rowCount) {
      throw forbidden('Te sacaron de esta comunidad. Para volver, pídele a quien la administra que te agregue', { reason: 'expelled' });
    }
    await addColleagues(c, id, rows[0].owning_org_id, [userId], userId);
    return { id };
  });
}

/**
 * Alguien lidera siempre: si no queda nadie, hereda alguien de la empresa que organiza (primero quien ya administra) y, si no hay,
 * quien lleva más tiempo. Queda en la auditoría por qué cambió de manos.
 */
async function ensureCommunityAdmin(c: Tx, row: Pick<Row, 'workspace_id' | 'announcements_id'>, actorId: string | null, reason: 'left' | 'account_deleted' | 'suspended') {
  const id = row.workspace_id;
  const { rows } = await c.query(
    `UPDATE workspace_memberships SET role = 'lead' WHERE workspace_id = $1 AND user_id = (
        SELECT wm.user_id FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.disabled_at IS NULL AND u.kind = 'human' JOIN workspaces w ON w.id = wm.workspace_id
         WHERE wm.workspace_id = $1 AND ${ACTIVE_WM} AND wm.role <> 'guest' ORDER BY (wm.org_id = w.owning_org_id) DESC NULLS LAST, (wm.role = 'admin') DESC, wm.joined_at LIMIT 1)
        AND NOT EXISTS (SELECT 1 FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.disabled_at IS NULL WHERE wm.workspace_id = $1 AND ${ACTIVE_WM} AND wm.role = 'lead')
     RETURNING user_id`, [id]);
  if (!rows[0]) return;
  await syncAnnouncements(c, id, row.announcements_id);
  await scopeChanged(c, [rows[0].user_id], 'community.role');
  // Nadie le preguntó: que se entere de que ahora está a cargo.
  await pushJoin(c, { what: 'lead', conversationId: row.announcements_id, userId: rows[0].user_id });
  await audit(c, actorId, 'community.lead_transferred', { type: 'community', id, workspaceId: id }, { to: rows[0].user_id, reason });
}
/** Borraron o suspendieron la cuenta de alguien: las comunidades que lideraba no se quedan sin nadie a cargo. */
export async function leadGone(c: Tx, leadId: string, actorId: string | null, reason: 'account_deleted' | 'suspended') {
  const { rows } = await c.query(
    `SELECT k.workspace_id, k.announcements_id FROM communities k JOIN workspaces w ON w.id = k.workspace_id AND w.archived_at IS NULL
       JOIN workspace_memberships wm ON wm.workspace_id = k.workspace_id AND wm.user_id = $1 AND wm.role = 'lead' ORDER BY k.workspace_id FOR UPDATE OF k`, [leadId]);
  for (const row of rows) { await ensureCommunityAdmin(c, row, actorId, reason); await updated(c, row); }
}

export async function setAdmin(userId: string, id: string, targetId: string, admin: boolean) {
  return tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, 'admin', true);
    const t = (await c.query(`SELECT wm.role, u.kind FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND ${ACTIVE_WM}`, [id, targetId])).rows[0];
    if (!t) throw notFound('Esa persona');
    if (t.role === 'lead') throw forbidden('A quien creó la comunidad no se le quita la administración');
    if (admin && t.kind !== 'human') throw badRequest('Un bot no puede administrar la comunidad');
    await c.query('UPDATE workspace_memberships SET role = $3 WHERE workspace_id = $1 AND user_id = $2', [id, targetId, admin ? 'admin' : 'member']);
    await syncAnnouncements(c, id, row.announcements_id);
    await scopeChanged(c, [targetId], 'community.role');
    await updated(c, row);
    await audit(c, userId, admin ? 'community.admin_added' : 'community.admin_removed', { type: 'community', id, workspaceId: id }, { targetId });
    return { ok: true };
  });
}

/**
 * Salir, o sacar a alguien: deja todos los grupos de la comunidad. Lo que publicó en anónimo se queda (nadie sabe que es suyo).
 * Si tiene una entrada pagada o un pago por confirmar se pregunta antes (`force`): deja de ver su código y su comprobante.
 */
export async function removeMember(userId: string, id: string, targetId: string, force = false) {
  const exits = await tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, targetId === userId ? 'member' : 'admin', true);
    const t = (await c.query(`SELECT wm.role FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND ${ACTIVE_WM}`, [id, targetId])).rows[0];
    if (!t) throw notFound('Esa persona');
    if (targetId !== userId && t.role === 'lead') throw forbidden('A quien creó la comunidad no se le puede sacar');
    const others = await c.query(`SELECT bool_or(wm.role IN ('lead','admin') AND u.disabled_at IS NULL) AS admins FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id WHERE wm.workspace_id = $1 AND wm.user_id <> $2 AND ${ACTIVE_WM} HAVING count(*) > 0`, [id, targetId]);
    // Con la tienda se hereda la plata y los datos de quienes compraron: eso lo decide quien se va, no el orden de llegada.
    if (others.rowCount && !others.rows[0].admins && (await c.query('SELECT 1 FROM store_items WHERE community_id = $1 AND archived_at IS NULL LIMIT 1', [id])).rowCount) throw conflict('Nadie más administra, y aquí hay una tienda. Antes de salir, nombra en «Personas» a quien la va a llevar', { reason: 'last_admin' });
    const bought = await purchasesAt(c, id, targetId);
    if (!force && others.rowCount && (bought.tickets || bought.waiting)) throw conflict('Tiene compras vigentes aquí', { reason: 'has_purchases', canForce: true, tickets: bought.tickets, waiting: bought.waiting });
    const left = await c.query(
      `UPDATE conversation_memberships cm SET removed_at = now(), removed_by = $3, removed_with_space = true, can_manage = false, tag = NULL FROM conversations cv
        WHERE cv.id = cm.conversation_id AND cv.workspace_id = $1 AND cm.user_id = $2 AND cm.removed_at IS NULL RETURNING cm.conversation_id`, [id, targetId, userId]);
    await c.query("UPDATE workspace_memberships SET revoked_at = now(), revoked_by = $3, role = 'member' WHERE workspace_id = $1 AND user_id = $2", [id, targetId, userId]);
    await forgetSeen(c, id, targetId);
    await c.query('DELETE FROM community_join_requests WHERE user_id = $2 AND conversation_id IN (SELECT g.conversation_id FROM community_groups g WHERE g.workspace_id = $1)', [id, targetId]);
    for (const r of left.rows) {
      await enqueueOutbox(c, 'rooms.leave', { conversationId: r.conversation_id, userIds: [targetId] });
      if (r.conversation_id !== row.announcements_id) await ensureAdmin(c, r.conversation_id);
      await membersChanged(c, r.conversation_id);
    }
    const all = await c.query('SELECT id FROM conversations WHERE workspace_id = $1', [id]);
    const calls = await closeDoors(c, targetId, userId, all.rows.map((r) => r.id), true);
    if (!others.rowCount) await archiveAll(c, row);
    else await ensureCommunityAdmin(c, row, userId, 'left');
    await enqueueOutbox(c, 'account.event', { userIds: [targetId], event: { type: 'scope.changed', reason: 'community.left' } });
    await updated(c, row);
    await audit(c, userId, targetId === userId ? 'community.left' : 'community.member_removed', { type: 'community', id, workspaceId: id }, { targetId });
    return calls;
  });
  await hangUp(exits);
  return { ok: true };
}

// ---------- Grupos ----------
async function newGroup(c: Tx, row: Pick<Row, 'workspace_id' | 'announcements_id'>, userId: string, input: z.output<typeof CommunityGroupInput>, position: number) {
  const { rows } = await c.query("INSERT INTO conversations (workspace_id, kind, name, created_by) VALUES ($1,'group',$2,$3) RETURNING id", [row.workspace_id, input.name, userId]);
  const id: string = rows[0].id;
  await c.query('INSERT INTO community_groups (conversation_id, workspace_id, access, description, position) VALUES ($1,$2,$3,$4,$5)', [id, row.workspace_id, input.access, input.description, position]);
  if (input.anon) await letAnon(c, id, true, row.workspace_id);
  await addConversationMembers(c, id, [userId], userId, 'all', true);
  const here = await c.query(`SELECT wm.user_id FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND wm.user_id <> $2 AND ${ACTIVE_WM} AND ($3 OR wm.user_id = ANY($4))`,
    [row.workspace_id, userId, input.access === 'everyone', input.memberIds]);
  if (input.access !== 'everyone' && here.rowCount !== new Set(input.memberIds.filter((u) => u !== userId)).size) throw badRequest('Todas las personas deben estar en la comunidad');
  if (here.rowCount) await addConversationMembers(c, id, here.rows.map((r) => r.user_id), userId, 'all');
  await appendMessage(c, { conversationId: id, authorId: userId, kind: 'system', body: sys('group.created', { name: input.name }) });
  return id;
}

export async function createGroup(userId: string, id: string, input: z.output<typeof CommunityGroupInput>) {
  return tx(async (c) => {
    const { row, canManage } = await communityAccess(c, userId, id, 'member', true);
    if (!canManage && !row.members_create) throw forbidden('En esta comunidad los grupos los crea quien la administra');
    if (!canManage && input.access === 'everyone') throw forbidden('Un grupo con todas las personas lo crea quien administra la comunidad');
    const n = (await c.query('SELECT count(*)::int AS n, COALESCE(max(position), 0)::int AS last FROM community_groups WHERE workspace_id = $1', [id])).rows[0];
    if (n.n >= GROUPS_MAX) throw conflict(`Una comunidad puede tener hasta ${GROUPS_MAX} grupos`);
    const conversationId = await newGroup(c, row, userId, input, n.last + 1);
    // De uno que no aparece solo se enteran quienes quedan adentro.
    if (input.access !== 'hidden') await updated(c, row);
    await audit(c, userId, 'conversation.created', { type: 'conversation', id: conversationId, workspaceId: id }, { target: 'community' });
    return { conversationId };
  });
}

/** Un grupo de la comunidad que se crea por el camino de siempre no aparece: solo lo ven quienes lo arman. Devuelve si aplica. */
export async function adoptGroup(c: Tx, userId: string, workspaceId: string, conversationId: string, internal: boolean) {
  const com = await communityOf(c, workspaceId);
  if (!com) return false;
  if (internal) throw badRequest('En una comunidad los grupos son compartidos: haz el grupo interno en tu organización');
  const { canManage } = await communityAccess(c, userId, workspaceId);
  if (!canManage && !com.membersCreate) throw forbidden('En esta comunidad los grupos los crea quien la administra');
  await c.query("INSERT INTO community_groups (conversation_id, workspace_id, access, position) VALUES ($1,$2,'hidden', (SELECT COALESCE(max(position), 0) + 1 FROM community_groups WHERE workspace_id = $2))", [conversationId, workspaceId]);
  return true;
}

interface GroupRow { access: CommunityAccess; anon: boolean; name: string; joined: boolean; mine: boolean; kicked: boolean }
/**
 * Un grupo de la comunidad visto por la persona. El que no aparece (hidden) no existe para quien no está, salvo para quien
 * administra la comunidad: sabe que existe, pero no lo lee sin que la dejen entrar.
 */
async function groupRow(c: Tx, id: string, conversationId: string, userId: string, canManage: boolean): Promise<GroupRow> {
  const g = (await c.query(
    `SELECT g.access, ${LETS_ANON('g.conversation_id')} AS anon, cv.name, COALESCE(cm.removed_at IS NULL AND cm.user_id IS NOT NULL, false) AS joined, COALESCE(cm.removed_at IS NULL AND cm.can_manage, false) AS mine, ${KICKED('cm')} AS kicked
       FROM community_groups g JOIN conversations cv ON cv.id = g.conversation_id AND cv.archived_at IS NULL
       LEFT JOIN conversation_memberships cm ON cm.conversation_id = g.conversation_id AND cm.user_id = $3 WHERE g.workspace_id = $1 AND g.conversation_id = $2`, [id, conversationId, userId])).rows[0];
  if (!g || (g.access === 'hidden' && !g.joined && !canManage)) throw notFound('Grupo');
  return g;
}

/** Quien entra por su cuenta (o porque le dijeron que sí: `history` 'all') queda anunciado en el grupo. */
async function letIn(c: Tx, conversationId: string, userIds: string[], by: string, history: 'open' | 'all' = 'open') {
  if (!userIds.length) return;
  await c.query('DELETE FROM community_join_requests WHERE conversation_id = $1 AND user_id = ANY($2)', [conversationId, userIds]);
  const added = await enterGroup(c, conversationId, userIds, by, history);
  if (!added.length) return;
  const names = new Map((await c.query('SELECT id, name FROM users WHERE id = ANY($1)', [added])).rows.map((r) => [r.id as string, r.name as string]));
  for (const u of added) await appendMessage(c, { conversationId, authorId: u, kind: 'system', body: sys('member.joined', { name: names.get(u) ?? '', own: true }) });
}

export async function updateGroup(userId: string, id: string, conversationId: string, patch: z.infer<typeof UpdateCommunityGroupInput>) {
  return tx(async (c) => {
    const { row, canManage } = await communityAccess(c, userId, id, 'member', true);
    const g = await groupRow(c, id, conversationId, userId, canManage);
    // Quien administra la comunidad ordena lo que está a la vista; un grupo privado solo lo cambia quien lo administra por dentro.
    if (!g.mine && !(canManage && openAccess(g.access))) throw forbidden(canManage ? 'Es un grupo privado: lo cambia quien lo administra' : 'Solo quien administra el grupo puede cambiarlo');
    if (patch.access && g.access === 'announcements') throw badRequest('El grupo de avisos siempre es para todas las personas');
    if (patch.anon && g.access === 'announcements') throw badRequest('En los avisos se escribe siempre con el nombre');
    if (patch.access === 'everyone' && !canManage) throw forbidden('Lo decide quien administra la comunidad');
    // Al abrir uno privado, lo escrito hasta ahora lo siguen viendo solo quienes ya estaban: lo dijeron en privado.
    const opened = !!patch.access && openAccess(patch.access) && !openAccess(g.access);
    const seq = opened ? (await c.query('SELECT last_message_seq FROM conversations WHERE id = $1 FOR UPDATE', [conversationId])).rows[0].last_message_seq : null;
    await c.query('UPDATE community_groups SET description = COALESCE($2, description), access = COALESCE($3, access), open_from_seq = COALESCE($4, open_from_seq) WHERE conversation_id = $1',
      [conversationId, patch.description ?? null, patch.access ?? null, seq]);
    if (patch.anon !== undefined && patch.anon !== g.anon) await letAnon(c, conversationId, patch.anon, id, userId);
    if (patch.access && patch.access !== g.access && openAccess(patch.access)) {
      // Ya no hay que pedir: entran quienes estaban esperando, o todas las personas si ahora es de todas.
      const { rows } = patch.access === 'everyone'
        ? await c.query(`SELECT wm.user_id FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND ${ACTIVE_WM}`, [id])
        : await c.query(
          `SELECT q.user_id FROM community_join_requests q JOIN workspace_memberships wm ON wm.workspace_id = $2 AND wm.user_id = q.user_id AND ${ACTIVE_WM}
             LEFT JOIN conversation_memberships x ON x.conversation_id = q.conversation_id AND x.user_id = q.user_id
            WHERE q.conversation_id = $1 AND q.declined_at IS NULL AND NOT ${KICKED('x')} ORDER BY q.created_at`, [conversationId, id]);
      if (patch.access === 'everyone') await enterGroup(c, conversationId, rows.map((r) => r.user_id), userId);
      else await letIn(c, conversationId, rows.map((r) => r.user_id), userId);
      // A quien habían sacado de este grupo no lo entra que se abra: su solicitud sigue esperando que alguien diga que sí.
      await c.query('DELETE FROM community_join_requests WHERE conversation_id = $1 AND ($2 OR declined_at IS NOT NULL)', [conversationId, patch.access === 'everyone']);
    }
    if ((patch.access && patch.access !== g.access) || (patch.anon !== undefined && patch.anon !== g.anon)) {
      await audit(c, userId, 'community.group_updated', { type: 'conversation', id: conversationId, workspaceId: id }, { ...(patch.access ? { access: patch.access } : {}), ...(patch.anon === undefined ? {} : { anon: patch.anon }) });
      // En la lista de chats de cada quien van el candado y si se puede participar en anónimo.
      const people = await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL', [conversationId]);
      await scopeChanged(c, people.rows.map((r) => r.user_id), 'community.group_updated');
    }
    await updated(c, row);
    return { ok: true };
  });
}

/** Entrar a un grupo público, con lo escrito desde que lo es. Repetirlo no falla. */
export async function joinGroup(userId: string, id: string, conversationId: string) {
  return tx(async (c) => {
    const { canManage } = await communityAccess(c, userId, id);
    const g = await groupRow(c, id, conversationId, userId, canManage);
    if (g.joined) return { conversationId, joined: false };
    if (!openAccess(g.access)) throw forbidden('Es un grupo privado: pide entrar y te avisamos cuando te acepten');
    if (g.kicked) throw forbidden('Te sacaron de este grupo: pide entrar y te avisamos cuando te acepten', { reason: 'kicked' });
    if (g.access === 'announcements') { await enterGroup(c, conversationId, [userId], userId); await syncAnnouncements(c, id, conversationId); }
    else await letIn(c, conversationId, [userId], userId);
    return { conversationId, joined: true };
  });
}

// ---------- Pedir entrar a un grupo privado ----------
/** Solo se enteran quienes administran el grupo y quien pidió: que alguien quiera entrar no es asunto de los demás. */
async function tellRequest(c: Tx, id: string, conversationId: string, userId: string) {
  const { rows } = await c.query('SELECT user_id FROM conversation_memberships WHERE conversation_id = $1 AND removed_at IS NULL AND can_manage', [conversationId]);
  const managers = rows.map((r) => r.user_id as string);
  await enqueueOutbox(c, 'account.event', { userIds: [...new Set([...managers, userId])], event: { type: 'community.updated', communityId: id } });
  return managers;
}
const pushJoin = (c: Tx, p: { what: 'request' | 'accepted' | 'lead'; conversationId: string; userId: string }) => c.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('push.group_join', $1, 2)", [JSON.stringify(p)]);

export async function requestGroup(userId: string, id: string, conversationId: string): Promise<{ conversationId: string; joined: boolean; requested: boolean }> {
  return tx(async (c) => {
    const { canManage } = await communityAccess(c, userId, id);
    const g = await groupRow(c, id, conversationId, userId, canManage);
    if (g.joined) return { conversationId, joined: true, requested: false };
    // Mientras miraba la lista lo volvieron público.
    if (openAccess(g.access) && !g.kicked) { await letIn(c, conversationId, [userId], userId); return { conversationId, joined: true, requested: false }; }
    const asked = await c.query(
      `INSERT INTO community_join_requests (conversation_id, user_id) VALUES ($1,$2)
       ON CONFLICT (conversation_id, user_id) DO UPDATE SET created_at = now(), declined_at = NULL WHERE community_join_requests.declined_at < now() - interval '24 hours'`, [conversationId, userId]);
    if (asked.rowCount) { await tellRequest(c, id, conversationId, userId); await pushJoin(c, { what: 'request', conversationId, userId }); }
    return { conversationId, joined: false, requested: true };
  });
}

export async function cancelRequest(userId: string, id: string, conversationId: string) {
  return tx(async (c) => {
    await communityAccess(c, userId, id);
    const { rowCount } = await c.query('DELETE FROM community_join_requests q USING community_groups g WHERE g.conversation_id = q.conversation_id AND g.workspace_id = $1 AND q.conversation_id = $2 AND q.user_id = $3', [id, conversationId, userId]);
    if (rowCount) await tellRequest(c, id, conversationId, userId);
    return { ok: true };
  });
}

/** Aceptar deja a la persona adentro. Con un «ahora no» no se le avisa: puede volver a pedir al otro día. `null` deshace ese «ahora no». */
export async function answerRequest(userId: string, id: string, conversationId: string, targetId: string, accept: boolean | null) {
  return tx(async (c) => {
    const { canManage } = await communityAccess(c, userId, id);
    const g = await groupRow(c, id, conversationId, userId, canManage);
    if (!g.mine) throw forbidden('Lo decide quien administra el grupo');
    const asked = (await c.query('SELECT declined_at FROM community_join_requests WHERE conversation_id = $1 AND user_id = $2 FOR UPDATE', [conversationId, targetId])).rows[0];
    const inside = (await c.query('SELECT 1 FROM conversation_memberships WHERE conversation_id = $1 AND user_id = $2 AND removed_at IS NULL', [conversationId, targetId])).rowCount;
    // Alguien más del grupo ya la aceptó.
    if (accept !== false && inside) return { ok: true };
    if (!asked) throw notFound('Esa solicitud');
    if (accept) {
      const here = await c.query(`SELECT 1 FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.disabled_at IS NULL WHERE wm.workspace_id = $1 AND wm.user_id = $2 AND ${ACTIVE_WM}`, [id, targetId]);
      if (!here.rowCount) throw notFoundBecause('Esa persona ya no está en la comunidad');
      await letIn(c, conversationId, [targetId], userId, 'all');
      await pushJoin(c, { what: 'accepted', conversationId, userId: targetId });
    } else await c.query('UPDATE community_join_requests SET declined_at = CASE WHEN $3 THEN COALESCE(declined_at, now()) END WHERE conversation_id = $1 AND user_id = $2', [conversationId, targetId, accept === false]);
    await tellRequest(c, id, conversationId, targetId);
    await audit(c, userId, accept ? 'community.request_accepted' : accept === null ? 'community.request_reopened' : 'community.request_declined', { type: 'conversation', id: conversationId, workspaceId: id }, { targetId });
    return { ok: true };
  });
}

// ---------- Grupos anónimos (lo que se publica en ellos está en anon.ts) ----------
export async function createRoom(userId: string, id: string, input: z.output<typeof AnonRoomInput>) {
  return tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, 'admin', true);
    const n = (await c.query('SELECT count(*) FILTER (WHERE archived_at IS NULL)::int AS n, COALESCE(max(position), 0)::int AS last FROM anon_rooms WHERE community_id = $1 AND conversation_id IS NULL', [id])).rows[0];
    if (n.n >= ANON_ROOMS_MAX) throw conflict(`Una comunidad puede tener hasta ${ANON_ROOMS_MAX} grupos anónimos`);
    const roomId = await newRoom(c, id, input, n.last + 1);
    await refreshAll(c, id);
    await updated(c, row);
    await audit(c, userId, 'anon.room_created', { type: 'anon_room', id: roomId, workspaceId: id });
    return { roomId };
  });
}
async function newRoom(c: Tx, id: string, input: z.output<typeof AnonRoomInput>, position: number): Promise<string> {
  const { rows } = await c.query('INSERT INTO anon_rooms (community_id, name, icon, description, salt, position) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [id, input.name, input.icon ?? null, input.description, randomBytes(32), position]);
  return rows[0].id;
}
export async function updateRoom(userId: string, id: string, roomId: string, patch: z.infer<typeof UpdateAnonRoomInput>) {
  return tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, 'admin', true);
    const { rowCount } = await c.query(
      `UPDATE anon_rooms SET name = COALESCE($3, name), icon = CASE WHEN $4 THEN $5 ELSE icon END, description = COALESCE($6, description),
              archived_at = CASE WHEN $7::boolean IS NULL THEN archived_at WHEN $7 THEN COALESCE(archived_at, now()) END
        WHERE id = $2 AND community_id = $1 AND conversation_id IS NULL`, [id, roomId, patch.name ?? null, patch.icon !== undefined, patch.icon ?? null, patch.description ?? null, patch.archived ?? null]);
    if (!rowCount) throw notFound('Grupo anónimo');
    await refreshAll(c, id);
    await updated(c, row);
    await audit(c, userId, patch.archived ? 'anon.room_archived' : 'anon.room_updated', { type: 'anon_room', id: roomId, workspaceId: id });
    return { ok: true };
  });
}

// ---------- Crear, ver, cambiar ----------
export async function create(userId: string, input: z.output<typeof CreateCommunityInput>) {
  return tx(async (c) => {
    const { orgId } = await primaryOrg(c, userId);
    const w = await c.query('INSERT INTO workspaces (owning_org_id, name, created_by) VALUES ($1,$2,$3) RETURNING id', [orgId, input.name, userId]);
    const id: string = w.rows[0].id;
    await c.query('INSERT INTO workspace_organizations (workspace_id, org_id) VALUES ($1,$2)', [id, orgId]);
    await c.query("INSERT INTO workspace_memberships (workspace_id, user_id, org_id, role) VALUES ($1,$2,$3,'lead')", [id, userId, orgId]);
    const conv = await c.query("INSERT INTO conversations (workspace_id, kind, name, created_by) VALUES ($1,'group',$2,$3) RETURNING id", [id, input.lang === 'en' ? 'Announcements' : 'Avisos', userId]);
    const announcementsId: string = conv.rows[0].id;
    await c.query('INSERT INTO communities (workspace_id, description, icon, color, announcements_id, join_policy) VALUES ($1,$2,$3,$4,$5,$6)',
      [id, input.description, input.icon ?? null, input.color ?? null, announcementsId, input.joinPolicy]);
    await c.query("INSERT INTO community_groups (conversation_id, workspace_id, access) VALUES ($1,$2,'announcements')", [announcementsId, id]);
    await addConversationMembers(c, announcementsId, [userId], userId, 'all', true);
    await appendMessage(c, { conversationId: announcementsId, authorId: userId, kind: 'system', body: sys('group.created', { name: input.name, community: true }) });
    const row = { workspace_id: id, announcements_id: announcementsId };
    // Primero las personas: así los grupos generales ya nacen con todas.
    await addColleagues(c, id, orgId, input.memberIds.filter((u) => u !== userId), userId);
    const groups: string[] = [];
    for (const [i, g] of input.groups.entries()) groups.push(await newGroup(c, row, userId, g, i + 1));
    for (const [i, x] of input.anonRooms.entries()) await newRoom(c, id, x, i + 1);
    await scopeChanged(c, [userId], 'community.created');
    await audit(c, userId, 'community.created', { type: 'community', id, workspaceId: id }, { groups: groups.length });
    return { id, announcementsId, conversationIds: groups };
  });
}

export async function get(userId: string, id: string): Promise<CommunityDTO> {
  const { row, canManage } = await communityAccess(pool, userId, id);
  const [people, groups, extras] = await Promise.all([
    pool.query(`SELECT wm.user_id, wm.role FROM workspace_memberships wm JOIN users u ON u.id = wm.user_id AND u.disabled_at IS NULL WHERE wm.workspace_id = $1 AND ${ACTIVE_WM} AND NOT ${closedBot('u.id')} ORDER BY u.name`, [id]),
    pool.query(
      `SELECT g.conversation_id, g.access, ${LETS_ANON('g.conversation_id')} AS anon, g.description, cv.name, cv.avatar_file_id, cv.last_message_at,
              (SELECT count(*)::int FROM conversation_memberships x WHERE x.conversation_id = cv.id AND x.removed_at IS NULL) AS members, (cm.user_id IS NOT NULL) AS joined,
              EXISTS (SELECT 1 FROM conversation_memberships x WHERE x.conversation_id = cv.id AND x.user_id = $2 AND ${KICKED('x')}) AS kicked,
              EXISTS (SELECT 1 FROM community_join_requests q WHERE q.conversation_id = cv.id AND q.user_id = $2 AND (q.declined_at IS NULL OR q.declined_at > now() - interval '24 hours')) AS requested,
              CASE WHEN cm.can_manage THEN (SELECT jsonb_agg(jsonb_build_object('userId', q.user_id, 'at', q.created_at) ORDER BY q.created_at) FROM community_join_requests q
                 JOIN users u ON u.id = q.user_id AND u.disabled_at IS NULL WHERE q.conversation_id = cv.id AND q.declined_at IS NULL) END AS requests,
              CASE WHEN cm.user_id IS NULL AND g.access IN ('private','hidden') THEN ARRAY(SELECT x.user_id FROM conversation_memberships x WHERE x.conversation_id = cv.id AND x.removed_at IS NULL AND x.can_manage ORDER BY x.joined_at LIMIT 3) END AS hosts
         FROM community_groups g JOIN conversations cv ON cv.id = g.conversation_id AND cv.archived_at IS NULL
         LEFT JOIN conversation_memberships cm ON cm.conversation_id = g.conversation_id AND cm.user_id = $2 AND cm.removed_at IS NULL
        WHERE g.workspace_id = $1 AND (g.access <> 'hidden' OR cm.user_id IS NOT NULL OR $3) ORDER BY g.position, cv.created_at`, [id, userId, canManage]),
    communityExtras(pool, userId, id),
  ]);
  return {
    ...communityInfo(row, extras(id)), id, name: row.name, owningOrgId: row.owning_org_id, canManage,
    adminIds: people.rows.filter((p) => ['lead', 'admin'].includes(p.role)).map((p) => p.user_id), memberIds: people.rows.map((p) => p.user_id),
    groups: groups.rows.map((g) => ({
      conversationId: g.conversation_id, name: g.name ?? '', description: g.description, access: g.access, memberCount: g.members, joined: g.joined,
      lastMessageAt: g.last_message_at && (g.joined || openAccess(g.access)) ? new Date(g.last_message_at).toISOString() : null, avatarUrl: photoUrl(g.avatar_file_id),
      ...(g.anon ? { anon: true } : {}), ...(!g.joined && g.requested ? { requested: true } : {}), ...(!g.joined && g.kicked && openAccess(g.access) ? { mustAsk: true } : {}), ...(g.hosts ? { hosts: g.hosts } : {}),
      ...(g.requests ? { requests: g.requests.map((q: any) => ({ userId: q.userId, at: new Date(q.at).toISOString() })) } : {}),
    })),
    show: communityShow(row.showcase),
    ...(canManage ? { anonWords: row.anon_words } : {}),
  };
}

export async function update(userId: string, id: string, patch: z.infer<typeof UpdateCommunityInput>) {
  const drop = await tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, 'admin', true);
    let after: (() => void) | null = null;
    if (patch.show) {
      const was = { show: row.showcase ?? {}, offers: row.showcase?.offers ?? [] }, next = await nextShow(c, id, was.show, was.offers, patch.show);
      if (next.offers.length) next.show.offers = next.offers; else delete next.show.offers;
      await c.query('UPDATE communities SET showcase = $2 WHERE workspace_id = $1', [id, JSON.stringify(next.show)]);
      after = await dropUnused(c, id, was, next);
    }
    if (patch.name && patch.name !== row.name) await c.query('UPDATE workspaces SET name = $2 WHERE id = $1', [id, patch.name]);
    await c.query(
      `UPDATE communities SET description = COALESCE($2, description), icon = CASE WHEN $3 THEN $4 ELSE icon END, color = CASE WHEN $5 THEN $6 ELSE color END,
              join_policy = COALESCE($7, join_policy), members_create = COALESCE($8, members_create), anon_words = COALESCE($9, anon_words)
        WHERE workspace_id = $1`,
      [id, patch.description ?? null, patch.icon !== undefined, patch.icon ?? null, patch.color !== undefined, patch.color ?? null, patch.joinPolicy ?? null, patch.membersCreate ?? null, patch.anonWords ?? null]);
    // El nombre y el ícono se ven en la lista de todos.
    await refreshAll(c, id);
    await updated(c, row);
    await audit(c, userId, 'community.updated', { type: 'community', id, workspaceId: id }, { fields: Object.keys(patch) });
    return after;
  });
  drop?.();
  return { ok: true };
}

/** Una foto para la portada, lo que ofrece o la galería. Queda en la comunidad al guardar. */
export async function addShowPhoto(userId: string, id: string, body: Buffer) {
  await communityAccess(pool, userId, id, 'admin');
  return addPhoto(userId, id, body);
}

/** Que cada quien vuelva a cargar sus espacios. */
export async function refreshAll(c: Tx, id: string) {
  const { rows } = await c.query(`SELECT wm.user_id FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND ${ACTIVE_WM}`, [id]);
  await scopeChanged(c, rows.map((r) => r.user_id), 'community.updated');
}

/** Foto de la comunidad (body null la quita). Primero S3, fuera de la transacción; luego la fila. */
export async function setPhoto(userId: string, id: string, body: Buffer | null): Promise<{ photoUrl: string | null }> {
  await communityAccess(pool, userId, id, 'admin');
  let file: { id: string; key: string; type: string } | null = null;
  if (body) {
    const img = checkImage(body);
    const fileId = randomUUID();
    file = { id: fileId, key: objectKey(`group-avatars/${id}/${fileId}.${img.ext}`), type: img.type };
    await putObject(file.key, body, img.type);
  }
  const old = await tx(async (c) => {
    const { row } = await communityAccess(c, userId, id, 'admin', true);
    const prev = row.avatar_file_id ? (await c.query('SELECT id, s3_key FROM files WHERE id = $1', [row.avatar_file_id])).rows[0] : undefined;
    if (file) await c.query("INSERT INTO files (id, owner_id, purpose, s3_key, content_type, size_bytes) VALUES ($1,$2,'group_avatar',$3,$4,$5)", [file.id, userId, file.key, file.type, body!.length]);
    await c.query('UPDATE communities SET avatar_file_id = $2 WHERE workspace_id = $1', [id, file?.id ?? null]);
    if (prev) await c.query('UPDATE files SET deleted_at = now() WHERE id = $1', [prev.id]);
    await refreshAll(c, id);
    await updated(c, row);
    return prev as { id: string; s3_key: string } | undefined;
  });
  if (old) void deleteObject(old.s3_key).catch((e) => console.error('[files] no pude borrar la foto anterior de la comunidad', e?.message));
  return { photoUrl: photoUrl(file?.id ?? null) };
}

/** Enlace para entrar: sirve a varias personas, de cualquier empresa, durante 30 días. */
export async function invite(userId: string, id: string, lang: 'es' | 'en') {
  const { row } = await communityAccess(pool, userId, id, 'admin');
  const link = await createInvitation(userId, id, { role: 'member', conversationIds: [row.announcements_id], expiresInDays: 30, history: 'all', lang, multiUse: true });
  return { url: link.url, code: link.code, expiresAt: new Date(link.expiresAt).toISOString() };
}

async function archiveAll(c: Tx, row: Pick<Row, 'workspace_id' | 'announcements_id'>) {
  const { rows: people } = await c.query(`SELECT wm.user_id FROM workspace_memberships wm WHERE wm.workspace_id = $1 AND ${ACTIVE_WM}`, [row.workspace_id]);
  const { rows: convs } = await c.query('UPDATE conversations SET archived_at = now() WHERE workspace_id = $1 AND archived_at IS NULL RETURNING id', [row.workspace_id]);
  await c.query('UPDATE workspaces SET archived_at = now() WHERE id = $1 AND archived_at IS NULL', [row.workspace_id]);
  await updated(c, row);
  const ids = people.map((r) => r.user_id as string);
  if (ids.length) for (const cv of convs) await enqueueOutbox(c, 'rooms.leave', { userIds: ids, conversationId: cv.id });
  await scopeChanged(c, ids, 'community.archived');
}

/**
 * Cerrar la comunidad: sale de la lista de todos con sus grupos. Solo quien la lidera. No se puede con entradas pagadas de algo que no
 * ha pasado ni con pagos por confirmar; si solo queda lo ya pagado, se pregunta antes (`force`), porque nadie vuelve a ver su comprobante.
 */
export async function archive(userId: string, id: string, force = false) {
  return tx(async (c) => {
    const { row, role } = await communityAccess(c, userId, id, 'admin', true);
    if (role !== 'lead') throw forbidden('Solo quien lidera la comunidad la puede cerrar');
    const left = await purchasesAt(c, id);
    if (left.waiting || left.tickets) throw conflict('Hay entradas pagadas de eventos que no han pasado, o pagos por confirmar. Resuélvelos antes de cerrarla', { reason: 'store_busy', tickets: left.tickets, waiting: left.waiting });
    if (left.paid && !force) throw conflict('Al cerrarla, quienes compraron ya no podrán ver su comprobante', { reason: 'store_paid', canForce: true, paid: left.paid });
    await archiveAll(c, row);
    await audit(c, userId, 'community.archived', { type: 'community', id, workspaceId: id });
    return { ok: true };
  });
}
