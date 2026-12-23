/**
 * CH102 Administrar la empresa: personas y roles, invitaciones pendientes y el perfil público (logo, descripción,
 * productos y servicios) que ven las otras empresas en los grupos que comparten.
 *
 * Roles: owner (todo, incluido pasar o quitar el rol de dueño) > admin (perfil, invitar, roles de member/admin,
 * desactivar) > member (solo ve). Siempre queda al menos un dueño activo.
 */
import { randomUUID } from 'node:crypto';
import type { OrgAdminDTO, OrgAdminInviteDTO, OrgAdminMemberDTO, OrgOfferDTO, OrgProfileDTO, OrgProfileInput, OrgRole } from '@tiecoms/contracts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { orgLook } from '../security.ts';
import { deleteObject, objectKey, putObject } from '../storage.ts';
import { hangUp, type CallExit } from './calls.ts';
import { orgVerification } from './domains.ts';
import { closeDoors, holdDoors } from './leaving.ts';
import { avatarUrl, checkImage } from './profile.ts';

const RANK: Record<string, number> = { owner: 3, admin: 2, member: 1 };
const isAdmin = (role: string | undefined) => role === 'owner' || role === 'admin';
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

async function myRole(db: Db, userId: string, orgId: string): Promise<OrgRole> {
  const { rows } = await db.query('SELECT role, suspended_at FROM organization_memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  if (!rows[0] || rows[0].suspended_at) throw notFound('Empresa');
  return rows[0].role;
}
async function requireAdmin(db: Db, userId: string, orgId: string, what: string) {
  const role = await myRole(db, userId, orgId);
  if (!isAdmin(role)) throw forbidden(`Solo quien administra la empresa puede ${what}`);
  return role;
}

function offersOf(v: unknown): OrgOfferDTO[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 12).flatMap((o: any) => (o && typeof o.name === 'string'
    ? [{ icon: String(o.icon ?? '•').slice(0, 8), name: String(o.name).slice(0, 60), desc: String(o.desc ?? '').slice(0, 200), tag: o.tag ? String(o.tag).slice(0, 24) : null }]
    : []));
}

export const PROFILE_COLUMNS = 'o.id, o.name, o.mark, o.color_bg, o.color_fg, o.logo_file_id, o.brand_color, o.tagline, o.website, o.description, o.industry, o.city, o.size_label, o.founded, o.offers';

export function toProfile(r: any, verified?: { level: string; domain: string | null }): OrgProfileDTO {
  return {
    id: r.id, name: r.name, mark: r.mark, colorBg: r.color_bg, colorFg: r.color_fg, logoUrl: avatarUrl(r.logo_file_id),
    color: r.brand_color ?? null, tagline: r.tagline ?? null, website: r.website ?? null, description: r.description ?? null,
    industry: r.industry ?? null, city: r.city ?? null, size: r.size_label ?? null, founded: r.founded ?? null, offers: offersOf(r.offers),
    verified: !!verified && verified.level !== 'none', domain: verified?.domain ?? null,
  };
}

/** Perfiles públicos de varias empresas (para el panel de un grupo). */
export async function loadProfiles(db: Db, orgIds: string[]): Promise<OrgProfileDTO[]> {
  if (!orgIds.length) return [];
  const [{ rows }, verified] = await Promise.all([
    db.query(`SELECT ${PROFILE_COLUMNS} FROM organizations o WHERE o.id = ANY($1::uuid[])`, [orgIds]),
    orgVerification(db, orgIds),
  ]);
  return rows.map((r) => toProfile(r, verified.get(r.id)));
}

