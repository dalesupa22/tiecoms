import type { z } from 'zod';
import type { AuthResult, CreateOrgInvitationInput, DeviceInfo, LoginInput, OrgRole, SignupInput, UserDTO } from '@tiecoms/contracts';
import { config } from '../config.ts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, forbidden, notFound, unauthorized } from '../errors.ts';
import { hashPassword, inviteCodeHash, nextRefreshToken, normalizeInviteCode, orgLook, randomInviteCode, randomToken, sha256, signAccess, verifyPassword } from '../security.ts';
import { claimedBy, emailDomain, isPublicDomain } from './domains.ts';
import { mailEnabled, signupConfirmMail, trySendMail } from '../mail.ts';
import { deliverInvitation, invitationUrl, prepareInvitationFor } from './invitations.ts';
import { acceptInvitation, checkOrgInviteGroups, consumeOrgInvite, groupLinkToken, joinOrgInviteGroups, orgInviteGroupNames } from './workspaces.ts';

/**
 * Ventana en la que el refresh anterior sigue sirviendo: dos pestañas (o la app y su extensión) refrescando a la
 * vez, o un cliente que no recibió la respuesta (502 durante un despliegue, red móvil que se cae, app suspendida) y
 * reintenta. Dentro de ella el refresh anterior devuelve el MISMO par que ya se emitió (ver `nextRefreshToken`).
 * Pasada la ventana, presentar el anterior sigue contando como reuso (posible robo) y revoca la sesión.
 */
export const ROTATION_GRACE_MS = 120_000;

export async function loadUser(db: Db, userId: string): Promise<UserDTO> {
  const { rows } = await db.query(
    `SELECT u.id, u.name, u.email, u.kind, u.primary_org_id, u.avatar_file_id, u.profile_phone, u.profile_company, u.profile_bio, om.title, om.area
       FROM users u LEFT JOIN organization_memberships om ON om.user_id = u.id AND om.org_id = u.primary_org_id
      WHERE u.id = $1 AND u.disabled_at IS NULL`,
    [userId],
  );
  const r = rows[0];
  if (!r) throw unauthorized();
  return { id: r.id, name: r.name, email: r.email, kind: r.kind, phone: r.profile_phone, company: r.profile_company, bio: r.profile_bio, title: r.title, area: r.area, primaryOrgId: r.primary_org_id, avatarUrl: r.avatar_file_id ? `/api/v1/avatars/${r.avatar_file_id}` : null };
}

export async function createSession(c: Tx, userId: string, device: DeviceInfo) {
  const refreshToken = randomToken(32);
  const { rows } = await c.query(
    `INSERT INTO sessions (user_id, device_id, device_name, platform, contract, refresh_hash, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(days => $7)) RETURNING id`,
    [userId, device.deviceId, device.name, device.platform, device.contract, sha256(refreshToken), config.refreshTtlDays],
  );
  return { sessionId: rows[0].id as string, refreshToken };
}

export async function result(c: Db, userId: string, sessionId: string, refreshToken: string): Promise<AuthResult> {
  const access = await signAccess(userId, sessionId);
  return { accessToken: access.token, accessExpiresAt: access.expiresAt, refreshToken, sessionId, user: await loadUser(c, userId) };
}

/**
 * Pausa de altas públicas (`SIGNUP_INVITE_ONLY=true`): solo nace una cuenta nueva si trae la invitación de una
 * empresa. Iniciar sesión con una cuenta existente (contraseña, Google, Microsoft, Apple) sigue funcionando.
 */
export function signupInviteOnly() {
  return /^(1|true|yes)$/i.test((process.env.SIGNUP_INVITE_ONLY ?? '').trim());
}
export function assertSignupAllowed(orgInviteToken?: string | null) {
  if (signupInviteOnly() && !orgInviteToken) {
    throw new ApiError(503, 'signup_paused', 'El registro está temporalmente suspendido. Pide a tu empresa que te invite a chaggu.');
  }
}

export interface DomainProof { provider: 'google' | 'microsoft'; tenant: string }

/**
 * Decide a qué empresa entra una persona nueva: la de su invitación, la que ya
 * verificó su dominio, o una empresa nueva. Con `proof` el dominio del correo lo
 * garantiza Google Workspace o Microsoft Entra; sin él (registro con contraseña)
 * nunca se entra sola a una empresa ajena.
 */
