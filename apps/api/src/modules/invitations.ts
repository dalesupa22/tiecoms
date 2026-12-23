/**
 * Entrega por correo de las invitaciones (a la empresa y a espacios) y su gestión:
 * pendientes, reenviar y revocar. Crear la invitación vive en auth.ts (empresa) y
 * workspaces.ts (espacio); aquí se envía el correo y se lleva su estado.
 */
import { isSchoolDomain, mailTarget, mainDomain, type PendingInvitationDTO } from '@tiecoms/contracts';
import { lockChats, workspaceAccess } from '../access.ts';
import { config } from '../config.ts';
import { audit, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../errors.ts';
import { invitationMail, mailGoesTo, trySendMail, type MailResult } from '../mail.ts';
import { countKey, randomToken, sha256 } from '../security.ts';
import { ORG_TZ } from './chat-notices.ts';
import { communityOf } from './communities.ts';
import { emailDomain, isPublicDomain, orgVerification } from './domains.ts';
import { spaceNameOpen } from './space-name.ts';
import { inviteOpens, opensGroups, orgInviteStands, workEmailOnly } from './workspaces.ts';

export type InvitationKind = 'org' | 'workspace';

const TABLE = { org: 'org_invitations', workspace: 'invitations' } as const;
const SCOPE = { org: 'org_id', workspace: 'workspace_id' } as const;
/** Vigencia al reenviar (la misma que al crear por defecto). */
const RESEND_DAYS = { org: 14, workspace: 7 } as const;
/** Entre dos envíos a la misma persona. */
const RESEND_COOLDOWN_S = Number(process.env.INVITE_RESEND_COOLDOWN_S ?? 60);

export const invitationUrl = (kind: InvitationKind, token: string) => kind === 'org'
  ? `${config.publicOrigin}/signup?org=${encodeURIComponent(token)}`
  : `${config.publicOrigin}/invite/${encodeURIComponent(token)}`;

/** Invitaciones por correo al día de una empresa. Sin comprobar su dominio la abre cualquiera, y chaggu no es para escribirle a quien no lo pidió. */
const MAILS_A_DAY = { proven: 200, unproven: 20 };
/** Y las que recibe una misma persona, vengan de donde vengan. */
const MAILS_TO_ONE = 10;
/** Suma `n` a lo que salió hoy en esa cuenta (`key`). false: pasaría de `cap`, y no suma nada. */
async function spend(db: Db, key: string, n: number, cap: number): Promise<boolean> {
  return n <= cap && !!(await db.query(
    `INSERT INTO invite_mail_days (key, day, sent) VALUES ($1, (now() AT TIME ZONE '${ORG_TZ}')::date, $2)
     ON CONFLICT (key, day) DO UPDATE SET sent = invite_mail_days.sent + EXCLUDED.sent WHERE invite_mail_days.sent + EXCLUDED.sent <= $3`, [key, n, cap])).rowCount;
}
/**
 * Descuenta del tope de hoy los correos que sí van a salir. Cuenta por la empresa principal de quien invita, sea quien sea (con quien está a su
 * nombre, igual), y por su dominio principal: con uno solo se abre una empresa por cada subdominio, y todas juntas mandan lo que una.
 */
export async function spendInviteMails(c: Tx, userId: string, emails: string[]) {
  const n = emails.filter(mailGoesTo).length;
  if (!n) return;
  const { rows: [org] } = await c.query(
    `SELECT o.id, o.solo, u.email, (SELECT d.domain::text FROM org_domains d WHERE d.org_id = o.id AND d.status <> 'pending' ORDER BY d.verified_at, d.domain LIMIT 1) AS proven
       FROM users u JOIN organizations o ON o.id = u.primary_org_id WHERE u.id = $1`, [userId]);
  if (!org) return;
  const mine = emailDomain(org.email ?? ''), cap = org.proven ? MAILS_A_DAY.proven : MAILS_A_DAY.unproven;
  // El de un correo personal o de una universidad es de mucha gente que no tiene que ver.
  const site: string | null = org.proven ?? (!mine || isPublicDomain(mine) || isSchoolDomain(mine) ? null : mine), all = site && mainDomain(site);
  const [who, limit] = !(await spend(c, `org:${org.id}`, n, cap)) ? [org.solo ? 'A tu nombre puedes' : org.proven ? 'Tu empresa puede' : 'Mientras tu empresa no compruebe su dominio puede', cap]
    : all && !(await spend(c, `site:${all}`, n, MAILS_A_DAY.proven)) ? [`Entre todas las empresas de ${all} pueden`, MAILS_A_DAY.proven] : [];
  if (limit) throw new ApiError(429, 'invite_limit', `${who} mandar ${limit} invitaciones por correo al día, y ya no alcanza para ${n === 1 ? 'esta' : 'estas'}. Comparte un enlace o sigue mañana.`, { limit });
}

/** Envía (o reenvía) el correo de una invitación con su enlace vigente y guarda el resultado. */
export async function deliverInvitation(kind: InvitationKind, invitationId: string, token: string): Promise<MailResult> {
  const target = kind === 'org'
    ? 'JOIN organizations t ON t.id = i.org_id'
    : 'JOIN workspaces t ON t.id = i.workspace_id JOIN organizations own ON own.id = t.owning_org_id';
  const { rows } = await pool.query(
    `SELECT i.email, i.lang, i.expires_at, i.invited_by, u.name AS inviter_name, u.email AS inviter_email, firm.id AS firm_id, firm.name AS firm_name, t.name${kind === 'org' ? '' : `, t.counterpart_name, t.is_org_home, own.name AS owning_name, EXISTS (SELECT 1 FROM communities k WHERE k.workspace_id = t.id) AS community,
            CASE WHEN own.solo AND t.is_org_home THEN (SELECT string_agg(g.name, ', ' ORDER BY g.created_at) FROM conversations g WHERE g.id = ANY(i.conversation_ids)) END AS own_groups`}
       FROM ${TABLE[kind]} i JOIN users u ON u.id = i.invited_by ${target} LEFT JOIN organizations firm ON firm.id = ${kind === 'org' ? 't.id' : 'u.primary_org_id'} AND NOT firm.solo WHERE i.id = $1`,
    [invitationId],
  );
  const r = rows[0];
  if (!r?.email) return { status: 'skipped', error: 'no_email' };
  // Pasado el tope de esa persona no sale: queda el enlace, para compartirlo.
  const room = !mailGoesTo(r.email) || await spend(pool, `to:${countKey('invite:to', mailTarget(r.email))}`, 1, MAILS_TO_ONE);
  const firm = r.firm_id ? { name: r.firm_name as string, domain: (await orgVerification(pool, [r.firm_id])).get(r.firm_id)?.mail ?? null } : null;
  const result: MailResult = !room ? { status: 'skipped', error: 'recipient_limit' } : await trySendMail(invitationMail({
    lang: r.lang, to: r.email, inviterName: r.inviter_name, inviterEmail: r.inviter_email, targetName: kind === 'org' ? r.name : r.own_groups ?? spaceNameOpen(r), group: !!r.own_groups, community: !!r.community,
    kind, url: invitationUrl(kind, token), expiresAt: new Date(r.expires_at), company: firm, accountOnly: await workEmailOnly(pool, r.invited_by, r.email),
  }));
  await pool.query(
    `UPDATE ${TABLE[kind]} SET email_status = $2, email_error = $3,
            email_sent_at = CASE WHEN $2 = 'sent' THEN now() ELSE email_sent_at END,
            send_count = send_count + CASE WHEN $2 = 'sent' THEN 1 ELSE 0 END
      WHERE id = $1`,
    [invitationId, result.status, result.error ?? null],
  );
  return result;
}

/**
 * Antes de crear una invitación con correo: la persona no debe estar ya dentro, y
 * las invitaciones anteriores a ese correo que sigan pendientes se revocan (solo
 * vale el último enlace). «Ya está» solo si confirmó ese correo: con uno sin confirmar
 * pudo registrarse cualquiera, y el enlace le llega a quien sí tiene el buzón.
 */
export async function prepareInvitationFor(c: Tx, kind: InvitationKind, scopeId: string, email: string) {
  const member = kind === 'org'
    ? await c.query(
      `SELECT 1 FROM users u JOIN organization_memberships om ON om.user_id = u.id AND om.org_id = $1 WHERE u.email = $2 AND u.email_verified_at IS NOT NULL`,
      [scopeId, email])
    : await c.query(
      `SELECT 1 FROM users u JOIN workspace_memberships wm ON wm.user_id = u.id AND wm.workspace_id = $1
        WHERE u.email = $2 AND u.email_verified_at IS NOT NULL AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at > now())`,
      [scopeId, email]);
  if (member.rows.length) {
    throw new ApiError(409, 'already_member', kind === 'org' ? `${email} ya es parte de tu empresa` : `${email} ya está en este espacio`);
  }
  await c.query(
    `UPDATE ${TABLE[kind]} SET revoked_at = now()
      WHERE ${SCOPE[kind]} = $1 AND email = $2 AND accepted_at IS NULL AND revoked_at IS NULL`,
    [scopeId, email],
  );
}

/** Quién puede ver y gestionar las invitaciones de una empresa o un espacio. */
async function access(c: Tx | typeof pool, kind: InvitationKind, userId: string, scopeId: string) {
  if (kind === 'org') {
    const { rows } = await c.query('SELECT role FROM organization_memberships WHERE org_id = $1 AND user_id = $2', [scopeId, userId]);
    if (!rows[0]) throw notFound('Empresa');
    // Desde un grupo cualquier colega puede invitar (28-sep-2026): ve y gestiona solo las suyas.
    return { admin: ['owner', 'admin'].includes(rows[0].role) };
  }
  const a = await workspaceAccess(c, userId, scopeId, 'nonguest');
  return { admin: ['lead', 'admin'].includes(a.role) };
}

export async function listPendingInvitations(kind: InvitationKind, userId: string, scopeId: string): Promise<PendingInvitationDTO[]> {
  const { admin } = await access(pool, kind, userId, scopeId);
  // En una comunidad hay gente que no se conoce: a quién invitaron por correo lo ve quien la administra (y cada quien, lo suyo).
  const all = admin || (kind === 'workspace' && !(await communityOf(pool, scopeId)));
  const { rows } = await pool.query(
    `SELECT i.id, i.email, i.role, i.invited_by, u.name AS inviter_name, i.created_at, i.expires_at,
            i.email_status, i.email_error, i.email_sent_at, i.send_count, i.conversation_ids
       FROM ${TABLE[kind]} i JOIN users u ON u.id = i.invited_by
      WHERE i.${SCOPE[kind]} = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.email IS NOT NULL
        AND i.expires_at > now() - interval '30 days' AND ($2 OR i.invited_by = $3)
      ORDER BY i.created_at DESC LIMIT 200`,
    [scopeId, all, userId],
  );
  return rows.map((r) => ({
    id: r.id, email: r.email, role: r.role, invitedById: r.invited_by, invitedByName: r.inviter_name,
    createdAt: new Date(r.created_at).toISOString(), expiresAt: new Date(r.expires_at).toISOString(),
    expired: new Date(r.expires_at) < new Date(),
    emailStatus: r.email_status, emailSentAt: r.email_sent_at ? new Date(r.email_sent_at).toISOString() : null,
    sendCount: r.send_count, canManage: admin || r.invited_by === userId, conversationIds: r.conversation_ids ?? [],
  }));
}

async function lockManageable(c: Tx, kind: InvitationKind, userId: string, scopeId: string, invitationId: string) {
  const { admin } = await access(c, kind, userId, scopeId);
  const { rows } = await c.query(`SELECT * FROM ${TABLE[kind]} WHERE id = $1 AND ${SCOPE[kind]} = $2 FOR UPDATE`, [invitationId, scopeId]);
  const inv = rows[0];
  if (!inv) throw notFound('Invitación');
  if (!admin && inv.invited_by !== userId) throw forbidden('Solo quien envió la invitación o quien administra puede cambiarla');
  if (inv.accepted_at) throw conflict('Esa invitación ya fue aceptada');
  if (inv.revoked_at) throw conflict('Esa invitación fue revocada');
  return inv;
}

/**
 * Reenvía el correo con un enlace nuevo (el anterior deja de servir) y renueva la
 * vigencia, también si ya había vencido. El enlace vale por quien invita: si ya no
 * podría hacerlo, responde por él quien reenvía; y si tampoco puede, no se manda.
 */
export async function resendInvitation(kind: InvitationKind, userId: string, scopeId: string, invitationId: string) {
  const token = randomToken(24);
  await tx(async (c) => {
    const inv = await lockManageable(c, kind, userId, scopeId, invitationId);
    if (!inv.email) throw badRequest('Esta invitación no tiene correo');
    if (inv.email_sent_at && Date.now() - new Date(inv.email_sent_at).getTime() < RESEND_COOLDOWN_S * 1000) {
      throw new ApiError(429, 'resend_too_soon', 'Acabamos de enviarla; espera un minuto antes de reenviar');
    }
    await lockChats(c, inv.conversation_ids);
    const stands = async (by: string) => !!(await (kind === 'org' ? orgInviteStands : inviteOpens)(c, { ...inv, invited_by: by }));
    const by = (await stands(inv.invited_by)) ? inv.invited_by : userId;
    if (by !== inv.invited_by && !(await stands(by))) throw conflict('Quien la envió ya no puede invitar a esos grupos, y tú no estás en ellos. Crea una invitación nueva', { reason: 'resend_dead' });
    await spendInviteMails(c, userId, [inv.email]);
    // Reenviar es volver a invitar, también a quien ya habían sacado. Solo si quien reenvía está en esos grupos: si no, a quien sacan le bastaría con reenviarse la suya.
    const mine = (await opensGroups(c, userId, inv.conversation_ids)).map((g) => g.id);
    const again = (await opensGroups(c, by, inv.conversation_ids)).every((g) => mine.includes(g.id));
    await c.query(
      `UPDATE ${TABLE[kind]} SET token_hash = $2, expires_at = GREATEST(expires_at, now() + make_interval(days => $3)), invited_by = $4,
              renewed_at = CASE WHEN $5 THEN now() ELSE renewed_at END WHERE id = $1`,
      [invitationId, sha256(token), RESEND_DAYS[kind], by, again],
    );
    await audit(c, userId, `${kind === 'org' ? 'org_invitation' : 'invitation'}.resent`,
      kind === 'org' ? { type: 'organization', id: scopeId } : { type: 'invitation', id: invitationId, workspaceId: scopeId }, { email: inv.email });
  });
  const mail = await deliverInvitation(kind, invitationId, token);
  return { token, url: invitationUrl(kind, token), emailSent: mail.status === 'sent', emailStatus: mail.status };
}

export async function revokeInvitation(kind: InvitationKind, userId: string, scopeId: string, invitationId: string) {
  await tx(async (c) => {
    const inv = await lockManageable(c, kind, userId, scopeId, invitationId);
    await c.query(`UPDATE ${TABLE[kind]} SET revoked_at = now() WHERE id = $1`, [invitationId]);
    await audit(c, userId, `${kind === 'org' ? 'org_invitation' : 'invitation'}.revoked`,
      kind === 'org' ? { type: 'organization', id: scopeId } : { type: 'invitation', id: invitationId, workspaceId: scopeId }, { email: inv.email });
  });
  return { ok: true };
}