/** GET /organizations/:id/admin · cualquier miembro activo lo ve (los members, en solo lectura). */
export async function getAdmin(userId: string, orgId: string): Promise<OrgAdminDTO> {
  const role = await myRole(pool, userId, orgId);
  const [org] = await loadProfiles(pool, [orgId]);
  if (!org) throw notFound('Empresa');
  const members = await pool.query(
    `SELECT u.id, u.name, u.email, u.avatar_file_id, om.title, om.role, om.suspended_at, om.joined_at,
            (SELECT max(s.last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen
       FROM organization_memberships om JOIN users u ON u.id = om.user_id
      WHERE om.org_id = $1 AND u.kind = 'human' AND (u.disabled_at IS NULL OR om.suspended_at IS NOT NULL)
      ORDER BY (om.suspended_at IS NOT NULL), CASE om.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, u.name`,
    [orgId],
  );
  const admin = isAdmin(role);
  const list: OrgAdminMemberDTO[] = members.rows.map((r) => ({
    userId: r.id, name: r.name, email: r.email ?? null, title: r.title ?? null, avatarUrl: avatarUrl(r.avatar_file_id),
    role: r.role, status: r.suspended_at ? 'suspended' : 'active', joinedAt: iso(r.joined_at)!, lastActiveAt: admin ? iso(r.last_seen) : null,
  }));
  let invitations: OrgAdminInviteDTO[] = [];
  if (admin) {
    const inv = await pool.query(
      `SELECT i.id, i.email, i.role, i.created_at, i.expires_at, u.name AS by_name FROM org_invitations i LEFT JOIN users u ON u.id = i.invited_by
        WHERE i.org_id = $1 AND i.email IS NOT NULL AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
          AND NOT EXISTS (SELECT 1 FROM users x JOIN organization_memberships m ON m.user_id = x.id AND m.org_id = i.org_id WHERE x.email = i.email)
        ORDER BY i.created_at DESC LIMIT 200`,
      [orgId],
    );
    invitations = inv.rows.map((r) => ({ id: r.id, email: r.email, role: r.role, createdAt: iso(r.created_at)!, expiresAt: iso(r.expires_at)!, invitedBy: r.by_name ?? null }));
  }
  return { org, myRole: role, members: list, invitations };
}

/** Quienes ven la empresa vuelven a pedir /bootstrap (nombre, logo). */
async function announceOrg(c: Tx, orgId: string) {
  const seen = await c.query(
    `SELECT user_id FROM organization_memberships WHERE org_id = $1
     UNION SELECT wm.user_id FROM workspace_organizations wo JOIN workspace_memberships wm ON wm.workspace_id = wo.workspace_id AND wm.revoked_at IS NULL
      WHERE wo.org_id = $1 AND wo.left_at IS NULL`, [orgId]);
  await enqueueOutbox(c, 'account.event', { userIds: seen.rows.map((r) => r.user_id), event: { type: 'scope.changed', reason: 'org.settings' } });
}

const cleanUrl = (v: string | null) => {
  if (!v) return null;
  const u = /^https?:\/\//i.test(v) ? v : `https://${v}`;
  try { const p = new URL(u); if (!['http:', 'https:'].includes(p.protocol)) throw 0; return p.toString().replace(/\/$/, ''); } catch { throw badRequest('La página web no es válida'); }
};

/** PUT /organizations/:id/profile · owner/admin. */
export async function updateProfile(userId: string, orgId: string, input: OrgProfileInput): Promise<OrgProfileDTO> {
  await requireAdmin(pool, userId, orgId, 'editar el perfil de la empresa');
  const website = input.website === undefined ? undefined : cleanUrl(input.website);
  await tx(async (c) => {
    const sets: string[] = []; const vals: unknown[] = [orgId];
    const put = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (input.name !== undefined) {
      const clean = input.name.trim().replace(/\s+/g, ' ');
      put('name', clean); put('mark', orgLook(clean).mark);
    }
    if (input.tagline !== undefined) put('tagline', input.tagline);
    if (website !== undefined) put('website', website);
    if (input.description !== undefined) put('description', input.description);
    if (input.industry !== undefined) put('industry', input.industry);
    if (input.city !== undefined) put('city', input.city);
    if (input.size !== undefined) put('size_label', input.size);
    if (input.founded !== undefined) put('founded', input.founded ?? null);
    if (input.color !== undefined) put('brand_color', input.color ?? null);
    if (input.offers !== undefined) put('offers', JSON.stringify(input.offers.map((o) => ({ icon: o.icon || '•', name: o.name, desc: o.desc, ...(o.tag ? { tag: o.tag } : {}) }))));
    if (!sets.length) return;
    put('profile_updated_at', new Date());
    await c.query(`UPDATE organizations SET ${sets.join(', ')} WHERE id = $1`, vals);
    await audit(c, userId, 'org.profile_updated', { type: 'organization', id: orgId }, { fields: Object.keys(input) });
    await announceOrg(c, orgId);
  });
  return (await loadProfiles(pool, [orgId]))[0]!;
}

