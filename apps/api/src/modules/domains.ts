import { resolveTxt } from 'node:dns/promises';
import { emailDomain, isPersonalDomain, isSchoolDomain, type OrgDomainDTO, type OrgRole } from '@tiecoms/contracts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { orgLook, randomToken } from '../security.ts';

export const TXT_PREFIX = 'chaggu-verification=';
/** Registros creados antes del cambio de nombre: se siguen aceptando. */
const LEGACY_TXT_PREFIX = 'tiecoms-verification=';

export { emailDomain };
/** Correo personal o desechable: nadie lo puede reclamar como empresa. */
export const isPublicDomain = isPersonalDomain;

/** El nombre que sale del correo mientras nadie ponga otro: bancolombia.com.co → Bancolombia. */
export const domainName = (domain: string) => domain.split('.')[0]!.replace(/^./, (ch) => ch.toUpperCase());

export function normalizeDomain(input: string): string {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '').replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) || d.length > 253) throw badRequest('Dominio inválido');
  return d;
}

/** Cuánta gente de una empresa (`org`: la columna) sigue activa: ni suspendida ni con la cuenta cerrada. */
export const PEOPLE = (org: string) => `(SELECT count(*)::int FROM organization_memberships pm JOIN users pu ON pu.id = pm.user_id AND pu.disabled_at IS NULL AND pu.kind = 'human' WHERE pm.org_id = ${org} AND pm.suspended_at IS NULL)`;
export interface DomainOwner { orgId: string; orgName: string; joinPolicy: string; status: 'email' | 'idp' | 'dns'; /** Personas activas. */ people: number }
/** Empresa que ya controla el dominio (confirmado por correo, por Google/Microsoft o por DNS). */
export async function claimedBy(db: Db, domain: string): Promise<DomainOwner | null> {
  const { rows } = await db.query(
    `SELECT d.org_id, d.status, o.name, o.join_policy, ${PEOPLE('d.org_id')} AS people FROM org_domains d JOIN organizations o ON o.id = d.org_id
      WHERE d.domain = $1 AND d.status IN ('email','idp','dns')`,
    [domain],
  );
  const r = rows[0];
  return r ? { orgId: r.org_id, orgName: r.name, joinPolicy: r.join_policy, status: r.status, people: r.people } : null;
}
/** Escribir un dominio no cuesta nada: sin comprobar, una empresa tiene hasta cinco, y cada uno cuenta un mes. */
const MAX_PENDING = 5, PENDING = `interval '30 days'`;
/** Qué tan de ese dominio es la gente de una empresa (`org`, `domain`: columna o valor): 2, alguien comprobó un correo de ahí; 1, alguien lo tiene sin comprobar; 0, nadie. */
export const KIN = (org: string, domain: string) => `COALESCE((SELECT max(CASE WHEN ku.email_verified_at IS NULL THEN 1 ELSE 2 END) FROM organization_memberships km
  JOIN users ku ON ku.id = km.user_id AND ku.disabled_at IS NULL AND ku.kind = 'human' WHERE km.org_id = ${org} AND km.suspended_at IS NULL AND split_part(lower(ku.email::text), '@', 2) = ${domain}), 0)`;
/**
 * Una empresa con gente que dice tener el dominio y no lo ha comprobado. Si son varias, primero `first` (por la que ya se preguntó) y después la
 * que tenga adentro a alguien de ahí. Pasado un mes solo cuentan esas: apartar dominios ajenos no dura.
 */
export async function saysItOwns(db: Db, domain: string, by: { first?: string | null; not?: string | null } = {}): Promise<{ orgId: string; orgName: string } | null> {
  const { rows: [r] } = await db.query(
    `SELECT o.id, o.name FROM org_domains d JOIN organizations o ON o.id = d.org_id AND NOT o.solo
      WHERE d.domain = $1 AND d.status = 'pending' AND ${PEOPLE('d.org_id')} > 0 AND (d.created_at > now() - ${PENDING} OR ${KIN('d.org_id', 'd.domain::text')} > 0) AND d.org_id IS DISTINCT FROM $3::uuid
      ORDER BY (d.org_id = $2::uuid) DESC NULLS LAST, ${KIN('d.org_id', 'd.domain::text')} DESC, d.created_at LIMIT 1`, [domain, by.first ?? null, by.not ?? null]);
  return r ? { orgId: r.id, orgName: r.name } : null;
}