export async function placeNewUser(c: Tx, email: string, opts: { orgInviteToken?: string; orgName?: string; fallbackOrgName: string; proof?: DomainProof | null; /** Apple verifies an address, never control of its organization/domain. */ skipDomainPlacement?: boolean; /** Confirmó el correo con el enlace (registro con contraseña). */ emailProven?: boolean; /** Llega con el enlace vigente de un grupo compartido. */ groupLink?: boolean }) {
  assertSignupAllowed(opts.orgInviteToken);
  if (opts.orgInviteToken) {
    // Se une a una empresa existente: por enlace (token) o código; de un solo uso salvo `multi_use`, y puede exigir un correo.
    const code = normalizeInviteCode(opts.orgInviteToken);
    const { rows } = await c.query('SELECT * FROM org_invitations WHERE token_hash = $1 OR code_hash = $2 FOR UPDATE',
      [sha256(opts.orgInviteToken), code ? inviteCodeHash(code) : null]);
    const inv = rows[0];
    if (!inv) throw notFound('Invitación');
    if ((!inv.multi_use && inv.accepted_at) || inv.revoked_at || new Date(inv.expires_at) < new Date()) throw conflict('La invitación ya no es válida');
    if (inv.email && String(inv.email).toLowerCase() !== email) throw forbidden('Esta invitación es para otro correo');
    return { orgId: inv.org_id as string, role: inv.role as OrgRole, inviteId: inv.id as string, invite: inv, via: 'invite' as const };
  }
  const domain = emailDomain(email);
  const corporate = !opts.skipDomainPlacement && !isPublicDomain(domain);
  if (corporate) {
    const owner = await claimedBy(c, domain);
    if (owner) {
      // Con el enlace de un grupo y el correo garantizado (confirmado o por Google/Microsoft) entra a la empresa de su
      // dominio aunque esta pida invitación: el enlace es la invitación y su administrador la puede desactivar.
      if ((owner.joinPolicy === 'auto' || opts.groupLink) && (opts.proof || opts.emailProven)) return { orgId: owner.orgId, role: 'member' as OrgRole, inviteId: null, invite: null, via: 'domain' as const };
      throw new ApiError(409, 'domain_claimed', `${owner.orgName} ya está en chaggu con el dominio ${domain}. Pide a su administrador que te invite.`, { orgName: owner.orgName, domain });
    }
  }
  const name = (opts.orgName ?? opts.fallbackOrgName).trim().slice(0, 120);
  if (name.length < 2) throw badRequest('Falta el nombre de la empresa');
  const look = orgLook(name);
  const org = await c.query(
    'INSERT INTO organizations (name, mark, color_bg, color_fg, ms_tenant_id, google_hd) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [name, look.mark, look.bg, look.fg, opts.proof?.provider === 'microsoft' ? opts.proof.tenant : null, opts.proof?.provider === 'google' ? opts.proof.tenant : null],
  );
  const orgId: string = org.rows[0].id;
  if (corporate) {
    // Con prueba del proveedor el dominio queda confirmado; si no, pendiente del TXT.
    // SAVEPOINT: si otra empresa lo confirma a la vez, el índice único lo impide sin abortar la transacción.
    await c.query('SAVEPOINT claim_domain');
    try {
      await c.query(
        `INSERT INTO org_domains (org_id, domain, status, token, idp_provider, idp_tenant, verified_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [orgId, domain, opts.proof ? 'idp' : opts.emailProven ? 'email' : 'pending', randomToken(18), opts.proof?.provider ?? null, opts.proof?.tenant ?? null, opts.proof || opts.emailProven ? new Date() : null],
      );
      await c.query('RELEASE SAVEPOINT claim_domain');
    } catch (e: any) {
      if (e?.code !== '23505') throw e;
      throw new ApiError(409, 'domain_claimed', `Otra empresa acaba de registrar el dominio ${domain}. Pide a su administrador que te invite.`, { domain });
    }
  }
  return { orgId, role: 'owner' as OrgRole, inviteId: null, invite: null, via: 'created' as const };
}

/** Crea la persona dentro de la empresa elegida y avisa a los colegas si se unió a una existente. */
export async function insertUser(c: Tx, u: { email: string; name: string; passwordHash: string | null; title?: string | null; emailVerified: boolean },
  place: Awaited<ReturnType<typeof placeNewUser>>): Promise<string> {
  const r = await c.query(
    'INSERT INTO users (email, name, password_hash, primary_org_id, email_verified_at) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [u.email, u.name, u.passwordHash, place.orgId, u.emailVerified ? new Date() : null],
  );
  const userId: string = r.rows[0].id;
  await c.query('INSERT INTO organization_memberships (org_id, user_id, role, title) VALUES ($1,$2,$3,$4)', [place.orgId, userId, place.role, u.title ?? null]);
  if (place.invite) {
    await consumeOrgInvite(c, place.invite, userId);
    // Invitada desde un grupo: además de la empresa, entra al espacio y a esos grupos.
    await joinOrgInviteGroups(c, userId, place.invite);
  }
  if (place.via !== 'created') {
    // Los colegas ven a la persona nueva en su directorio.
    const mates = await c.query('SELECT user_id FROM organization_memberships WHERE org_id = $1', [place.orgId]);
    await enqueueOutbox(c, 'account.event', { userIds: mates.rows.map((m) => m.user_id), event: { type: 'scope.changed', reason: 'org.member_joined' } });
  }
  return userId;
}

export async function signup(input: SignupInput, lang?: string): Promise<AuthResult> {
  assertSignupAllowed(input.orgInviteToken);
  const passwordHash = await hashPassword(input.password);
  // Correo corporativo sin invitación: la cuenta nace al confirmar el correo (docs/REGISTRO.md).
  const domain = emailDomain(input.email);
  // Correo personal: hay que crear una empresa (o traer invitación). Con uno corporativo basta el dominio.
  if (!input.orgInviteToken && !input.orgName && isPublicDomain(domain)) throw new ApiError(400, 'bad_request', 'Falta el nombre de la empresa', [{ path: 'orgName', message: 'org_required' }]);
  const groupLink = !input.orgInviteToken && !!(await groupLinkToken(pool, input.next));
  if (!input.orgInviteToken && !isPublicDomain(domain) && mailEnabled()) await startSignupConfirmation(input, passwordHash, lang, groupLink);
  try {
    return await tx(async (c) => {
      const fallback = isPublicDomain(domain) ? '' : domain.split('.')[0]!.replace(/^./, (ch) => ch.toUpperCase());
      const place = await placeNewUser(c, input.email, { orgInviteToken: input.orgInviteToken, orgName: input.orgName, fallbackOrgName: fallback });
      const userId = await insertUser(c, { email: input.email, name: input.name, passwordHash, title: input.title, emailVerified: false }, place);
      const s = await createSession(c, userId, input.device);
      await audit(c, userId, place.inviteId ? 'auth.signup_joined_org' : 'auth.signup', { type: 'organization', id: place.orgId });
      return result(c, userId, s.sessionId, s.refreshToken);
    });
  } catch (e: any) {
    if (e?.code === '23505') throw conflict('Ya existe una cuenta con ese correo');
    throw e;
  }
}

// ---------- Registro con correo corporativo: confirmar el correo (docs/REGISTRO.md) ----------
const CONFIRM_TTL_HOURS = 48;
/** Correos de confirmación por dirección y hora (evita usar chaggu para llenar buzones ajenos). */
const CONFIRM_PER_HOUR = 5;

/**
 * Registro con contraseña y dominio corporativo: guarda la solicitud y manda el enlace. La cuenta todavía no
 * existe; siempre termina en 409 `email_confirm_sent` (las apps publicadas muestran el mensaje del servidor).
 */
async function startSignupConfirmation(input: SignupInput, passwordHash: string, lang?: string, groupLink = false): Promise<never> {
  const domain = emailDomain(input.email);
  const taken = await pool.query("SELECT 1 FROM users WHERE email = $1 AND kind = 'human'", [input.email]);
  if (taken.rowCount) throw conflict('Ya existe una cuenta con ese correo');
  const owner = await claimedBy(pool, domain);
  if (owner && owner.joinPolicy !== 'auto' && !groupLink) {
    throw new ApiError(409, 'domain_claimed', `${owner.orgName} ya está en chaggu con el dominio ${domain}. Pide a su administrador que te invite.`, { orgName: owner.orgName, domain });
  }
  const recent = await pool.query("SELECT count(*)::int AS n FROM signup_confirmations WHERE email = $1 AND created_at > now() - interval '1 hour'", [input.email]);
  if (recent.rows[0].n >= CONFIRM_PER_HOUR) throw new ApiError(429, 'too_many_requests', 'Ya te enviamos varios correos. Revisa tu bandeja (y el spam) o inténtalo en una hora.');
  const token = randomToken(24);
  await pool.query(
    `INSERT INTO signup_confirmations (email, name, password_hash, title, org_name, lang, token_hash, expires_at, next_path)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(hours => $8), $9)`,
    [input.email, input.name, passwordHash, input.title ?? null, input.orgName ?? null, lang ?? null, sha256(token), CONFIRM_TTL_HOURS, input.next ?? null],
  );
  const en = lang?.startsWith('en');
  const sent = await trySendMail(signupConfirmMail({
    lang: en ? 'en' : 'es', to: input.email, name: input.name, url: `${config.publicOrigin}/confirmar/${token}`,
    orgName: owner?.orgName ?? input.orgName ?? null, joining: !!owner,
  }));
  if (sent.status === 'failed') throw new ApiError(502, 'mail_failed', 'No pudimos enviarte el correo de confirmación. Inténtalo de nuevo en un momento.');
  const where = owner ? ` para unirte a ${owner.orgName}` : '';
  throw new ApiError(409, 'email_confirm_sent',
    `Te enviamos un correo a ${input.email}${where}. Ábrelo y toca «Confirmar» para entrar (revisa también el spam).`,
    { email: input.email, ...(owner ? { orgName: owner.orgName } : {}) });
}

async function confirmationRow(db: Db, token: string) {
  const gone = () => new ApiError(404, 'not_found', 'Este enlace de confirmación no existe. Revisa que lo copiaste completo.');
  if (!/^[A-Za-z0-9_-]{20,80}$/.test(token)) throw gone();
  const { rows } = await db.query('SELECT * FROM signup_confirmations WHERE token_hash = $1', [sha256(token)]);
  const r = rows[0];
  if (!r) throw gone();
  if (r.used_at) throw new ApiError(410, 'confirm_used', 'Este enlace ya se usó. Entra con tu correo y contraseña.');
  if (new Date(r.expires_at) < new Date()) throw new ApiError(410, 'confirm_expired', 'El enlace venció. Vuelve a crear la cuenta para recibir uno nuevo.');
  return r;
}

/** GET /auth/signup/confirm/:token: a qué empresa entra (o cuál crea) antes de tocar «Confirmar». */
export async function previewSignupConfirmation(token: string) {
  const r = await confirmationRow(pool, token);
  const owner = await claimedBy(pool, emailDomain(r.email));
  return { email: r.email as string, name: r.name as string, orgName: (owner?.orgName ?? r.org_name ?? null) as string | null, joining: !!owner };
}

/**
 * POST /auth/signup/confirm: el correo quedó probado. Se decide aquí, no al pedir el enlace: si entretanto otra
 * persona del dominio creó la empresa, esta se suma a ella en vez de crear una segunda.
 */
export async function confirmSignup(token: string, device: DeviceInfo): Promise<AuthResult> {
  let link: string | null = null;
  let newUserId = '';
  let out: AuthResult;
  try {
    out = await tx(async (c) => {
      const r = await confirmationRow(c, token);
      const used = await c.query('UPDATE signup_confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL', [r.id]);
      if (!used.rowCount) throw new ApiError(410, 'confirm_used', 'Este enlace ya se usó. Entra con tu correo y contraseña.');
      const domain = emailDomain(r.email);
      const fallback = domain.split('.')[0]!.replace(/^./, (ch: string) => ch.toUpperCase());
      link = await groupLinkToken(c, r.next_path);
      const place = await placeNewUser(c, r.email, { orgName: r.org_name ?? undefined, fallbackOrgName: fallback, emailProven: true, groupLink: !!link });
      const userId = await insertUser(c, { email: r.email, name: r.name, passwordHash: r.password_hash, title: r.title, emailVerified: true }, place);
      newUserId = userId;
      // Las demás solicitudes pendientes de ese correo ya no sirven.
      await c.query('UPDATE signup_confirmations SET used_at = now() WHERE email = $1 AND used_at IS NULL', [r.email]);
      const s = await createSession(c, userId, device);
      await audit(c, userId, place.via === 'created' ? 'auth.signup' : 'auth.signup_joined_org', { type: 'organization', id: place.orgId }, { via: place.via, confirmed: 'email' });
      return result(c, userId, s.sessionId, s.refreshToken);
    });
  } catch (e: any) {
    if (e?.code === '23505') throw conflict('Ya existe una cuenta con ese correo');
    throw e;
  }
  // Venía del enlace de un grupo: entra a ese grupo de una vez (si el enlace venció, queda en chaggu sin el grupo).
  if (link) {
    try {
      const a = await acceptInvitation(newUserId, link, {});
      const conv = a.conversationIds?.[0];
      if (conv) return { ...out, next: `/c/${conv}` };
    } catch { /* el enlace ya no sirve: la cuenta queda creada igual */ }
  }
  return out;
}

/**
 * Invitar a un colega a mi empresa. Dueños y administradores, como siempre; con `conversationIds`
 * (grupos donde participo) cualquier miembro puede invitar colegas como `member`: al aceptar entran a la
 * empresa y a esos grupos. `multiUse` = enlace y código para varias personas (sin correo).
 */
export async function createOrgInvitation(userId: string, orgId: string, input: z.infer<typeof CreateOrgInvitationInput>) {
  const conversationIds = [...new Set(input.conversationIds ?? [])];
  const inv = await tx(async (c) => {
    const { rows } = await c.query('SELECT role FROM organization_memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
    if (!rows[0]) throw notFound('Empresa');
    const admin = ['owner', 'admin'].includes(rows[0].role);
    if (!admin && (!conversationIds.length || input.role !== 'member')) throw forbidden('Solo quien administra la empresa puede invitar colegas');
    const workspaceId = conversationIds.length ? await checkOrgInviteGroups(c, userId, orgId, conversationIds, input.workspaceId) : null;
    if (input.workspaceId && !conversationIds.length) throw badRequest('Indica los grupos de ese espacio');
    if (input.multiUse && input.email) throw badRequest('Un enlace para varias personas no lleva correo');
    if (input.email) await prepareInvitationFor(c, 'org', orgId, input.email);
    const token = randomToken(24);
    // Sin correo es un enlace para compartir: también lleva un código corto para escribirlo en la app.
    const code = input.email ? null : randomInviteCode();
    const r = await c.query(
      `INSERT INTO org_invitations (token_hash, org_id, invited_by, email, role, expires_at, lang, workspace_id, conversation_ids, history, code_hash, multi_use)
       VALUES ($1,$2,$3,$4,$5, now() + make_interval(days => $6), $7, $8, $9, $10, $11, $12) RETURNING id, expires_at`,
      [sha256(token), orgId, userId, input.email ?? null, input.role, input.expiresInDays, input.lang ?? 'es', workspaceId, conversationIds, input.history ?? 'now',
        code ? inviteCodeHash(normalizeInviteCode(code)!) : null, Boolean(input.multiUse && !input.email)],
    );
    await audit(c, userId, 'org_invitation.created', { type: 'organization', id: orgId },
      { email: input.email ?? null, role: input.role, workspaceId, groups: conversationIds.length, multiUse: Boolean(input.multiUse) });
    return { id: r.rows[0].id as string, token, code, expiresAt: r.rows[0].expires_at as Date };
  });
  const mail = input.email ? await deliverInvitation('org', inv.id, inv.token) : null;
  return { ...inv, url: invitationUrl('org', inv.token), emailSent: mail?.status === 'sent', emailStatus: mail?.status ?? null };
}

export async function previewOrgInvitation(token: string) {
  const code = normalizeInviteCode(token);
  const { rows } = await pool.query(
    `SELECT i.email, i.expires_at, i.accepted_at, i.revoked_at, i.multi_use, i.conversation_ids, o.name AS org_name, u.name AS inviter
       FROM org_invitations i JOIN organizations o ON o.id = i.org_id JOIN users u ON u.id = i.invited_by WHERE i.token_hash = $1 OR i.code_hash = $2`,
    [sha256(token), code ? inviteCodeHash(code) : null],
  );
  const r = rows[0];
  if (!r) throw notFound('Invitación');
  return {
    orgName: r.org_name, invitedByName: r.inviter, email: r.email, expiresAt: new Date(r.expires_at).toISOString(),
    valid: (r.multi_use || !r.accepted_at) && !r.revoked_at && new Date(r.expires_at) > new Date(),
    groupNames: await orgInviteGroupNames(r.conversation_ids), multiUse: r.multi_use,
  };
}

export async function login(input: LoginInput): Promise<AuthResult> {
  const { rows } = await pool.query("SELECT id, password_hash FROM users WHERE email = $1 AND kind = 'human' AND disabled_at IS NULL", [input.email]);
  const ok = await verifyPassword(input.password, rows[0]?.password_hash ?? null);
  if (!ok || !rows[0]) throw unauthorized('Correo o contraseña incorrectos');
  const userId: string = rows[0].id;
  return tx(async (c) => {
    const s = await createSession(c, userId, input.device);
    await audit(c, userId, 'auth.login', { type: 'session', id: s.sessionId }, { platform: input.device.platform });
    return result(c, userId, s.sessionId, s.refreshToken);
  });
}

export async function refresh(refreshToken: string): Promise<AuthResult> {
  const h = sha256(refreshToken);
  return tx(async (c) => {
    const { rows } = await c.query(
      `SELECT id, user_id, refresh_hash, prev_refresh_hash, rotated_at, expires_at, revoked_at FROM sessions
        WHERE refresh_hash = $1 OR prev_refresh_hash = $1 FOR UPDATE`,
      [h],
    );
    const s = rows[0];
    if (!s || s.revoked_at || new Date(s.expires_at) < new Date()) throw unauthorized();
    // El sucesor es determinista: quien presenta el mismo refresh recibe siempre el mismo refresh nuevo.
    const next = nextRefreshToken(refreshToken);
    const isPrevious = Buffer.compare(s.refresh_hash, h) !== 0;
    if (isPrevious) {
      const graceOk = s.rotated_at && Date.now() - new Date(s.rotated_at).getTime() < ROTATION_GRACE_MS;
      if (!graceOk) {
        // Reuso de un refresh ya rotado fuera de la ventana: posible robo. Se revoca la sesión.
        await c.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [s.id]);
        await enqueueOutbox(c, 'session.revoke', { sessionId: s.id });
        await audit(c, s.user_id, 'auth.refresh_reuse', { type: 'session', id: s.id });
        // También al log (sin tokens): sin esto, un «se me cerró la sesión» no deja rastro fuera de la base.
        console.log(JSON.stringify({ evt: 'auth.refresh', result: 'reuse_revoked', sessionId: s.id, sinceRotationMs: s.rotated_at ? Date.now() - new Date(s.rotated_at).getTime() : null }));
        throw unauthorized();
      }
      // Dentro de la ventana: el refresh vigente es justo el que se derivó de este, así que se devuelve el mismo par
      // sin rotar otra vez. Antes se emitía un tercero y se pisaba el vigente: la pestaña (o la app) que había
      // refrescado primero quedaba con un refresh que ya no existía y su siguiente refresh daba 401 → «sesión cerrada».
      if (Buffer.compare(s.refresh_hash, sha256(next)) === 0) {
        await c.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [s.id]);
        await audit(c, s.user_id, 'auth.refresh_replay', { type: 'session', id: s.id });
        console.log(JSON.stringify({ evt: 'auth.refresh', result: 'grace_replay', sessionId: s.id }));
        return result(c, s.user_id, s.id, next);
      }
      // Sesiones rotadas antes de este cambio (sucesor aleatorio): no hay cómo repetir el par; se rota como antes.
    }
    await c.query(
      `UPDATE sessions SET prev_refresh_hash = $2, refresh_hash = $3, rotated_at = now(), last_seen_at = now(),
              expires_at = now() + make_interval(days => $4) WHERE id = $1`,
      [s.id, isPrevious ? s.prev_refresh_hash : s.refresh_hash, sha256(next), config.refreshTtlDays],
    );
    return result(c, s.user_id, s.id, next);
  });
}

export async function revokeSession(userId: string, sessionId: string) {
  await tx(async (c) => {
    const r = await c.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL', [sessionId, userId]);
    if (r.rowCount) {
      // Un dispositivo sin sesión no debe seguir recibiendo notificaciones.
      await c.query('DELETE FROM push_subscriptions WHERE session_id = $1', [sessionId]);
      await enqueueOutbox(c, 'session.revoke', { sessionId });
      await audit(c, userId, 'auth.session_revoked', { type: 'session', id: sessionId });
    }
  });
}

export async function listSessions(userId: string) {
  const { rows } = await pool.query(
    `SELECT id, device_name, platform, created_at, last_seen_at FROM sessions
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ id: r.id, deviceName: r.device_name, platform: r.platform, createdAt: r.created_at, lastSeenAt: r.last_seen_at }));
}

/** Comprobación barata usada por sockets: la sesión sigue viva. */
export async function sessionActive(sessionId: string): Promise<boolean> {
  const { rowCount } = await pool.query('SELECT 1 FROM sessions WHERE id = $1 AND revoked_at IS NULL AND expires_at > now()', [sessionId]);
  return (rowCount ?? 0) > 0;
}
