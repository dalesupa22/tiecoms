/**
 * Inicio de sesión con Google y Microsoft (OIDC, código de autorización + PKCE).
 *
 * El servidor es el único que habla con el proveedor y guarda sus secretos; los
 * clientes (web, iOS, Android, escritorio) solo abren /start en el navegador del
 * sistema, reciben un código de un solo uso y lo canjean con su propio PKCE.
 */
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import { isGmail, Platform, type AuthResult, type SsoExchangeInput, type SsoProvider } from '@tiecoms/contracts';
import { config, signupMode } from '../config.ts';
import { audit, pool, tx } from '../db.ts';
import { acceptMailed } from './workspaces.ts';
import { ApiError, badRequest, unauthorized } from '../errors.ts';
import { mailEnabled } from '../mail.ts';
import { randomToken, sha256 } from '../security.ts';
import { createSession, insertUser, isPhone, placeNewUser, result, type DomainProof } from './auth.ts';
import { domainName, emailDomain, isPublicDomain, proveDomain, type MailProof } from './domains.ts';
import { takeBack } from './password.ts';

const FLOW_TTL_MIN = 10;
const CODE_TTL_SEC = 60;
/** Tenant de las cuentas personales de Microsoft (outlook.com, hotmail…). Solo aceptamos cuentas de empresa. */
const MS_CONSUMER_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';

export interface ExternalIdentity {
  provider: SsoProvider;
  subject: string;
  tenant: string | null;
  email: string;
  /** El proveedor garantiza que la persona controla ese correo. */
  emailVerified: boolean;
  /** El proveedor garantiza además que el dominio del correo es de su organización. */
  domainProof: DomainProof | null;
  name: string;
}

interface ProviderDef {
  authorizeUrl: string;
  scope: string;
  extraParams?: Record<string, string>;
  configured(): boolean;
  clientId(): string;
  jwks: JWTVerifyGetKey;
  /** Cambia el código del proveedor por el id_token. Reemplazable en pruebas. */
  exchange(code: string, verifier: string, redirectUri: string): Promise<string>;
  identity(p: JWTPayload): ExternalIdentity;
}

async function tokenRequest(url: string, form: Record<string, string>): Promise<string> {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || typeof json.id_token !== 'string') throw new ApiError(502, 'sso_token_failed', 'El proveedor no confirmó el inicio de sesión');
  return json.id_token;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const truthy = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true';

export const providers: Record<SsoProvider, ProviderDef> = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    scope: 'openid email profile',
    extraParams: { prompt: 'select_account' },
    configured: () => !!(config.google.clientId && config.google.clientSecret),
    clientId: () => config.google.clientId,
    jwks: createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs')),
    exchange: (code, verifier, redirectUri) => tokenRequest('https://oauth2.googleapis.com/token', {
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri,
      client_id: config.google.clientId, client_secret: config.google.clientSecret,
    }),
    identity(p) {
      if (p.iss !== 'https://accounts.google.com' && p.iss !== 'accounts.google.com') throw unauthorized('Emisor inesperado');
      const email = str(p.email)?.toLowerCase();
      if (!p.sub || !email) throw new ApiError(400, 'sso_no_email', 'Google no entregó un correo para esta cuenta');
      const verified = truthy(p.email_verified);
      const hd = str(p.hd)?.toLowerCase() ?? null;
      return {
        provider: 'google', subject: p.sub, tenant: hd, email, emailVerified: verified,
        // hd solo existe en cuentas de Google Workspace: la organización administra ese dominio.
        domainProof: verified && hd && emailDomain(email) === hd ? { provider: 'google', tenant: hd } : null,
        name: str(p.name) ?? email.split('@')[0]!,
      };
    },
  },
  microsoft: {
    // /organizations: solo cuentas de trabajo o escuela, de cualquier empresa.
    authorizeUrl: 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize',
    scope: 'openid email profile',
    extraParams: { prompt: 'select_account' },
    configured: () => !!(config.microsoft.clientId && config.microsoft.clientSecret),
    clientId: () => config.microsoft.clientId,
    jwks: createRemoteJWKSet(new URL('https://login.microsoftonline.com/common/discovery/v2.0/keys')),
    exchange: (code, verifier, redirectUri) => tokenRequest('https://login.microsoftonline.com/organizations/oauth2/v2.0/token', {
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirectUri, scope: 'openid email profile',
      client_id: config.microsoft.clientId, client_secret: config.microsoft.clientSecret,
    }),
    identity(p) {
      const tid = str(p.tid);
      const oid = str(p.oid);
      // Multi-tenant: el emisor debe corresponder al tenant del propio token.
      if (!tid || !oid || p.iss !== `https://login.microsoftonline.com/${tid}/v2.0`) throw unauthorized('Emisor inesperado');
      if (tid === MS_CONSUMER_TENANT) throw new ApiError(400, 'sso_personal_account', 'Usa tu cuenta de Microsoft de trabajo; las cuentas personales no están habilitadas');
      // `email` solo es confiable con xms_edov (el dueño del dominio lo verificó en Entra). Sin él, el correo
      // lo puede escribir cualquiera en su tenant (ataque «nOAuth»), así que no sirve para vincular ni reclamar.
      const email = (str(p.email) ?? (str(p.preferred_username)?.includes('@') ? str(p.preferred_username) : null))?.toLowerCase();
      if (!email) throw new ApiError(400, 'sso_no_email', 'Microsoft no entregó un correo para esta cuenta');
      const verified = !!str(p.email) && truthy(p.xms_edov);
      return {
        provider: 'microsoft', subject: `${tid}:${oid}`, tenant: tid, email, emailVerified: verified,
        domainProof: verified ? { provider: 'microsoft', tenant: tid } : null,
        name: str(p.name) ?? email.split('@')[0]!,
      };
    },
  },
};