/** Con qué quedó probado hoy el correo de alguien: su empresa lo maneja en Google o Microsoft, o abrió el enlace que le mandamos. */
export interface MailProof { status: 'idp' | 'email'; provider?: string | null; tenant?: string | null }
/** Deja el dominio comprobado. `by`: quien lo probó. false: otra empresa se adelantó (lo impide un índice único; SAVEPOINT para no perder la transacción). */
export async function claimDomain(c: Tx, orgId: string, domain: string, proof: MailProof, by: string | null): Promise<boolean> {
  await c.query('SAVEPOINT prove_domain');
  try {
    await c.query(
      `INSERT INTO org_domains (org_id, domain, status, token, idp_provider, idp_tenant, created_by, verified_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now())
       ON CONFLICT (org_id, domain) DO UPDATE SET status = EXCLUDED.status, idp_provider = EXCLUDED.idp_provider, idp_tenant = EXCLUDED.idp_tenant, verified_at = now()`,
      [orgId, domain, proof.status, randomToken(18), proof.provider ?? null, proof.tenant ?? null, by]);
    await c.query('RELEASE SAVEPOINT prove_domain');
    return true;
  } catch (e: any) {
    if (e?.code !== '23505') throw e;
    await c.query('ROLLBACK TO SAVEPOINT prove_domain');
    return false;
  }
}
/**
 * Alguien probó hoy su correo. Si nadie tiene comprobado ese dominio y lo escribió esta misma persona en su empresa, queda comprobado. Tiene que ser
 * quien lo escribió: si bastara con que alguien de ese dominio llegara a la empresa, cualquiera escribiría el de otra y esperaría a su primera
 * invitada. Y si lo escribió antes de probar su correo, además tiene que estar sola o con gente que probó uno de ahí: esa cuenta la pudo abrir otro.
 * A quien está a su nombre y otra empresa tiene o dice tener su dominio, se le pregunta si es la suya (company-match.ts); a esa empresa no se le dice
 * nada. En una universidad no: que un estudiante pruebe su correo no comprueba a la universidad (eso va por DNS). `not`: la que ya dijo que no es.
 */
