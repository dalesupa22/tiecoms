import type { z } from 'zod';
import { isSchoolDomain, mailTarget, sameMailbox, type AuthResult, type CreateOrgInvitationInput, type DeviceInfo, type LoginInput, type OrgRole, type SignupConfirmInput, type SignupInput, type UserDTO, type SignupConfirmPreviewDTO, type SignupOptionsDTO } from '@tiecoms/contracts';
import { config, signupMode, ssoNames } from '../config.ts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, badRequest, conflict, notFound, unauthorized } from '../errors.ts';
import { countKey, hashPassword, inviteCodeHash, maskEmail, matchesHash, nextRefreshToken, normalizeInviteCode, oneByOne, orgLook, randomInviteCode, randomToken, sha256, signAccess, verifyPassword } from '../security.ts';
import { askCompany, claimedBy, claimDomain, domainName, emailDomain, isPublicDomain, orgVerification, proveDomain, saysItOwns, type DomainOwner, type MailProof } from './domains.ts';
import { mailEnabled, signupConfirmMail, trySendMail } from '../mail.ts';
import { deliverInvitation, invitationUrl, prepareInvitationFor, spendInviteMails } from './invitations.ts';
import { acceptLink, acceptMailed, checkOrgInviteGroups, consumeOrgInvite, ensureMayInviteToOrg, fromCompany, groupLinkOf, invitedToChaggu, joinOrgInviteGroups, linkFacts, linkGroup, mailedTeams, orgInviteGroupNames, orgInviteStands, surelyTheirs, type Invited } from './workspaces.ts';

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

export const signupOptions = (): SignupOptionsDTO => ({ mode: signupMode(), mail: mailEnabled(), google: !!config.google.clientId, microsoft: !!config.microsoft.clientId });

/** En un celular el enlace de la invitación abre la app, y las publicadas no lo llevan hasta el registro: el que sirve es el del navegador. */
export const isPhone = (platform: string | null | undefined) => platform === 'ios' || platform === 'android';
const IN_BROWSER = 'opia el enlace que te mandaron y ábrelo en el navegador del celular para crear tu cuenta';
/**
 * Si quien llega puede abrir su cuenta. `invited`: con qué lo invitaron. `proof`: 'domain' = hoy quedó probado que el correo es suyo (Google
 * Workspace, Microsoft Entra o el enlace que le mandamos); 'address' = un proveedor lo verificó alguna vez, que no dice que siga en esa empresa.
 * Cuando no puede, el mensaje solo ofrece lo que de verdad le va a servir a esa persona.
 */