/** POST /organizations/:id/logo · PNG, JPG o WebP de hasta 3 MB. */
export async function setLogo(userId: string, orgId: string, body: Buffer): Promise<OrgProfileDTO> {
  await requireAdmin(pool, userId, orgId, 'cambiar el logo');
  const img = checkImage(body);
  const id = randomUUID();
  const key = objectKey(`org-logos/${orgId}/${id}.${img.ext}`);
  await putObject(key, body, img.type);
  const old = await tx(async (c) => {
    const prev = await c.query('SELECT f.id, f.s3_key FROM organizations o JOIN files f ON f.id = o.logo_file_id WHERE o.id = $1', [orgId]);
    await c.query('INSERT INTO files (id, owner_id, purpose, s3_key, content_type, size_bytes) VALUES ($1,$2,$3,$4,$5,$6)', [id, userId, 'org_logo', key, img.type, body.length]);
    await c.query('UPDATE organizations SET logo_file_id = $2, profile_updated_at = now() WHERE id = $1', [orgId, id]);
    if (prev.rows[0]) await c.query('UPDATE files SET deleted_at = now() WHERE id = $1', [prev.rows[0].id]);
    await audit(c, userId, 'org.logo_changed', { type: 'organization', id: orgId });
    await announceOrg(c, orgId);
    return prev.rows[0] as { id: string; s3_key: string } | undefined;
  });
  if (old) void deleteObject(old.s3_key).catch(() => {});
  return (await loadProfiles(pool, [orgId]))[0]!;
}

export async function removeLogo(userId: string, orgId: string): Promise<OrgProfileDTO> {
  await requireAdmin(pool, userId, orgId, 'quitar el logo');
  const old = await tx(async (c) => {
    const prev = await c.query('SELECT f.id, f.s3_key FROM organizations o JOIN files f ON f.id = o.logo_file_id WHERE o.id = $1', [orgId]);
    await c.query('UPDATE organizations SET logo_file_id = NULL WHERE id = $1', [orgId]);
    if (prev.rows[0]) await c.query('UPDATE files SET deleted_at = now() WHERE id = $1', [prev.rows[0].id]);
    await announceOrg(c, orgId);
    return prev.rows[0] as { id: string; s3_key: string } | undefined;
  });
  if (old) void deleteObject(old.s3_key).catch(() => {});
  return (await loadProfiles(pool, [orgId]))[0]!;
}

async function lockPair(c: Tx, orgId: string, actorId: string, targetId: string) {
  const { rows } = await c.query<{ user_id: string; role: string; suspended_at: Date | null }>(
    'SELECT user_id, role, suspended_at FROM organization_memberships WHERE org_id = $1 AND user_id = ANY($2::uuid[]) FOR UPDATE', [orgId, [actorId, targetId]]);
  const me = rows.find((r) => r.user_id === actorId);
  const them = rows.find((r) => r.user_id === targetId);
  if (!me || me.suspended_at) throw notFound('Empresa');
  if (!isAdmin(me.role)) throw forbidden('Solo quien administra la empresa puede cambiar roles o desactivar personas');
  if (!them) throw notFound('Persona');
  return { me, them };
}
async function activeOwners(c: Tx, orgId: string) {
  const { rows } = await c.query("SELECT count(*)::int AS n FROM organization_memberships WHERE org_id = $1 AND role = 'owner' AND suspended_at IS NULL", [orgId]);
  return rows[0].n as number;
}

/**
 * PUT /organizations/:id/members/:userId/role
 * - Dar o quitar el rol de dueño: solo un dueño.
 * - Un admin cambia entre member y admin a quienes no son dueños (también a sí mismo, para bajarse).
 * - Nunca se queda la empresa sin dueño activo.
 */