const StartQuery = z.object({
  platform: Platform.exclude(['agent']).default('web'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  org: z.string().min(16).max(200).optional(),
  org_name: z.string().trim().min(2).max(120).optional(),
  // MCP OAuth continues through /autorizar-ia with state, redirect_uri and PKCE in the query.
  next: z.string().max(4096).regex(/^\/(?!\/)[^\s\\]*$/).optional(),
  device_id: z.string().max(64).optional(),
  /** Apps nuevas: 'chaggu' (chaggu://auth/callback). Sin valor: config.nativeRedirect (apps anteriores). */
  redirect_scheme: z.enum(['chaggu', 'tiecoms']).optional(),
});

const redirectUri = (p: SsoProvider) => `${config.apiPublicOrigin}/api/v1/auth/${p}/callback`;
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');

function clientTarget(platform: string, params: Record<string, string>, scheme?: string | null) {
  const base = platform === 'web' ? `${config.publicOrigin}/auth/sso` : scheme ? `${scheme}://auth/callback` : config.nativeRedirect;
  return `${base}?${new URLSearchParams(params)}`;
}

/** Una oficina o un salón entran a la vez y salen por la misma IP. A quien se pasa del tope se le devuelve a la pantalla de entrada, no un texto técnico en una página en blanco. */
export function tooMany(query: unknown): string {
  const q = z.object({ platform: Platform.exclude(['agent']).catch('web'), redirect_scheme: z.enum(['chaggu', 'tiecoms']).optional().catch(undefined) }).parse(query ?? {});
  return clientTarget(q.platform, { error: 'rate_limited', message: 'Hay muchos intentos desde esta conexión. Espera un minuto y vuelve a tocar el botón.' }, q.redirect_scheme);
}

export function parseProvider(p: string): SsoProvider {
  if (p !== 'google' && p !== 'microsoft') throw badRequest('Proveedor desconocido');
  return p;
}

/** Paso 1: guarda el vuelo y devuelve la URL del proveedor más el `state` para la cookie del navegador. */
export async function start(provider: SsoProvider, query: unknown): Promise<{ url: string; state: string }> {
  const q = StartQuery.parse(query);
  const def = providers[provider];
  if (!def.configured()) throw new ApiError(503, 'sso_unavailable', 'Este inicio de sesión aún no está disponible');
  const state = randomToken(32);
  const nonce = randomToken(16);
  const verifier = randomToken(48);
  await pool.query(
    `INSERT INTO sso_flows (state_hash, provider, nonce, idp_verifier, client_challenge, platform, org_invite_token, org_name, next_path, native_scheme, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() + make_interval(mins => $11))`,
    [sha256(state), provider, nonce, verifier, q.code_challenge, q.platform, q.org ?? null, q.org_name ?? null, q.next ?? null, q.redirect_scheme ?? null, FLOW_TTL_MIN],
  );
  const params = new URLSearchParams({
    client_id: def.clientId(), response_type: 'code', redirect_uri: redirectUri(provider), scope: def.scope,
    state, nonce, code_challenge: s256(verifier), code_challenge_method: 'S256', ...def.extraParams,
  });
  return { url: `${def.authorizeUrl}?${params}`, state };
}

/** Paso 2: el proveedor vuelve aquí. Siempre responde con una redirección hacia el cliente. */
export async function callback(provider: SsoProvider, query: Record<string, string | undefined>, stateCookie: string | undefined): Promise<string> {
  const state = query.state ?? '';
  const { rows } = await pool.query('DELETE FROM sso_flows WHERE state_hash = $1 AND provider = $2 RETURNING *', [sha256(state), provider]);
  const flow = rows[0];
  if (!flow) return clientTarget('web', { error: 'sso_expired', message: 'El inicio de sesión venció. Inténtalo de nuevo.' });
  // `message` es para las apps y las webs de antes; la de hoy arma el texto con el código y el motivo, que no los puede escribir cualquiera.
  const fail = (code: string, message: string, reason?: unknown) => clientTarget(flow.platform, { error: code, message, ...(typeof reason === 'string' ? { reason } : {}) }, flow.native_scheme);
  if (new Date(flow.expires_at) < new Date()) return fail('sso_expired', 'El inicio de sesión venció. Inténtalo de nuevo.');
  // El vuelo debe terminar en el mismo navegador que lo empezó.
  if (!stateCookie || stateCookie !== state) return fail('sso_state', 'No pudimos confirmar el inicio de sesión en este navegador. Inténtalo de nuevo.');
  if (query.error) return fail('sso_cancelled', query.error === 'access_denied' ? 'Cancelaste el inicio de sesión.' : 'El proveedor rechazó el inicio de sesión.');
  if (!query.code) return fail('sso_failed', 'El proveedor no devolvió un código.');

  try {
    const def = providers[provider];
    const idToken = await def.exchange(query.code, flow.idp_verifier, redirectUri(provider));
    const { payload } = await jwtVerify(idToken, def.jwks, { audience: def.clientId(), clockTolerance: 60 });
    if (payload.nonce !== flow.nonce) throw unauthorized('Nonce inválido');
    const identity = def.identity(payload);
    const out: Outcome = {};
    const userId = await resolveUser(identity, { orgInviteToken: flow.org_invite_token ?? undefined, orgName: flow.org_name ?? undefined, next: flow.next_path, platform: flow.platform, out });
    const code = randomToken(32);
    await pool.query(
      `INSERT INTO sso_codes (code_hash, user_id, provider, client_challenge, platform, notice, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7))`,
      [sha256(code), userId, provider, flow.client_challenge, flow.platform, out.notice ?? null, CODE_TTL_SEC],
    );
    // Si no iba a ningún lado, al grupo al que lo habían invitado por correo.
    const next = flow.next_path && flow.next_path !== '/' ? flow.next_path : out.next ?? flow.next_path;
    return clientTarget(flow.platform, { code, ...(next ? { next } : {}) }, flow.native_scheme);
  } catch (e: any) {
    // Lo que no cuadra en la respuesta del proveedor es un 401, pero nadie escribió una contraseña.
    if (e instanceof ApiError) return fail(e.status === 401 ? 'sso_failed' : e.code, e.message, (e.details as { reason?: unknown } | undefined)?.reason);
    console.error('[sso] callback', provider, e?.code ?? e?.message);
    return fail('sso_failed', 'No pudimos completar el inicio de sesión.');
  }
}

/** Lo que hay que contarle al volver: a qué grupo llevarlo, y si su cuenta tenía una contraseña o sesiones de antes de comprobar el correo. */
interface Outcome { next?: string; notice?: AuthResult['notice'] }
/** Encuentra, vincula o crea a la persona detrás de la identidad externa. `platform`: desde qué app viene; sin ella, la web. */
export async function resolveUser(id: ExternalIdentity, opts: { orgInviteToken?: string; orgName?: string; next?: string | null; platform?: string; out?: Outcome }): Promise<string> {
  // Modo de recuperación: solo usuarios preaprobados del Workspace controlado.
  // La verificación del email de Google por sí sola no garantiza que Google
  // sea autoridad del dominio de un correo corporativo de terceros.
  const restrictedDomain = (process.env.GOOGLE_SSO_RESTRICT_DOMAIN ?? '').trim().toLowerCase();
  const configuredAllowlist = process.env.GOOGLE_SSO_ALLOWED_EMAILS;
  const restricted = id.provider === 'google' && (!!restrictedDomain || configuredAllowlist !== undefined);
  if (restricted) {
    const allowed = new Set((configuredAllowlist ?? '').split(',').map((email) => email.trim().toLowerCase()).filter(Boolean));
    const email = id.email.toLowerCase();
    if (!/^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?)+$/.test(restrictedDomain)
      || !id.emailVerified || id.domainProof?.provider !== 'google' || id.domainProof.tenant !== restrictedDomain
      || emailDomain(email) !== restrictedDomain || !allowed.has(email)) {
      throw new ApiError(403, 'sso_restricted', 'Este inicio de sesión no está habilitado para esta cuenta.');
    }
  }
  const proof: MailProof | null = id.domainProof ? { status: 'idp', ...id.domainProof } : null;
  let mailed = false, cleared = false;
  const who = await tx(async (c) => {
    mailed = cleared = false;
    const known = await c.query(
      'SELECT i.user_id, u.disabled_at, u.email FROM user_identities i JOIN users u ON u.id = i.user_id WHERE i.provider = $1 AND i.subject = $2',
      [id.provider, id.subject],
    );
    const requireRestrictedAccount = async (userId: string) => {
      const allowed = await c.query(
        `SELECT 1 FROM users u JOIN organization_memberships om ON om.user_id=u.id AND om.org_id=u.primary_org_id
          JOIN org_domains od ON od.org_id=om.org_id AND od.domain=$3 AND od.status IN ('dns','idp')
         WHERE u.id=$1 AND lower(u.email::text)=$2 AND u.kind='human' AND u.disabled_at IS NULL`,
        [userId, id.email.toLowerCase(), restrictedDomain],
      );
      if (allowed.rowCount !== 1) throw new ApiError(403, 'sso_restricted', 'Este inicio de sesión no está habilitado para esta cuenta.');
    };
    if (known.rows[0]) {
      if (known.rows[0].disabled_at) throw new ApiError(403, 'account_disabled', 'Esta cuenta está desactivada');
      if (restricted) await requireRestrictedAccount(known.rows[0].user_id);
      await c.query('UPDATE user_identities SET last_login_at = now(), email = $3 WHERE provider = $1 AND subject = $2', [id.provider, id.subject, id.email]);
      await audit(c, known.rows[0].user_id, 'auth.sso_login', { type: 'user', id: known.rows[0].user_id }, { provider: id.provider });
      if (String(known.rows[0].email).toLowerCase() === id.email) await proveDomain(c, known.rows[0].user_id, id.email, proof);
      return known.rows[0].user_id as string;
    }
    if (!id.emailVerified) {
      const microsoft = id.provider === 'microsoft', why = microsoft ? 'Tu organización no ha verificado el dominio de tu correo en Microsoft.' : 'Google no ha verificado el correo de esta cuenta.';
      // En pausa no se crea nada con contraseña. Y se contesta igual tenga o no cuenta: ese correo nadie lo probó, y así se averiguaría quién la tiene.
      if (signupMode() === 'invite') {
        throw new ApiError(503, 'signup_paused', `${why} Si ya tienes cuenta, entra con tu correo y tu contraseña. Si te invitaron, abre el enlace que te mandaron${isPhone(opts.platform) ? ' en el navegador del celular' : ''}. Si no, pide a alguien que ya esté en chaggu que te invite.`, { reason: 'sso_paused' });
      }
      const { rows: [has] } = await c.query("SELECT 1 FROM users WHERE email = $1 AND kind = 'human' AND password_hash IS NOT NULL", [id.email]);
      // Sin cuenta, la contraseña solo sirve si podemos mandarle el enlace que confirma el correo.
      if (!has && signupMode() !== 'open' && !mailEnabled()) {
        throw new ApiError(403, 'sso_unverified_ask', `${why} ${microsoft ? 'Pide a tu administrador que lo verifique, o a alguien' : 'Pide a alguien'} que ya esté en chaggu que te invite.`);
      }
      throw new ApiError(403, 'sso_email_unverified', `${why} ${has ? 'Entra' : 'Crea tu cuenta'} con tu correo y ${has ? 'contraseña' : 'una contraseña'}${microsoft ? ', o pide a tu administrador que verifique el dominio' : ''}.`);
    }
    const existing = await c.query("SELECT id, disabled_at, email_verified_at FROM users WHERE email = $1 AND kind = 'human'", [id.email]);
    const domain = emailDomain(id.email);
    let userId: string;
    if (existing.rows[0]) {
      if (existing.rows[0].disabled_at) throw new ApiError(403, 'account_disabled', 'Esta cuenta está desactivada');
      if (restricted) await requireRestrictedAccount(existing.rows[0].id);
      // Vincular es entrar a una cuenta que ya existe: solo si el proveedor manda sobre ese correo (el Workspace o el Entra de la empresa, o Gmail).
      // Google deja abrir una cuenta con un correo que no es suyo y lo verificó una sola vez: quien salió de la empresa entraría a la cuenta de otro.
      if (!id.domainProof && !isGmail(id.email)) {
        // Las apps instaladas no tienen el botón para cambiarla: se hace en el navegador.
        const forgot = !mailEnabled() ? '' : !opts.platform || opts.platform === 'web' ? ' Si no la recuerdas, toca «¿Olvidaste tu contraseña?».' : ` Si no la recuerdas, cámbiala en el navegador: ${config.publicOrigin}/clave`;
        const why = 'Ya hay una cuenta con ese correo y Google no puede confirmar que hoy sea tuyo.';
        // A Microsoft solo se entra con la cuenta del trabajo: a un correo personal no se le ofrece, ni donde no está.
        throw isPublicDomain(domain) || !config.microsoft.clientId ? new ApiError(403, 'sso_link_password', `${why} Entra con tu contraseña.${forgot}`) : new ApiError(403, 'sso_link_unproven', `${why} Entra con tu contraseña o con Microsoft.${forgot}`);
      }
      userId = existing.rows[0].id;
      // Nadie había probado ese correo: quien abrió la cuenta pudo escribir uno ajeno. Lo que dejó para volver a entrar deja de servir.
      if (!existing.rows[0].email_verified_at) cleared = await takeBack(c, userId);
      await c.query('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId]);
      await audit(c, userId, 'auth.sso_linked', { type: 'user', id: userId }, { provider: id.provider });
      await proveDomain(c, userId, id.email, proof);
    } else {
      if (restricted) throw new ApiError(403, 'sso_restricted', 'Este inicio de sesión no está habilitado para esta cuenta.');
      const fallback = isPublicDomain(domain) ? id.name : domainName(domain);
      const place = await placeNewUser(c, id.email, { orgInviteToken: opts.orgInviteToken, orgName: opts.orgName, personName: id.name, fallbackOrgName: fallback, proof: id.domainProof, addressVerified: true, next: opts.next, phone: isPhone(opts.platform) });
      mailed = place.mailed;
      userId = await insertUser(c, { email: id.email, name: id.name, passwordHash: null, emailVerified: true }, place);
      await audit(c, userId, 'auth.sso_signup', { type: 'organization', id: place.orgId }, { provider: id.provider, via: place.via });
    }
    await c.query(
      'INSERT INTO user_identities (provider, subject, user_id, tenant_id, email, last_login_at) VALUES ($1,$2,$3,$4,$5, now())',
      [id.provider, id.subject, userId, id.tenant, id.email],
    );
    return userId;
  });
  const conv = mailed ? await acceptMailed(who) : null;
  if (opts.out && conv) opts.out.next = `/c/${conv}`;
  if (opts.out && cleared) opts.out.notice = 'password_cleared';
  return who;
}

/** Paso 3: el cliente canjea el código con su code_verifier y recibe la sesión. */
export async function exchange(input: SsoExchangeInput): Promise<AuthResult> {
  // Se quema antes de validar: un intento fallido también lo invalida.
  const { rows } = await pool.query(
    'UPDATE sso_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING *',
    [sha256(input.code)],
  );
  const row = rows[0];
  if (!row) throw unauthorized('El código de inicio de sesión ya no es válido');
  if (s256(input.codeVerifier) !== row.client_challenge) throw unauthorized('El código no corresponde a este dispositivo');
  if (row.platform !== input.device.platform) throw unauthorized('El código no corresponde a esta plataforma');
  return tx(async (c) => {
    const s = await createSession(c, row.user_id, input.device);
    await audit(c, row.user_id, 'auth.login', { type: 'session', id: s.sessionId }, { platform: input.device.platform, provider: row.provider });
    return { ...await result(c, row.user_id, s.sessionId, s.refreshToken), ...(row.notice === 'password_cleared' ? { notice: 'password_cleared' as const } : {}) };
  });
}

/** Lo vencido del ingreso y del registro (cada hora, desde el worker). */
export async function cleanupExpired() {
  await pool.query('DELETE FROM sso_flows WHERE expires_at < now()');
  await pool.query("DELETE FROM sso_codes WHERE expires_at < now() - interval '1 hour'");
  await pool.query("DELETE FROM password_resets WHERE created_at < now() - interval '7 days'");
  // Traen el nombre y la huella de una contraseña de alguien que nunca abrió la cuenta.
  await pool.query("DELETE FROM signup_confirmations WHERE expires_at < now() - interval '30 days'");
  await pool.query("DELETE FROM invite_mail_days WHERE day < now() - interval '30 days'");
}