export async function assertSignupAllowed(db: Db | Tx, email: string, by: { orgInvite?: boolean; invited: Invited; proof: 'domain' | 'address' | null; next?: string | null; phone?: boolean }) {
  const mode = signupMode(), personal = isPublicDomain(emailDomain(email));
  // A ese correo lo invitó alguien, con nombre propio, y trae ese enlace.
  if (mode === 'open' || by.orgInvite || by.invited === 'mine') return;
  // Sin el enlace, que lo hayan invitado por correo vale si prueba que es suyo; el de una empresa, que hoy lo es.
  if (by.invited === 'mail' && (by.proof === 'domain' || (personal && by.proof))) return;
  // El enlace de un grupo pasa de mano en mano: con un correo personal entra a su nombre; con el de una empresa, prueba que es suyo.
  if (by.invited === 'link' && (personal || by.proof === 'domain')) return;
  // El de su empresa, probado, abre la puerta solo, llegue con el enlace que llegue: también con el que le reenvió un colega.
  if (mode === 'corporate' && !personal && by.proof === 'domain') return;
  const facts = by.invited === 'mail' ? null : await linkFacts(db, by.next), link = facts === 'dead' ? null : facts, no = (code: string, message: string, details?: Record<string, unknown>) => new ApiError(403, code, message, details);
  if (link?.email && !sameMailbox(link.email, email)) throw no('invite_other_email', `Esta invitación es para ${maskEmail(link.email)}. Crea tu cuenta con ese correo o pide que te inviten a este.`, { email: maskEmail(link.email), reason: 'other_email' });
  if (link && !link.company && personal) throw no('invite_needs_work_email', 'Este enlace lo hizo alguien a su nombre: para crear tu cuenta con él usa el correo de tu empresa. Con uno personal te tiene que invitar una empresa. Si ya tienes cuenta, entra con ella.');
  // El enlace que trae ya no abre nada: le sirve otro, no volver a abrir ese.
  const again = 'Esa invitación ya no sirve: pide otra a quien te la mandó.', dead = { reason: 'invite_dead' };
  if (facts === 'dead' && mode === 'invite') throw new ApiError(503, 'signup_paused', again, dead);
  if (facts === 'dead' && personal) throw no('work_email_needed', again, dead);
  const browser = by.phone ? { reason: 'open_in_browser' } : undefined;
  if (mode === 'invite' && !by.invited) throw new ApiError(503, 'signup_paused', `El registro está temporalmente suspendido. ${browser ? `¿Te invitaron? C${IN_BROWSER}. Si no, pide` : 'Pide'} a alguien que ya esté en chaggu que te invite.`, browser);
  if (personal) throw no('work_email_needed', browser ? `Para abrir tu cuenta usa el correo de tu empresa. ¿Te invitaron con este? C${IN_BROWSER}; después entras a la app con ese mismo correo.`
    : 'Para abrir tu cuenta usa el correo de tu empresa. Con Gmail, Hotmail u otro correo personal se entra por invitación de una empresa: abre el enlace que te mandaron y crea tu cuenta desde ahí.', browser);
  if (mailEnabled()) throw no('work_email_unproven', 'Esa cuenta no confirma que el correo sea de tu empresa. Crea tu cuenta con tu correo y una contraseña: te mandamos un enlace para confirmarlo.');
  // Mientras no salgan correos solo Google y Microsoft lo prueban. A quien invitaron no se le deja en la puerta: su propio enlace le sirve sin
  // probar nada, y el de una empresa para varios también le sirve con un correo personal.
  if (by.invited === 'mail') throw no('work_email_open_link', by.phone ? `C${IN_BROWSER} con este mismo correo; después entras a la app con él.` : 'Abre el enlace que te mandaron y crea tu cuenta con este mismo correo: con ese entras sin confirmar.', browser);
  const sso = ssoNames(), one = !sso.includes(' ');
  const how = by.proof ? 'Esa cuenta no confirma que el correo sea de tu empresa.' : !sso ? 'Por ahora chaggu no puede confirmar que ese correo sea de tu empresa.'
    : `Para entrar con el correo de tu empresa usa ${one ? `«Continuar con ${sso}»` : '«Continuar con Google» o «Continuar con Microsoft»'}: así se confirma que es tuyo.`;
  if (link?.company) throw no('work_email_or_personal', `${how} Con este enlace también puedes crear tu cuenta con un correo personal.`);
  throw by.proof || !sso ? no('work_email_ask', `${how} Pide a alguien que ya esté en chaggu que te invite.`)
    : no('work_email_sso', `${how} Si tu empresa no usa ${ssoNames('ni')}, pide a alguien que ya esté en chaggu que te invite.`, one ? { reason: 'sso_one', how: sso } : undefined);
}

export interface DomainProof { provider: 'google' | 'microsoft'; tenant: string }

/** Con qué llega una persona nueva. Con `proof` el dominio del correo lo garantiza Google Workspace o Microsoft Entra. */
export interface Arrival {
  orgInviteToken?: string;
  orgName?: string;
  /** Cómo se llama la persona: con un correo personal participa a su nombre. */
  personName: string;
  /** Nombre de la empresa si no escribió uno. */
  fallbackOrgName: string;
  proof?: DomainProof | null;
  /** Apple verifies an address, never control of its organization/domain. */
  skipDomainPlacement?: boolean;
  /** Confirmó el correo con el enlace (registro con contraseña). */
  emailProven?: boolean;
  /** Google o Apple verificaron ese correo alguna vez; no que siga en esa empresa. */
  addressVerified?: boolean;
  /** A dónde iba: si es el enlace de un grupo, es su invitación. */
  next?: string | null;
  /** Dijo que sí es de la empresa que ya tiene su dominio, o de la que lo invitó, cuando hay que preguntarlo. */
  join?: boolean;
  /** Crea la cuenta en la app de un celular. */
  phone?: boolean;
}
/** Escribir una empresa no la hace suya: quien no prueba el correo de una participa a su nombre, y lo que puso queda en su perfil. */
interface Place {
  orgId: string; role: OrgRole; inviteId: string | null; invite: any; via: 'invite' | 'domain' | 'created'; company: string | null;
  /** Probó su correo: si a él lo habían invitado y no trajo el enlace, queda adentro igual (`acceptMailed`). */
  mailed: boolean;
  /** Con qué probó hoy ese correo, para comprobar el dominio de su empresa. */
  proof: MailProof | null;
  /** La invitación al equipo de una empresa que no ha comprobado el dominio de su correo: entra a su nombre y se le pregunta en el inicio. */
  asks?: any;
  /** La empresa que la invitó y que, al confirmar, dijo que no es la suya. */
  refused?: string;
}

