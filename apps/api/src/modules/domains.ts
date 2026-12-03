import { resolveTxt } from 'node:dns/promises';
import type { OrgDomainDTO } from '@tiecoms/contracts';
import { audit, enqueueOutbox, pool, tx, type Db } from '../db.ts';
import { badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { orgLook, randomToken } from '../security.ts';

/** Correos personales: nadie puede reclamar estos dominios como empresa. */
const PUBLIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'outlook.es', 'hotmail.com', 'hotmail.es', 'live.com', 'live.com.mx', 'msn.com',
  'yahoo.com', 'yahoo.es', 'yahoo.com.mx', 'ymail.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com',
  'pm.me', 'gmx.com', 'gmx.net', 'mail.com', 'zoho.com', 'yandex.com', 'yandex.ru', 'qq.com', '163.com', 'tutanota.com', 'hey.com',
  'fastmail.com', 'yopmail.com', 'mailinator.com', 'example.com', 'privaterelay.appleid.com',
]);

export const TXT_PREFIX = 'chaggu-verification=';
/** Registros creados antes del cambio de nombre: se siguen aceptando. */
const LEGACY_TXT_PREFIX = 'tiecoms-verification=';

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

export function isPublicDomain(domain: string): boolean {
  return PUBLIC_DOMAINS.has(domain.toLowerCase());
}

export function normalizeDomain(input: string): string {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) || d.length > 253) throw badRequest('Dominio inválido');
  return d;
}

/** Empresa que ya controla el dominio (confirmado por Google/Microsoft o por DNS). */
export async function claimedBy(db: Db, domain: string): Promise<{ orgId: string; orgName: string; joinPolicy: string; status: string } | null> {
  const { rows } = await db.query(
    `SELECT d.org_id, d.status, o.name, o.join_policy FROM org_domains d JOIN organizations o ON o.id = d.org_id
      WHERE d.domain = $1 AND d.status IN ('email','idp','dns')`,
    [domain],
  );
  const r = rows[0];
  return r ? { orgId: r.org_id, orgName: r.name, joinPolicy: r.join_policy, status: r.status } : null;
}

