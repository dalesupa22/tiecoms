/**
 * «¿Es la tuya?» (docs/REGISTRO.md). Alguien probó su correo, entró a su nombre y hay una empresa que puede ser la suya. Escoge: entra o pide que lo
 * sumen, y lo deciden quienes la administran; o abre la suya con ese dominio, que sí probó, y la otra deja de decir que lo tiene. Mientras no
 * escoja, a esa empresa no se le dice quién es. Los casos los anota `askCompany` (domains.ts).
 */
import type { z } from 'zod';
import { isSchoolDomain, type CompanyMatchDTO, type CompanyMatchInput, type CompanyMatchResultDTO, type OrgJoinRequestDTO } from '@tiecoms/contracts';
import { config } from '../config.ts';
import { audit, enqueueOutbox, pool, tx, type Db } from '../db.ts';
import { conflict } from '../errors.ts';
import { joinRequestMail, trySendMail } from '../mail.ts';
import { orgLook } from '../security.ts';
import { requireAdmin } from './company.ts';
import { claimDomain, claimedBy, domainName, enterCompany, saysItOwns, tellOrg, type MailProof } from './domains.ts';
import { acceptOrgInvite, liveTeamInvite } from './workspaces.ts';

/** Si le dijeron que no, puede volver a pedir al otro día. */
const ASK_AGAIN_MS = 24 * 3600_000;

/** Quien está a su nombre y la empresa que hoy puede ser la suya: la que comprobó su dominio; si no hay, la que lo invitó a su equipo; si no, una que diga tenerlo. */
async function matchOf(db: Db, userId: string, lock = false) {
  const { rows: [m] } = await db.query(
    `SELECT m.*, m.proved_at > now() - interval '30 days' AS fresh, u.name, u.email, u.profile_company, u.primary_org_id AS own_id FROM company_matches m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
       JOIN organizations o ON o.id = u.primary_org_id AND o.solo WHERE m.user_id = $1${lock ? ' FOR UPDATE OF m' : ''}`, [userId]);
  if (!m) return null;
  const school = isSchoolDomain(m.domain), owner = await claimedBy(db, m.domain), empty = !school && owner?.people === 0;
  const live = m.invite_id ? await liveTeamInvite(db, m.invite_id) : null, team = live && (!owner || owner.orgId === live.orgId) ? live : null;
  const says = owner || school ? null : await saysItOwns(db, m.domain, team ? { not: team.orgId } : m.dismissed_at ? { not: m.org_id } : { first: m.org_id });
  const at = team ?? owner ?? says, same = m.org_id === at?.orgId;
  // De la que ya dijo que no, no se le pregunta más. Y a la que no le queda nadie no hay a quién pedirle: se entra probando otra vez el correo.
  if (!at || (same && m.dismissed_at) || (empty && !team && !m.fresh)) return null;
  const declined = same && !m.asked_at && !!m.declined_at;
  const dto: CompanyMatchDTO = {
    orgId: at.orgId, orgName: at.orgName, domain: m.domain, proven: !!owner, invited: !!team, asked: same && !!m.asked_at, declined,
    // Un «no» de quien administra pesa más que dejar entrar a quien tenga ese correo. Y quien lo probó hace más de un mes lo pide: pudo dejar la empresa.
    enters: !!team || empty || (owner?.joinPolicy === 'auto' && m.fresh && !declined),
    // Una universidad no la abre quien probó su correo, y si además otra empresa dice que el dominio es suyo, primero se le pregunta por esa.
    opens: !owner && !school && !(team && says),
  };
  return { ...dto, dto, row: m, empty, next: team ? says?.orgId ?? null : null };
}
const proofOf = (m: { status: 'idp' | 'email'; idp_provider: string | null; idp_tenant: string | null }): MailProof => ({ status: m.status, provider: m.idp_provider, tenant: m.idp_tenant });

/** GET /me/company-match */
export async function companyMatch(userId: string): Promise<CompanyMatchResultDTO> {
  return { match: (await matchOf(pool, userId))?.dto ?? null };
}