/**
 * `team`: el equipo que lo invitó por correo. `join`: la empresa de su dominio. Con `or` primero se le pregunta si es la suya, y si no lo es, a su
 * nombre o abre la suya. `own`: a su nombre (`asks`: y en el inicio se le pregunta por esa invitación). `claimed`: no entra.
 */
type Where = { to: 'team'; invite: any; or?: 'own' | 'create' } | { to: 'join'; owner: DomainOwner; role: OrgRole; or?: 'own' } | { to: 'own'; asks?: any } | { to: 'create' } | { to: 'claimed'; owner: DomainOwner };
/**
 * A dónde va quien llega sin el enlace de un equipo. Una sola regla para el correo que se le manda, la página que lo confirma y la cuenta: lo que
 * se le dice antes de confirmar es lo que pasa. Nadie entra solo a una empresa sin probar su correo, y donde el dominio solo se probó con otro
 * correo, tampoco sin decirlo: la lista de correos gratuitos nunca está completa, y a ese dominio lo podría tener cualquiera.
 */
async function whereTo(db: Db | Tx, email: string, by: { invited: Invited; proof: 'idp' | 'email' | null; addressVerified?: boolean; skipDomain?: boolean; next?: string | null }): Promise<Where> {
  const domain = emailDomain(email), personal = isPublicDomain(domain), school = isSchoolDomain(domain), open = signupMode() === 'open';
  const owner = personal || by.skipDomain ? null : await claimedBy(db, domain);
  const teams = !open && (by.proof || (personal && by.addressVerified)) ? await mailedTeams(db, email) : [], sure = surelyTheirs(teams, email, owner?.orgId);
  if (sure) return { to: 'team', invite: sure };
  // Apple verifica una dirección, no de qué empresa es.
  if (personal || by.skipDomain) return { to: open ? 'create' : 'own' };
  if (owner) {
    // Con el enlace de un grupo que hizo alguien de su empresa entra a ella aunque pida invitación: ese enlace lo es. Donde no queda nadie no hay a
    // quién pedirle: quien prueba el correo la recibe, menos en una universidad.
    const empty = !owner.people;
    if (by.proof && (empty ? open || !school : owner.joinPolicy === 'auto' || await groupLinkOf(db, by.next, owner.orgId))) {
      return { to: 'join', owner, role: empty ? 'owner' : 'member', ...(owner.status === 'email' && by.proof === 'email' ? { or: 'own' } : {}) };
    }
    // Lo invitaron a un grupo y no a su empresa, o es de una universidad que pide invitación: entra a su nombre.
    if (by.proof ? by.invited === 'link' || by.invited === 'mine' || (!open && (school || by.invited)) : !open && by.invited === 'mine') return { to: 'own' };
    return { to: 'claimed', owner };
  }
  // Un estudiante tiene el mismo dominio que un empleado: la universidad no nace con quien se registre, lo invite quien lo invite, sino al
  // comprobar su dominio por DNS. Y si otra empresa con gente dice que el dominio es suyo, antes de abrir una segunda se le pregunta si es la misma.
  const invite = teams[0], or = school ? !open : (by.proof || !open) && !!await saysItOwns(db, domain, { not: invite?.org_id });
  // Invitar a la gente de otra empresa no la vuelve de la mía: quien llega por su lado dice si esa es la suya, al confirmar o en el inicio.
  if (invite) return by.proof === 'email' ? { to: 'team', invite, or: or ? 'own' : 'create' } : { to: 'own', asks: invite };
  return { to: or ? 'own' : 'create' };
}
const claimed = (owner: DomainOwner, domain: string) => new ApiError(409, 'domain_claimed', `${owner.orgName} ya está en chaggu con el dominio ${domain}. Pide a su administrador que te invite.`, { orgName: owner.orgName, domain });