async function requireOrgAdmin(db: Db, userId: string, orgId: string) {
  const { rows } = await db.query('SELECT role FROM organization_memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  if (!rows[0]) throw notFound('Empresa');
  if (!['owner', 'admin'].includes(rows[0].role)) throw forbidden('Solo quien administra la empresa puede gestionar sus dominios');
}

function toDTO(r: any): OrgDomainDTO {
  return {
    domain: r.domain, status: r.status, txtName: r.domain, txtValue: TXT_PREFIX + r.token,
    verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : null,
    lastCheckedAt: r.last_checked_at ? new Date(r.last_checked_at).toISOString() : null,
  };
}

export async function listDomains(userId: string, orgId: string): Promise<OrgDomainDTO[]> {
  await requireOrgAdmin(pool, userId, orgId);
  const { rows } = await pool.query('SELECT * FROM org_domains WHERE org_id = $1 ORDER BY created_at', [orgId]);
  return rows.map(toDTO);
}

/** Reclama un dominio: queda pendiente hasta que aparezca el TXT. */
export async function addDomain(userId: string, orgId: string, input: string): Promise<OrgDomainDTO> {
  const domain = normalizeDomain(input);
  if (isPublicDomain(domain)) throw badRequest('Ese es un dominio de correo público; no se puede reclamar como empresa');
  return tx(async (c) => {
    await requireOrgAdmin(c, userId, orgId);
    const owner = await claimedBy(c, domain);
    if (owner && owner.orgId !== orgId) throw conflict(`El dominio ${domain} ya pertenece a otra empresa en chaggu`);
    const { rows } = await c.query(
      `INSERT INTO org_domains (org_id, domain, token, created_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (org_id, domain) DO UPDATE SET domain = EXCLUDED.domain RETURNING *`,
      [orgId, domain, randomToken(18), userId],
    );
    await audit(c, userId, 'org_domain.added', { type: 'organization', id: orgId }, { domain });
    return toDTO(rows[0]);
  });
}

/** Busca el registro TXT y, si está, marca el dominio como verificado por DNS. */
export async function verifyDomain(userId: string, orgId: string, input: string, lookup = resolveTxt): Promise<OrgDomainDTO> {
  const domain = normalizeDomain(input);
  await requireOrgAdmin(pool, userId, orgId);
  const { rows } = await pool.query('SELECT * FROM org_domains WHERE org_id = $1 AND domain = $2', [orgId, domain]);
  const row = rows[0];
  if (!row) throw notFound('Dominio');
  if (row.status === 'dns') return toDTO(row);
  let found = false;
  try {
    const records = await lookup(domain);
    found = records.some((parts) => { const v = parts.join('').trim(); return v === TXT_PREFIX + row.token || v === LEGACY_TXT_PREFIX + row.token; });
  } catch { /* NXDOMAIN o sin TXT: sigue pendiente */ }
  return tx(async (c) => {
    if (!found) {
      const r = await c.query('UPDATE org_domains SET last_checked_at = now() WHERE org_id = $1 AND domain = $2 RETURNING *', [orgId, domain]);
      return toDTO(r.rows[0]);
    }
    // El DNS manda: si otra empresa lo tenía solo por proveedor de identidad, lo pierde.
    await c.query("UPDATE org_domains SET status = 'pending', verified_at = NULL WHERE domain = $1 AND org_id <> $2 AND status IN ('email','idp','dns')", [domain, orgId]);
    const r = await c.query(
      "UPDATE org_domains SET status = 'dns', verified_at = now(), last_checked_at = now() WHERE org_id = $1 AND domain = $2 RETURNING *",
      [orgId, domain],
    );
    await audit(c, userId, 'org_domain.verified', { type: 'organization', id: orgId }, { domain, method: 'dns' });
    return toDTO(r.rows[0]);
  });
}

/** Nivel de verificación visible para otras empresas. */
export async function orgVerification(db: Db, orgIds: string[]): Promise<Map<string, { level: 'none' | 'idp' | 'dns'; domain: string | null }>> {
  const out = new Map<string, { level: 'none' | 'idp' | 'dns'; domain: string | null }>();
  if (!orgIds.length) return out;
  const { rows } = await db.query(
    `SELECT DISTINCT ON (org_id) org_id, domain, status FROM org_domains
      WHERE org_id = ANY($1) AND status IN ('idp','dns') ORDER BY org_id, (status = 'dns') DESC, verified_at`,
    [orgIds],
  );
  for (const r of rows) out.set(r.org_id, { level: r.status, domain: r.domain });
  return out;
}

/**
 * Entrada automática por dominio: con 'auto', quien inicia sesión con Google Workspace o Microsoft Entra de un
 * dominio verificado de la empresa queda en ella sin invitación. Solo owner/admin, y solo con dominio verificado.
 */
export async function setJoinPolicy(userId: string, orgId: string, joinPolicy: 'invite' | 'auto') {
  const role = await pool.query('SELECT role FROM organization_memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  if (!role.rows[0]) throw notFound('Empresa');
  if (!['owner', 'admin'].includes(role.rows[0].role)) throw forbidden('Solo quien administra la empresa cambia esto');
  if (joinPolicy === 'auto') {
    const v = await pool.query("SELECT 1 FROM org_domains WHERE org_id = $1 AND status IN ('idp','dns')", [orgId]);
    if (!v.rowCount) throw badRequest('Primero verifica el dominio de la empresa');
  }
  await tx(async (c) => {
    await c.query('UPDATE organizations SET join_policy = $2 WHERE id = $1', [orgId, joinPolicy]);
    await audit(c, userId, 'org.join_policy', { type: 'organization', id: orgId }, { joinPolicy });
  });
  return { joinPolicy };
}

/**
 * CH102: renombrar la empresa (owner/admin). Sobre todo para la empresa que llegó por una invitación a un grupo:
 * su nombre salió del dominio del correo y conviene que lo confirme antes de invitar a su equipo y a otras empresas.
 */
export async function renameOrg(userId: string, orgId: string, name: string) {
  const role = await pool.query('SELECT role FROM organization_memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  if (!role.rows[0]) throw notFound('Empresa');
  if (!['owner', 'admin'].includes(role.rows[0].role)) throw forbidden('Solo quien administra la empresa cambia su nombre');
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (clean.length < 2) throw badRequest('El nombre es muy corto');
  const look = orgLook(clean);
  return tx(async (c) => {
    const before = await c.query('UPDATE organizations o SET name = $2, mark = $3 FROM (SELECT name FROM organizations WHERE id = $1) old WHERE o.id = $1 RETURNING old.name', [orgId, clean, look.mark]);
    await audit(c, userId, 'org.renamed', { type: 'organization', id: orgId }, { from: before.rows[0]?.name ?? null, to: clean });
    // Todos los que ven la empresa (sus miembros y quienes comparten espacio con ella) la ven con el nombre nuevo.
    const seen = await c.query(
      `SELECT user_id FROM organization_memberships WHERE org_id = $1
       UNION SELECT wm.user_id FROM workspace_organizations wo JOIN workspace_memberships wm ON wm.workspace_id = wo.workspace_id AND wm.revoked_at IS NULL
        WHERE wo.org_id = $1 AND wo.left_at IS NULL`, [orgId]);
    await enqueueOutbox(c, 'account.event', { userIds: seen.rows.map((r) => r.user_id), event: { type: 'scope.changed', reason: 'org.settings' } });
    return { name: clean, mark: look.mark };
  });
}

const ORG_RANK: Record<string, number> = { owner: 3, admin: 2, member: 1 };

/**
 * CH102 Seguridad: quien administra la empresa cierra la sesión de una persona de su empresa en todos sus
 * dispositivos (incumplimiento, equipo perdido, salida de la empresa…). Solo hacia abajo: owner > admin > member.
 * Revoca todas sus sesiones (cada petición valida la sesión, así que el efecto es inmediato) y corta su tiempo real.
 * Queda en la auditoría con el motivo. La persona puede volver a entrar con sus credenciales; para impedirlo,
 * se la saca de la empresa.
 */
export async function signOutMember(adminId: string, orgId: string, targetId: string, reason: string | null) {
  if (adminId === targetId) throw badRequest('Para cerrar tu propia sesión usa «Cerrar sesión»');
  const { rows } = await pool.query<{ user_id: string; role: string }>(
    'SELECT user_id, role FROM organization_memberships WHERE org_id = $1 AND user_id = ANY($2::uuid[])', [orgId, [adminId, targetId]]);
  const mine = rows.find((r) => r.user_id === adminId);
  const theirs = rows.find((r) => r.user_id === targetId);
  if (!mine) throw notFound('Empresa');
  if (!['owner', 'admin'].includes(mine.role)) throw forbidden('Solo quien administra la empresa puede cerrar la sesión de otra persona');
  if (!theirs) throw notFound('Persona');
  if ((ORG_RANK[theirs.role] ?? 0) >= (ORG_RANK[mine.role] ?? 0)) throw forbidden('No puedes cerrar la sesión de alguien con tu mismo rol o uno mayor');
  const note = reason?.trim().slice(0, 300) || null;
  return tx(async (c) => {
    const s = await c.query<{ id: string }>('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [targetId]);
    for (const r of s.rows) await enqueueOutbox(c, 'session.revoke', { sessionId: r.id });
    await audit(c, adminId, 'org.member.signed_out', { type: 'user', id: targetId }, { orgId, reason: note, sessions: s.rowCount ?? 0 });
    return { sessions: s.rowCount ?? 0 };
  });
}