/** POST /me/company-match */
export async function answerMatch(userId: string, input: z.infer<typeof CompanyMatchInput>): Promise<CompanyMatchResultDTO> {
  const { tell, ...out } = await tx(async (c): Promise<Omit<CompanyMatchResultDTO, 'match'> & { tell?: { who: string; email: string; orgId: string; orgName: string; domain: string } }> => {
    const m = await matchOf(c, userId, true);
    // Ya había escogido, o entretanto otra empresa comprobó el dominio: lo que contesta no es sobre la que hay ahora.
    if (!m || m.orgId !== input.orgId) throw conflict('Esto ya cambió: vuelve a cargar chaggu', { reason: 'match_gone' });
    const forget = () => c.query('DELETE FROM company_matches WHERE user_id = $1', [userId]);
    if (input.mine) {
      if (m.enters) {
        // Con la invitación entra también a los grupos que trae. Sin ella, esa empresa comprobó el dominio y deja entrar a quien pruebe su correo.
        if (m.invited) await acceptOrgInvite(c, userId, { id: m.row.invite_id });
        else {
          await enterCompany(c, userId, m.orgId, m.empty ? 'owner' : 'member');
          await audit(c, userId, 'org.member.joined_by_domain', { type: 'organization', id: m.orgId }, { domain: m.domain });
        }
        await forget();
        return { done: 'joined', orgId: m.orgId };
      }
      if (m.declined && Date.now() - new Date(m.row.declined_at).getTime() < ASK_AGAIN_MS) {
        throw conflict(`${m.orgName} contestó que no. Si crees que es un error, habla con quien la administra; mañana puedes volver a pedirlo.`, { reason: 'match_declined', orgName: m.orgName });
      }
      if (m.asked) return { done: 'asked', orgId: m.orgId };
      await c.query('UPDATE company_matches SET org_id = $2, asked_at = now(), declined_at = NULL, dismissed_at = NULL WHERE user_id = $1', [userId, m.orgId]);
      await audit(c, userId, 'org.join_requested', { type: 'organization', id: m.orgId }, { domain: m.domain });
      const { rows } = await c.query("SELECT user_id FROM organization_memberships WHERE org_id = $1 AND role IN ('owner','admin') AND suspended_at IS NULL", [m.orgId]);
      await enqueueOutbox(c, 'account.event', { userIds: rows.map((r) => r.user_id), event: { type: 'scope.changed', reason: 'org.join_requested' } });
      return { done: 'asked', orgId: m.orgId, tell: { who: m.row.name, email: m.row.email, orgId: m.orgId, orgName: m.orgName, domain: m.domain } };
    }
    // No abre otra: se recuerda, para no volver a preguntarle por esta, o se pasa a la que sigue.
    if (!m.opens) {
      await c.query('UPDATE company_matches SET org_id = $2, invite_id = NULL, asked_at = NULL, declined_at = NULL, dismissed_at = CASE WHEN $3 THEN NULL ELSE now() END WHERE user_id = $1', [userId, m.next ?? m.orgId, !!m.next]);
      return {};
    }
    const name = (input.orgName ?? m.row.profile_company?.trim().slice(0, 120) ?? '').trim() || domainName(m.domain), proof = proofOf(m.row), own: string = m.row.own_id;
    if (!(await claimDomain(c, own, m.domain, proof, userId))) throw conflict('Otra empresa acaba de comprobar ese dominio: vuelve a cargar chaggu', { reason: 'domain_taken' });
    await c.query("DELETE FROM org_domains WHERE org_id = $1 AND domain = $2 AND status = 'pending'", [m.orgId, m.domain]);
    await c.query('UPDATE organizations SET solo = false, name = $2, mark = $3, google_hd = COALESCE($4, google_hd), ms_tenant_id = COALESCE($5, ms_tenant_id) WHERE id = $1',
      [own, name, orgLook(name).mark, proof.provider === 'google' ? proof.tenant : null, proof.provider === 'microsoft' ? proof.tenant : null]);
    // Lo que escribió al registrarse ya es su empresa: en su perfil saldría dos veces.
    await c.query('UPDATE users SET profile_company = NULL WHERE id = $1 AND profile_company = $2', [userId, name]);
    await forget();
    await audit(c, userId, 'org.created', { type: 'organization', id: own }, { domain: m.domain, method: proof.status });
    await audit(c, userId, 'org_domain.released', { type: 'organization', id: m.orgId }, { domain: m.domain });
    await tellOrg(c, own);
    return { done: 'created', orgId: own };
  });
  if (tell) await tellAdmins(tell);
  return { ...(await companyMatch(userId)), ...out };
}