/** Todas las cuentas nacen aquí, venga la persona con contraseña, Google, Microsoft o Apple: por eso aquí se decide si puede. `lost`: un colega le ganó el dominio en ese instante. */
export async function placeNewUser(c: Tx, email: string, opts: Arrival, lost = false): Promise<Place> {
  const domain = emailDomain(email), personal = isPublicDomain(domain), open = signupMode() === 'open';
  const proof: MailProof | null = opts.proof ? { status: 'idp', ...opts.proof } : opts.emailProven ? { status: 'email' } : null;
  const joins = (inv: any, mailed: boolean): Place => ({ orgId: inv.org_id, role: inv.role, inviteId: inv.id, invite: inv, via: 'invite', company: null, mailed, proof });
  if (opts.orgInviteToken) {
    // Se une a una empresa existente: por enlace (token) o código; de un solo uso salvo `multi_use`, y puede exigir un correo.
    const code = normalizeInviteCode(opts.orgInviteToken);
    const { rows } = await c.query('SELECT * FROM org_invitations WHERE token_hash = $1 OR code_hash = $2 FOR UPDATE',
      [sha256(opts.orgInviteToken), code ? inviteCodeHash(code) : null]);
    const inv = rows[0];
    if (!inv) throw notFound('Invitación');
    if ((!inv.multi_use && inv.accepted_at) || inv.revoked_at || new Date(inv.expires_at) < new Date()) throw conflict('La invitación ya no es válida', { reason: 'invite_dead' });
    if (inv.email && !sameMailbox(inv.email, email)) throw new ApiError(403, 'invite_other_email', `Esta invitación es para ${maskEmail(inv.email)}. Crea tu cuenta con ese correo o pide que te inviten a este.`, { email: maskEmail(inv.email), reason: 'other_email' });
    if (!(await orgInviteStands(c, inv))) throw conflict('La invitación ya no es válida. Pide una nueva', { reason: 'invite_dead' });
    // Quien entró con un correo personal no le abre la puerta a otro: sin esto bastaría un enlace para que entrara cualquiera.
    await assertSignupAllowed(c, email, { orgInvite: !personal || await fromCompany(c, inv.invited_by), invited: null, proof: null, phone: opts.phone });
    return joins(inv, false);
  }
  const invited = await invitedToChaggu(c, email, opts.next), address = !!opts.addressVerified;
  await assertSignupAllowed(c, email, { invited, proof: proof ? 'domain' : address ? 'address' : null, next: opts.next, phone: opts.phone });
  const mailed = !open && (!!proof || (personal && address));
  const where = await whereTo(c, email, { invited, proof: proof?.status ?? null, addressVerified: address, skipDomain: opts.skipDomainPlacement, next: opts.next });
  if (where.to === 'claimed') throw claimed(where.owner, domain);
  const or = 'or' in where ? where.or : undefined, yes = !or || opts.join;
  // Por esta no le preguntaron, porque cuando abrió la página no estaba: que la vuelva a cargar y escoja.
  if (lost && or) throw new ApiError(409, 'confirm_choose', 'Alguien acaba de abrir una empresa en chaggu con ese mismo dominio. Vuelve a cargar esta página y escoge si es la tuya.', { domain });
  if (where.to === 'team' && yes) return joins(where.invite, true);
  if (where.to === 'join' && yes) return { orgId: where.owner.orgId, role: where.role, inviteId: null, invite: null, via: 'domain', company: null, mailed, proof };
  const solo = (or ?? where.to) !== 'create', corporate = !opts.skipDomainPlacement && !personal;
  let name = (solo ? opts.personName : opts.orgName ?? opts.fallbackOrgName).trim().slice(0, 120);
  if (name.length < 2 && solo) name = email.split('@')[0]!.padEnd(2, '·');
  if (name.length < 2) throw badRequest('Falta el nombre de la empresa');
  const look = orgLook(name);
  // Al equipo de una universidad se entra invitado, hasta que quien administra diga otra cosa.
  const org = await c.query(
    'INSERT INTO organizations (name, mark, color_bg, color_fg, ms_tenant_id, google_hd, join_policy, solo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id',
    [name, look.mark, look.bg, look.fg, !solo && opts.proof?.provider === 'microsoft' ? opts.proof.tenant : null, !solo && opts.proof?.provider === 'google' ? opts.proof.tenant : null,
      corporate && isSchoolDomain(domain) ? 'invite' : 'auto', solo],
  );
  const orgId: string = org.rows[0].id;
  if (corporate && !solo) {
    // Con prueba el dominio queda confirmado; si no, pendiente del TXT.
    if (!proof) await c.query("INSERT INTO org_domains (org_id, domain, status, token) VALUES ($1,$2,'pending',$3)", [orgId, domain, randomToken(18)]);
    else if (!(await claimDomain(c, orgId, domain, proof, null))) {
      if (lost) throw conflict('Otra persona acaba de abrir esa empresa. Inténtalo de nuevo.');
      // Un colega la abrió en este mismo instante: se decide otra vez, ya con esa empresa.
      await c.query('DELETE FROM organizations WHERE id = $1', [orgId]);
      return placeNewUser(c, email, opts, true);
    }
  }
  return { orgId, role: 'owner', inviteId: null, invite: null, via: 'created', company: solo ? opts.orgName ?? null : null, mailed, proof,
    ...(where.to === 'own' ? { asks: where.asks } : where.to === 'team' ? { refused: where.invite.org_id } : {}) };
}