export async function proveDomain(c: Tx, userId: string, email: string, proof: MailProof | null | undefined, not?: string | null) {
  const domain = emailDomain(email);
  if (!proof || isPublicDomain(domain) || isSchoolDomain(domain)) return;
  const owner = await claimedBy(c, domain);
  const { rows: [own] } = owner ? { rows: [] } : await c.query(
    `SELECT d.org_id FROM org_domains d JOIN organizations o ON o.id = d.org_id AND NOT o.solo
       JOIN organization_memberships m ON m.org_id = d.org_id AND m.user_id = $2 AND m.suspended_at IS NULL JOIN users u ON u.id = m.user_id
      WHERE d.domain = $1 AND d.created_by = $2 AND (u.email_verified_at <= d.created_at OR NOT EXISTS (
        SELECT 1 FROM organization_memberships x JOIN users y ON y.id = x.user_id AND y.disabled_at IS NULL AND y.kind = 'human'
         WHERE x.org_id = d.org_id AND x.user_id <> $2 AND x.suspended_at IS NULL AND (y.email_verified_at IS NULL OR split_part(lower(y.email::text), '@', 2) <> d.domain::text)))
      ORDER BY d.created_at LIMIT 1 FOR UPDATE OF d`, [domain, userId]);
  if (own) {
    const orgId: string = own.org_id;
    if (!(await claimDomain(c, orgId, domain, proof, userId))) return;
    // Lo que invitó al equipo antes de probar su correo pudo mandarlo quien abrió la cuenta por ella: no le queda una puerta a la empresa.
    await c.query(
      `UPDATE org_invitations i SET revoked_at = now() FROM users u WHERE u.id = $2 AND i.org_id = $1 AND i.invited_by = u.id AND i.created_at < u.email_verified_at
          AND i.accepted_at IS NULL AND i.revoked_at IS NULL`, [orgId, userId]);
    await audit(c, userId, 'org_domain.verified', { type: 'organization', id: orgId }, { domain, method: proof.status });
    await tellOrg(c, orgId);
    return;
  }
  const other = owner ?? await saysItOwns(c, domain, { not });
  if (other) await askCompany(c, userId, { orgId: other.orgId, domain, proof });
}
/** Queda por preguntarle, si está a su nombre y no es ya de esa empresa. `inviteId`: la que lo invitó a su equipo. */
export async function askCompany(c: Tx, userId: string, m: { orgId: string; domain: string; proof: MailProof; inviteId?: string }) {
  await c.query(
    `INSERT INTO company_matches (user_id, org_id, domain, status, idp_provider, idp_tenant, invite_id)
     SELECT u.id, $2, $3, $4, $5, $6, $7 FROM users u JOIN organizations o ON o.id = u.primary_org_id AND o.solo
      WHERE u.id = $1 AND NOT EXISTS (SELECT 1 FROM organization_memberships m WHERE m.org_id = $2 AND m.user_id = u.id)
     ON CONFLICT (user_id) DO UPDATE SET status = EXCLUDED.status, idp_provider = EXCLUDED.idp_provider, idp_tenant = EXCLUDED.idp_tenant, proved_at = now()`,
    [userId, m.orgId, m.domain, m.proof.status, m.proof.provider ?? null, m.proof.tenant ?? null, m.inviteId ?? null]);
}

/** Suma a alguien que ya tiene cuenta al equipo de una empresa; si estaba a su nombre, desde ahora esa es la suya. false: ya estaba. */
export async function enterCompany(c: Tx, userId: string, orgId: string, role: OrgRole): Promise<boolean> {
  const m = await c.query(
    'INSERT INTO organization_memberships (org_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (org_id, user_id) DO NOTHING RETURNING user_id', [orgId, userId, role]);
  if (!m.rowCount) return false;
  await c.query('UPDATE users u SET primary_org_id = $2 FROM organizations o WHERE u.id = $1 AND o.id = u.primary_org_id AND o.solo', [userId, orgId]);
  // Los colegas ven a la persona nueva en su directorio.
  const mates = await c.query('SELECT user_id FROM organization_memberships WHERE org_id = $1', [orgId]);
  await enqueueOutbox(c, 'account.event', { userIds: mates.rows.map((x) => x.user_id), event: { type: 'scope.changed', reason: 'org.member_joined' } });
  return true;
}