/** El correo a quienes administran. Sin correos, la solicitud igual les sale en Administrar empresa → Personas. */
async function tellAdmins(p: { who: string; email: string; orgId: string; orgName: string; domain: string }) {
  const { rows } = await pool.query(
    `SELECT u.email, (SELECT ps.lang FROM sessions s JOIN push_subscriptions ps ON ps.session_id = s.id WHERE s.user_id = u.id AND s.revoked_at IS NULL ORDER BY s.last_seen_at DESC LIMIT 1) AS lang
       FROM organization_memberships om JOIN users u ON u.id = om.user_id AND u.disabled_at IS NULL AND u.kind = 'human' AND u.email IS NOT NULL
      WHERE om.org_id = $1 AND om.role IN ('owner','admin') AND om.suspended_at IS NULL ORDER BY om.joined_at LIMIT 10`, [p.orgId]);
  await Promise.all(rows.map((r) => trySendMail(joinRequestMail({ ...p, lang: r.lang === 'en' ? 'en' : 'es', to: r.email, url: `${config.publicOrigin}/empresa/${p.orgId}` }))));
}

/** Quienes piden entrar a la empresa, para quien la administra (GET /organizations/:id/admin). */
export async function joinRequests(db: Db, orgId: string): Promise<OrgJoinRequestDTO[]> {
  const { rows } = await db.query(
    `SELECT m.user_id, m.domain, m.asked_at, u.name, u.email, u.avatar_file_id FROM company_matches m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
       JOIN organizations o ON o.id = u.primary_org_id AND o.solo WHERE m.org_id = $1 AND m.asked_at IS NOT NULL ORDER BY m.asked_at LIMIT 100`, [orgId]);
  return rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, avatarUrl: r.avatar_file_id ? `/api/v1/avatars/${r.avatar_file_id}` : null, domain: r.domain, askedAt: new Date(r.asked_at).toISOString() }));
}

/** POST /organizations/:id/requests/:userId. Agregarla no comprueba el dominio: que alguien de ahí entre no dice que la empresa sea la suya. */
export async function answerRequest(adminId: string, orgId: string, userId: string, accept: boolean) {
  return tx(async (c) => {
    await requireAdmin(c, adminId, orgId, 'contestar a quien pide entrar');
    const { rows: [m] } = await c.query(
      `SELECT m.* FROM company_matches m JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL JOIN organizations o ON o.id = u.primary_org_id AND o.solo
        WHERE m.user_id = $1 AND m.org_id = $2 AND m.asked_at IS NOT NULL FOR UPDATE OF m`, [userId, orgId]);
    if (!m) throw conflict('Esa persona ya no está esperando respuesta', { reason: 'request_gone' });
    if (!accept) {
      await c.query('UPDATE company_matches SET asked_at = NULL, declined_at = now() WHERE user_id = $1', [userId]);
      await audit(c, adminId, 'org.join_declined', { type: 'user', id: userId }, { orgId });
      await enqueueOutbox(c, 'account.event', { userIds: [userId], event: { type: 'scope.changed', reason: 'org.settings' } });
      return { status: 'declined' as const };
    }
    await enterCompany(c, userId, orgId, 'member');
    await c.query('DELETE FROM company_matches WHERE user_id = $1', [userId]);
    await audit(c, adminId, 'org.member.added', { type: 'user', id: userId }, { orgId, domain: m.domain });
    return { status: 'added' as const };
  });
}