/** Crea la persona dentro de la empresa elegida y avisa a los colegas si se unió a una existente. */
export async function insertUser(c: Tx, u: { email: string; name: string; passwordHash: string | null; title?: string | null; emailVerified: boolean },
  place: Place): Promise<string> {
  const r = await c.query(
    'INSERT INTO users (email, name, password_hash, primary_org_id, email_verified_at, profile_company) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [u.email, u.name, u.passwordHash, place.orgId, u.emailVerified ? new Date() : null, place.company],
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
  // Con quien la abrió nació el dominio de la empresa: es quien lo puede comprobar con su correo (proveDomain).
  } else await c.query('UPDATE org_domains SET created_by = $2 WHERE org_id = $1 AND created_by IS NULL', [place.orgId, userId]);
  if (place.asks && place.proof) await askCompany(c, userId, { orgId: place.asks.org_id, domain: emailDomain(u.email), proof: place.proof, inviteId: place.asks.id });
  await proveDomain(c, userId, u.email, place.proof, place.refused);
  return userId;
}

/** Con su motivo: sin él, en inglés solo se leía «ya existe o ya no es válido». */
const emailTaken = () => conflict('Ya existe una cuenta con ese correo', { reason: 'email_taken' });

export async function signup(input: SignupInput, lang?: string, ip?: string): Promise<AuthResult> {
  const domain = emailDomain(input.email), personal = isPublicDomain(domain);
  const invited = input.orgInviteToken ? null : await invitedToChaggu(pool, input.email, input.next);
  // Se prueban con un enlace el correo de una empresa y el personal de alguien a quien invitaron pero llega sin su enlace (las apps no lo mandaban):
  // la cuenta nace al confirmarlo (docs/REGISTRO.md).
  const confirm = !input.orgInviteToken && mailEnabled() && (!personal || invited === 'mail');
  // Quien no puede lo sabe antes de que se mande nada; quien ya tiene cuenta, que ya la tiene. En pausa se dice eso y nada más: si no, el
  // formulario serviría para averiguar quién tiene cuenta.
  const phone = isPhone(input.device.platform);
  try { await assertSignupAllowed(pool, input.email, { orgInvite: !!input.orgInviteToken, invited, proof: confirm ? 'domain' : null, next: input.next, phone }); } catch (e) {
    if (e instanceof ApiError && e.code === 'signup_paused') throw e;
    const taken = await pool.query("SELECT 1 FROM users WHERE email = $1 AND kind = 'human'", [input.email]);
    throw taken.rowCount ? emailTaken() : e;
  }
  const passwordHash = await hashPassword(input.password);
  // Correo personal sin invitación (solo en desarrollo): hay que crear una empresa. Con uno corporativo basta el dominio.
  if (!input.orgInviteToken && !invited && !input.orgName && personal) throw new ApiError(400, 'bad_request', 'Falta el nombre de la empresa', [{ path: 'orgName', message: 'org_required' }]);
  if (confirm) await startSignupConfirmation(input, passwordHash, lang, invited, ip);
  try {
    return await tx(async (c) => {
      const place = await placeNewUser(c, input.email, { orgInviteToken: input.orgInviteToken, orgName: input.orgName, personName: input.name, fallbackOrgName: personal ? input.name : domainName(domain), next: input.next, phone });
      const userId = await insertUser(c, { email: input.email, name: input.name, passwordHash, title: input.title, emailVerified: false }, place);
      const s = await createSession(c, userId, input.device);
      await audit(c, userId, place.inviteId ? 'auth.signup_joined_org' : 'auth.signup', { type: 'organization', id: place.orgId });
      return result(c, userId, s.sessionId, s.refreshToken);
    });
  } catch (e: any) {
    if (e?.code === '23505') throw emailTaken();
    throw e;
  }
}

// ---------- Registro con correo corporativo: confirmar el correo (docs/REGISTRO.md) ----------
const CONFIRM_TTL_HOURS = 48;
/** Correos de confirmación por hora a un mismo buzón y desde una misma conexión: chaggu no es para llenar buzones ajenos. Una oficina entera se registra desde la misma. */
const CONFIRM_PER_HOUR = 5, CONFIRM_PER_IP = 100;