export async function setMemberRole(actorId: string, orgId: string, targetId: string, role: OrgRole) {
  return tx(async (c) => {
    const { me, them } = await lockPair(c, orgId, actorId, targetId);
    if (them.role === role) return { role };
    if ((role === 'owner' || them.role === 'owner') && me.role !== 'owner') throw forbidden('Solo un dueño puede dar o quitar el rol de dueño');
    if (actorId !== targetId && me.role !== 'owner' && (RANK[them.role] ?? 0) > (RANK[me.role] ?? 0)) throw forbidden('No puedes cambiar el rol de alguien con un rol mayor');
    if (them.role === 'owner' && role !== 'owner' && !them.suspended_at && (await activeOwners(c, orgId)) <= 1) throw conflict('La empresa necesita al menos un dueño: nombra otro antes');
    await c.query('UPDATE organization_memberships SET role = $3 WHERE org_id = $1 AND user_id = $2', [orgId, targetId, role]);
    await audit(c, actorId, 'org.member.role_changed', { type: 'user', id: targetId }, { orgId, from: them.role, to: role });
    await enqueueOutbox(c, 'account.event', { userIds: [targetId], event: { type: 'scope.changed', reason: 'org.settings' } });
    return { role };
  });
}

/**
 * POST /organizations/:id/members/:userId/suspend · Desactivar: deja de entrar a chaggu (se cierran sus sesiones)
 * sin borrar su cuenta ni lo que escribió, y con ella lo que tenía andando (leaving.ts). Solo para personas cuya cuenta es de esta empresa y con rol menor.
 */
export async function suspendMember(actorId: string, orgId: string, targetId: string, reason: string | null) {
  if (actorId === targetId) throw badRequest('No puedes desactivarte a ti mismo');
  let exits: CallExit[] = [];
  const out = await tx(async (c) => {
    const { me, them } = await lockPair(c, orgId, actorId, targetId);
    if (them.suspended_at) return { status: 'suspended' as const, sessions: 0 };
    if ((RANK[them.role] ?? 0) >= (RANK[me.role] ?? 0) && me.role !== 'owner') throw forbidden('No puedes desactivar a alguien con tu mismo rol o uno mayor');
    if (them.role === 'owner' && (await activeOwners(c, orgId)) <= 1) throw conflict('La empresa necesita al menos un dueño activo');
    // Si estaba sacando una clave o entrando a una llamada, se la espera y se le cierra; si no había empezado, ya no puede (lockAccount).
    await holdDoors(c, targetId);
    const u = await c.query('SELECT primary_org_id FROM users WHERE id = $1 FOR NO KEY UPDATE', [targetId]);
    if (u.rows[0]?.primary_org_id !== orgId) throw badRequest('Su cuenta es de otra empresa: sácalo de los grupos en lugar de desactivarlo');
    await c.query('UPDATE organization_memberships SET suspended_at = now() WHERE org_id = $1 AND user_id = $2', [orgId, targetId]);
    await c.query('UPDATE users SET disabled_at = now() WHERE id = $1 AND disabled_at IS NULL', [targetId]);
    const s = await c.query<{ id: string }>('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [targetId]);
    for (const r of s.rows) await enqueueOutbox(c, 'session.revoke', { sessionId: r.id });
    await audit(c, actorId, 'org.member.suspended', { type: 'user', id: targetId }, { orgId, reason: reason?.slice(0, 300) ?? null, sessions: s.rowCount ?? 0 });
    exits = await closeDoors(c, targetId, actorId, null);
    return { status: 'suspended' as const, sessions: s.rowCount ?? 0 };
  });
  await hangUp(exits);
  return out;
}

/** POST /organizations/:id/members/:userId/reactivate */
export async function reactivateMember(actorId: string, orgId: string, targetId: string) {
  return tx(async (c) => {
    const { them } = await lockPair(c, orgId, actorId, targetId);
    if (!them.suspended_at) return { status: 'active' as const };
    await c.query('UPDATE organization_memberships SET suspended_at = NULL WHERE org_id = $1 AND user_id = $2', [orgId, targetId]);
    // Solo se reactiva la cuenta que se desactivó desde aquí (una cuenta borrada no conserva su empresa).
    await c.query('UPDATE users SET disabled_at = NULL WHERE id = $1 AND primary_org_id = $2 AND email IS NOT NULL', [targetId, orgId]);
    await audit(c, actorId, 'org.member.reactivated', { type: 'user', id: targetId }, { orgId });
    return { status: 'active' as const };
  });
}