/** Todos los que ven la empresa (sus miembros y quienes comparten espacio con ella) la vuelven a pedir. */
export async function tellOrg(c: Tx, orgId: string) {
  const { rows } = await c.query(
    `SELECT user_id FROM organization_memberships WHERE org_id = $1
     UNION SELECT wm.user_id FROM workspace_organizations wo JOIN workspace_memberships wm ON wm.workspace_id = wo.workspace_id AND wm.revoked_at IS NULL
      WHERE wo.org_id = $1 AND wo.left_at IS NULL`, [orgId]);
  await enqueueOutbox(c, 'account.event', { userIds: rows.map((r) => r.user_id), event: { type: 'scope.changed', reason: 'org.settings' } });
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
    // El DNS manda: si otra empresa solo lo probó con un correo o con Google, quien maneja el dominio todavía puede comprobar que es suyo.
    if (owner && owner.orgId !== orgId && owner.status === 'dns') throw conflict(`El dominio ${domain} ya pertenece a otra empresa en chaggu`);
    await c.query('SELECT 1 FROM organizations WHERE id = $1 FOR NO KEY UPDATE', [orgId]);
    const { rows: [has] } = await c.query(`SELECT count(*)::int AS n FROM org_domains WHERE org_id = $1 AND domain <> $2 AND status = 'pending' AND created_at > now() - ${PENDING}`, [orgId, domain]);
    if (has.n >= MAX_PENDING) throw new ApiError(409, 'domain_limit', `Tu empresa ya tiene ${MAX_PENDING} dominios sin comprobar. Comprueba uno antes de agregar otro.`, { limit: MAX_PENDING });
    // Volver a escribirlo es decirlo hoy, y con la cuenta de quien lo escribe (proveDomain): las dos cosas cambian juntas.
    const { rows } = await c.query(
      `INSERT INTO org_domains (org_id, domain, token, created_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (org_id, domain) DO UPDATE SET created_by = CASE WHEN org_domains.status = 'pending' THEN EXCLUDED.created_by ELSE org_domains.created_by END,
         created_at = CASE WHEN org_domains.status = 'pending' THEN now() ELSE org_domains.created_at END RETURNING *`,
      [orgId, domain, randomToken(18), userId],
    );
    await audit(c, userId, 'org_domain.added', { type: 'organization', id: orgId }, { domain });
    return toDTO(rows[0]);
  });
}

/** Quien entró a su nombre no se pone el de una empresa ni su logo, hasta que compruebe el dominio de esa empresa. */
export async function ensureCompany(db: Db, orgId: string) {
  const { rows } = await db.query('SELECT solo FROM organizations WHERE id = $1', [orgId]);
  if (rows[0]?.solo) throw forbidden('Tu cuenta está a tu nombre. Para usar el nombre y el logo de una empresa, comprueba primero su dominio o pide que te inviten a ella.', { reason: 'solo' });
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
    await c.query('UPDATE organizations SET solo = false WHERE id = $1 AND solo', [orgId]);
    await audit(c, userId, 'org_domain.verified', { type: 'organization', id: orgId }, { domain, method: 'dns' });
    return toDTO(r.rows[0]);
  });
}

/** Nivel de verificación visible para otras empresas. */
export async function orgVerification(db: Db, orgIds: string[]): Promise<Map<string, { level: 'none' | 'idp' | 'dns'; domain: string | null; /** El que probó de cualquier forma. */ mail: string }>> {
  const out = new Map<string, { level: 'none' | 'idp' | 'dns'; domain: string | null; mail: string }>();
  if (!orgIds.length) return out;
  const { rows } = await db.query(
    `SELECT DISTINCT ON (org_id) org_id, domain, status FROM org_domains
      WHERE org_id = ANY($1) AND status IN ('email','idp','dns') ORDER BY org_id, (status = 'dns') DESC, (status = 'idp') DESC, verified_at`,
    [orgIds],
  );
  // Confirmar un correo prueba el dominio, pero no es la empresa verificada: eso lo dicen Google, Microsoft o el DNS.
  for (const r of rows) out.set(r.org_id, r.status === 'email' ? { level: 'none', domain: null, mail: r.domain } : { level: r.status, domain: r.domain, mail: r.domain });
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
    const v = await pool.query("SELECT 1 FROM org_domains WHERE org_id = $1 AND status IN ('email','idp','dns')", [orgId]);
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
  await ensureCompany(pool, orgId);
  const clean = name.trim().replace(/\s+/g, ' ').slice(0, 120);
  if (clean.length < 2) throw badRequest('El nombre es muy corto');
  const look = orgLook(clean);
  return tx(async (c) => {
    const before = await c.query('UPDATE organizations o SET name = $2, mark = $3 FROM (SELECT name FROM organizations WHERE id = $1) old WHERE o.id = $1 RETURNING old.name', [orgId, clean, look.mark]);
    await audit(c, userId, 'org.renamed', { type: 'organization', id: orgId }, { from: before.rows[0]?.name ?? null, to: clean });
    // Todos los que la ven, la ven con el nombre nuevo.
    await tellOrg(c, orgId);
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