/**
 * Registro con contraseña y dominio corporativo: guarda la solicitud y manda el enlace. La cuenta todavía no
 * existe; siempre termina en 409 `email_confirm_sent` (las apps publicadas muestran el mensaje del servidor).
 */
async function startSignupConfirmation(input: SignupInput, passwordHash: string, lang: string | undefined, invited: Invited, ip?: string): Promise<never> {
  const domain = emailDomain(input.email);
  const taken = await pool.query("SELECT 1 FROM users WHERE email = $1 AND kind = 'human'", [input.email]);
  if (taken.rowCount) throw emailTaken();
  const where = await whereTo(pool, input.email, { invited, proof: 'email', next: input.next });
  if (where.to === 'claimed') throw claimed(where.owner, domain);
  // Este correo lo puede pedir cualquiera para el buzón que quiera: aquí solo se nombra la empresa que ya comprobó ese dominio, y a nadie se le dice quién más lo invitó.
  const orgName = where.to === 'join' && !where.or ? where.owner.orgName : null, asks = where.to === 'join' && where.or ? { orgName: where.owner.orgName, domain } : null;
  const team = where.to === 'team' ? where : null, known = team && !team.or && (await orgVerification(pool, [team.invite.org_id])).get(team.invite.org_id)?.mail ? team.invite.org_name as string : null;
  const token = randomToken(24), mail = countKey('signup:mail', mailTarget(input.email)), from = ip ? countKey('signup:ip', ip) : null;
  await tx(async (c) => {
    await oneByOne(c, from ? [mail, from] : [mail]);
    const { rows: [n] } = await c.query(
      `SELECT count(*) FILTER (WHERE mail_key = $1)::int AS mail, count(*) FILTER (WHERE ip_key = $2)::int AS ip
         FROM signup_confirmations WHERE created_at > now() - interval '1 hour' AND (mail_key = $1 OR ip_key = $2)`, [mail, from]);
    if (n.mail >= CONFIRM_PER_HOUR) throw new ApiError(429, 'too_many_requests', 'Ya te enviamos varios correos. Revisa tu bandeja (y el spam) o inténtalo en una hora.');
    if (n.ip >= CONFIRM_PER_IP) throw new ApiError(429, 'signup_limit', 'Van muchas cuentas nuevas desde esta conexión. Espera una hora y vuelve a intentarlo.');
    await c.query(
      `INSERT INTO signup_confirmations (email, name, password_hash, title, org_name, lang, token_hash, expires_at, next_path, browser_hash, mail_key, ip_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(hours => $8), $9, $10, $11, $12)`,
      [input.email, input.name, passwordHash, input.title ?? null, input.orgName ?? null, lang ?? null, sha256(token), CONFIRM_TTL_HOURS, input.next ?? null,
        input.confirmKey ? sha256(input.confirmKey) : null, mail, from]);
  });
  const en = lang?.startsWith('en');
  const sent = await trySendMail(signupConfirmMail({
    lang: en ? 'en' : 'es', to: input.email, name: input.name, url: `${config.publicOrigin}/confirmar/${token}`,
    orgName: orgName ?? known, invited: !!team && !known, company: where.to === 'create', asks: asks && domain,
  }));
  if (sent.status === 'failed') throw new ApiError(502, 'mail_failed', 'No pudimos enviarte el correo de confirmación. Inténtalo de nuevo en un momento.');
  throw new ApiError(409, 'email_confirm_sent', asks
    ? `Te enviamos un correo a ${input.email}. Ábrelo y confirma: ahí escoges si entras con ${asks.orgName} o a tu nombre (revisa también el spam).`
    : `Te enviamos un correo a ${input.email}${orgName ? ` para unirte a ${orgName}` : ''}. Ábrelo y toca «Confirmar» para entrar (revisa también el spam).`,
    { email: input.email, ...(orgName ? { orgName } : {}), ...(asks ? { join: asks } : {}) });
}

async function confirmationRow(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) throw new ApiError(404, 'not_found', 'Este enlace está incompleto. Cópialo otra vez del correo que te mandamos.', { reason: 'confirm_cut' });
  const { rows } = await db.query('SELECT * FROM signup_confirmations WHERE token_hash = $1', [sha256(token)]);
  const r = rows[0];
  // Al mes de vencer se borra (sso.ts), también el de quien ya confirmó: lo primero que le sirve es entrar.
  if (!r) throw new ApiError(404, 'not_found', 'Este enlace ya no sirve. Si ya tienes cuenta, entra con tu correo; si no, créala otra vez para recibir uno nuevo.', { reason: 'confirm_gone' });
  if (r.used_at) throw new ApiError(410, 'confirm_used', 'Este enlace ya se usó. Entra con tu correo y contraseña.');
  if (new Date(r.expires_at) < new Date()) throw new ApiError(410, 'confirm_expired', 'El enlace venció. Vuelve a crear la cuenta para recibir uno nuevo.');
  return r;
}

/** GET /auth/signup/confirm/:token: a qué empresa entra (o cuál crea, o entre qué escoge) antes de tocar «Confirmar». */
export async function previewSignupConfirmation(token: string): Promise<SignupConfirmPreviewDTO> {
  const r = await confirmationRow(pool, token), domain = emailDomain(r.email);
  const [where, group] = await Promise.all([
    invitedToChaggu(pool, r.email, r.next_path).then((invited) => whereTo(pool, r.email, { invited, proof: 'email', next: r.next_path })), linkGroup(r.next_path)]);
  if (where.to === 'claimed') throw claimed(where.owner, domain);
  const or = 'or' in where ? where.or : undefined, org: string | null = where.to === 'team' ? where.invite.org_name : where.to === 'join' ? where.owner.orgName : null;
  // Del equipo que lo invitó se dice con qué dominio se comprobó, o que no lo ha hecho.
  const firm = where.to === 'team' ? { orgDomain: (await orgVerification(pool, [where.invite.org_id])).get(where.invite.org_id)?.mail ?? null } : {};
  // Quien entra a su nombre no crea la empresa que haya escrito.
  const opens = (or ?? where.to) === 'create' ? r.org_name ?? domainName(domain) : null;
  return { email: r.email, name: r.name, orgName: or ? opens : org ?? opens, joining: !or && !!org, ...(or ? {} : firm), ...(group ? { group } : {}),
    ...(or && org ? { join: { orgName: org, domain, ...(where.to === 'team' ? { invited: true as const, ...firm } : {}) } } : {}) };
}

/**
 * POST /auth/signup/confirm: el correo quedó probado. Se decide aquí, no al pedir el enlace: si entretanto otra
 * persona del dominio creó la empresa, esta se suma a ella en vez de crear una segunda. `join`: dijo que sí es la suya, cuando había que decirlo.
 * La contraseña que escribió quien pidió la cuenta solo vale en el navegador donde la pidió (`key`): el correo de otro lo puede escribir cualquiera.
 * Desde otro lado, quien abre el enlace pone la suya (`password`).
 */
export async function confirmSignup({ token, device, join, key, password }: z.infer<typeof SignupConfirmInput>): Promise<AuthResult> {
  const own = password ? await hashPassword(password) : null;
  let next: string | null = null, mailed = false;
  let newUserId = '';
  let out: AuthResult;
  try {
    out = await tx(async (c) => {
      const r = await confirmationRow(c, token);
      if (!own && !matchesHash(key, r.browser_hash)) throw new ApiError(409, 'password_needed', 'Escribe la contraseña con la que quieres entrar. Si no ves dónde, vuelve a cargar esta página.');
      const used = await c.query('UPDATE signup_confirmations SET used_at = now() WHERE id = $1 AND used_at IS NULL', [r.id]);
      if (!used.rowCount) throw new ApiError(410, 'confirm_used', 'Este enlace ya se usó. Entra con tu correo y contraseña.');
      const domain = emailDomain(r.email);
      next = r.next_path;
      const place = await placeNewUser(c, r.email, { orgName: r.org_name ?? undefined, personName: r.name, fallbackOrgName: isPublicDomain(domain) ? r.name : domainName(domain), emailProven: true, next: r.next_path, join });
      const userId = await insertUser(c, { email: r.email, name: r.name, passwordHash: own ?? r.password_hash, title: r.title, emailVerified: true }, place);
      newUserId = userId; mailed = place.mailed;
      // Las demás solicitudes pendientes de ese correo ya no sirven.
      await c.query('UPDATE signup_confirmations SET used_at = now() WHERE email = $1 AND used_at IS NULL', [r.email]);
      const s = await createSession(c, userId, device);
      await audit(c, userId, place.via === 'created' ? 'auth.signup' : 'auth.signup_joined_org', { type: 'organization', id: place.orgId }, { via: place.via, confirmed: 'email' });
      return result(c, userId, s.sessionId, s.refreshToken);
    });
  } catch (e: any) {
    if (e?.code === '23505') throw emailTaken();
    throw e;
  }
  // Venía del enlace de un grupo, o a su correo lo invitaron a uno: entra de una vez (si ya no sirve, queda en chaggu sin el grupo).
  const linked = await acceptLink(newUserId, next), other = mailed ? await acceptMailed(newUserId) : null, conv = linked ?? other;
  return conv ? { ...out, next: `/c/${conv}` } : out;
}

/**
 * Invitar a un colega a mi empresa. Dueños y administradores, como siempre; con `conversationIds`
 * (grupos donde participo) cualquier miembro puede invitar colegas como `member`: al aceptar entran a la
 * empresa y a esos grupos. `multiUse` = enlace y código para varias personas (sin correo).
 */
export async function createOrgInvitation(userId: string, orgId: string, input: z.infer<typeof CreateOrgInvitationInput>) {
  const conversationIds = [...new Set(input.conversationIds ?? [])];
  const inv = await tx(async (c) => {
    await ensureMayInviteToOrg(c, userId, orgId, input.role, conversationIds.length);
    const workspaceId = conversationIds.length ? await checkOrgInviteGroups(c, userId, orgId, conversationIds, input.workspaceId) : null;
    if (input.workspaceId && !conversationIds.length) throw badRequest('Indica los grupos de ese espacio');
    if (input.multiUse && input.email) throw badRequest('Un enlace para varias personas no lleva correo');
    if (input.email) await prepareInvitationFor(c, 'org', orgId, input.email);
    if (input.email) await spendInviteMails(c, userId, [input.email]);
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
    `SELECT i.org_id, i.role, i.email, i.expires_at, i.accepted_at, i.revoked_at, i.multi_use, i.invited_by, i.conversation_ids, o.name AS org_name, u.name AS inviter
       FROM org_invitations i JOIN organizations o ON o.id = i.org_id JOIN users u ON u.id = i.invited_by WHERE i.token_hash = $1 OR i.code_hash = $2`,
    [sha256(token), code ? inviteCodeHash(code) : null],
  );
  const r = rows[0];
  if (!r) throw notFound('Invitación');
  const [stands, groupNames, firm] = await Promise.all([orgInviteStands(pool, r), orgInviteGroupNames(r.invited_by, r.conversation_ids), orgVerification(pool, [r.org_id])]);
  return {
    orgName: r.org_name, invitedByName: r.inviter, email: r.email, expiresAt: new Date(r.expires_at).toISOString(),
    valid: (r.multi_use || !r.accepted_at) && !r.revoked_at && new Date(r.expires_at) > new Date() && stands,
    groupNames, multiUse: r.multi_use, orgDomain: firm.get(r.org_id)?.mail ?? null,
  };
}

export async function login(input: LoginInput): Promise<AuthResult> {
  const { rows } = await pool.query("SELECT id, password_hash FROM users WHERE email = $1 AND kind = 'human' AND disabled_at IS NULL", [input.email]);
  const ok = await verifyPassword(input.password, rows[0]?.password_hash ?? null);
  // Siempre igual, exista o no la cuenta: decir más serviría para averiguar quién la tiene.
  if (!ok || !rows[0]) throw new ApiError(401, 'unauthorized', `Correo o contraseña incorrectos.${ssoNames() && ` Si entraste con ${ssoNames()}, usa ese botón.`}`, ssoNames() ? { reason: 'wrong_login', how: ssoNames('/').replaceAll(' ', '') } : undefined);
  const userId: string = rows[0].id;
  return tx(async (c) => {
    const s = await createSession(c, userId, input.device);
    await audit(c, userId, 'auth.login', { type: 'session', id: s.sessionId }, { platform: input.device.platform });
    return result(c, userId, s.sessionId, s.refreshToken);
  });
}

export async function refresh(refreshToken: string): Promise<AuthResult> {
  const h = sha256(refreshToken);
  const out = await tx(async (c) => {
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
        // Reuso de un refresh ya rotado fuera de la ventana: posible robo. Se revoca la sesión, y el 401 se contesta después de guardar:
        // un error aquí adentro deshacía también el cierre, y quien tuviera la llave vigente seguía adentro.
        await c.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [s.id]);
        await c.query('DELETE FROM push_subscriptions WHERE session_id = $1', [s.id]);
        await enqueueOutbox(c, 'session.revoke', { sessionId: s.id });
        await audit(c, s.user_id, 'auth.refresh_reuse', { type: 'session', id: s.id });
        // También al log (sin tokens): sin esto, un «se me cerró la sesión» no deja rastro fuera de la base.
        console.log(JSON.stringify({ evt: 'auth.refresh', result: 'reuse_revoked', sessionId: s.id, sinceRotationMs: s.rotated_at ? Date.now() - new Date(s.rotated_at).getTime() : null }));
        return null;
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
  if (!out) throw unauthorized();
  return out;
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
