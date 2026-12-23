/**
 * «Olvidé mi contraseña» (docs/REGISTRO.md): un enlace de un solo uso, por una hora, al correo de la cuenta. Quien lo abre prueba que ese correo es
 * suyo; si nadie lo había probado, la cuenta la pudo abrir otra persona, y lo que esa dejó puesto para volver a entrar deja de servir.
 */
import { mailTarget, type AuthResult, type DeviceInfo, type PasswordResetPreviewDTO } from '@tiecoms/contracts';
import { config, ssoNames } from '../config.ts';
import { audit, enqueueOutbox, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError } from '../errors.ts';
import { mailEnabled, passwordResetMail, trySendMail } from '../mail.ts';
import { countKey, hashPassword, maskEmail, oneByOne, randomToken, sha256 } from '../security.ts';
import { lockAppleAccountForDeletion, queueAppleAccountRevocation } from './apple-auth.ts';
import { createSession, result } from './auth.ts';
import { proveDomain } from './domains.ts';

const TTL_MIN = 60, PER_MAIL = 3, PER_IP = 10;
const mailKey = (email: string) => countKey('password-reset:mail', mailTarget(email));
const PROVIDERS: Record<string, string> = { google: 'Google', microsoft: 'Microsoft', apple: 'Apple' };

/**
 * POST /auth/password/forgot. Contesta lo mismo haya o no cuenta, y antes de mandar el correo: si no, lo que tarda lo diría. Al cuarto pedido
 * de la hora para el mismo correo tampoco dice nada: solo no manda otro.
 */
export async function forgotPassword(input: { email: string; lang?: string }, ip: string): Promise<{ ok: true }> {
  if (!mailEnabled()) {
    // Nadie más puede cambiarla por ella: solo se ofrece entrar sin contraseña, si este servidor lo tiene.
    const how = ssoNames('o de');
    throw new ApiError(503, 'reset_unavailable', `Por ahora chaggu no puede mandarte el enlace para cambiarla.${how ? ` Si el correo de tu cuenta es de ${how}, entra con ese botón: no necesitas la contraseña.` : ''}`);
  }
  const mail = mailKey(input.email), from = countKey('password-reset:ip', ip), token = randomToken(32);
  const send = await tx(async (c) => {
    await oneByOne(c, [from, mail]);
    const { rows: [n] } = await c.query(
      `SELECT count(*) FILTER (WHERE ip_key = $1)::int AS ip, count(*) FILTER (WHERE email_key = $2 AND user_id IS NOT NULL)::int AS mail
         FROM password_resets WHERE created_at > now() - interval '1 hour' AND (ip_key = $1 OR email_key = $2)`, [from, mail]);
    if (n.ip >= PER_IP) throw new ApiError(429, 'reset_limit', 'Van muchos pedidos desde esta conexión. Espera una hora y vuelve a intentarlo.');
    const { rows: [u] } = await c.query(
      `SELECT u.id, u.name, u.email, u.password_hash IS NOT NULL AS has, COALESCE(o.require_sso, false) AS sso_only,
              ARRAY(SELECT i.provider FROM user_identities i WHERE i.user_id = u.id ORDER BY i.provider) AS uses
         FROM users u LEFT JOIN organizations o ON o.id = u.primary_org_id WHERE u.email = $1 AND u.kind = 'human' AND u.disabled_at IS NULL`, [input.email]);
    const to = u && n.mail < PER_MAIL ? u : null;
    await c.query('INSERT INTO password_resets (token_hash, user_id, email_key, ip_key, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(mins => $5))',
      [to && !to.sso_only ? sha256(token) : null, to?.id ?? null, mail, from, TTL_MIN]);
    return to;
  });
  if (send) {
    const en = !!input.lang?.startsWith('en'), uses = send.has ? null : (send.uses as string[]).map((p) => PROVIDERS[p] ?? p).join(en ? ' or ' : ' o ') || null;
    void trySendMail(passwordResetMail({ lang: en ? 'en' : 'es', to: send.email, name: send.name, uses, ssoOnly: send.sso_only,
      url: send.sso_only ? `${config.publicOrigin}/login` : `${config.publicOrigin}/clave/${token}` }));
  }
  return { ok: true };
}

const gone = () => new ApiError(404, 'not_found', 'Este enlace no existe. Revisa que lo copiaste completo o pide otro.', { reason: 'link_missing' });
const used = () => new ApiError(410, 'reset_used', 'Este enlace ya no sirve: se usó, o cambiaste la contraseña con otro. Si no puedes entrar, pide uno nuevo.');
async function resetRow(db: Db, token: string) {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) throw gone();
  const { rows: [r] } = await db.query(
    `SELECT r.id, r.used_at, r.expires_at, r.email_key, u.id AS user_id, u.email, u.email_verified_at, COALESCE(o.require_sso, false) AS sso_only
       FROM password_resets r JOIN users u ON u.id = r.user_id AND u.disabled_at IS NULL LEFT JOIN organizations o ON o.id = u.primary_org_id WHERE r.token_hash = $1`, [sha256(token)]);
  if (!r || r.email_key !== mailKey(r.email)) throw gone();
  if (r.used_at) throw used();
  if (new Date(r.expires_at) < new Date()) throw new ApiError(410, 'reset_expired', 'El enlace venció: dura una hora. Pide otro.');
  if (r.sso_only) throw new ApiError(403, 'reset_sso_only', 'A tu empresa solo se entra con Google o Microsoft: usa ese botón.');
  return r;
}

/** GET /auth/password/reset/:token */
export async function previewReset(token: string): Promise<PasswordResetPreviewDTO> {
  return { email: maskEmail((await resetRow(pool, token)).email) };
}

/** POST /auth/password/reset: la cambia, cierra lo que estuviera abierto y entra. */
export async function resetPassword(input: { token: string; password: string; device: DeviceInfo }): Promise<AuthResult> {
  await resetRow(pool, input.token);
  const hash = await hashPassword(input.password);
  return tx(async (c) => {
    const r = await resetRow(c, input.token), userId: string = r.user_id;
    // Los demás enlaces que haya pedido tampoco sirven ya.
    const mine = await c.query('UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL RETURNING id', [userId]);
    if (!mine.rows.some((x) => x.id === r.id)) throw used();
    const first = !r.email_verified_at;
    if (first) await takeBack(c, userId); else await endSessions(c, userId);
    await c.query('UPDATE users SET password_hash = $2, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [userId, hash]);
    await audit(c, userId, 'auth.password_reset', { type: 'user', id: userId }, { firstProof: first });
    const s = await createSession(c, userId, input.device);
    await proveDomain(c, userId, r.email, { status: 'email' });
    return result(c, userId, s.sessionId, s.refreshToken);
  });
}

/** Cierra todas las sesiones de una persona (y sus avisos). Devuelve cuántas había. */
async function endSessions(c: Tx, userId: string): Promise<number> {
  const { rows } = await c.query<{ id: string }>('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL RETURNING id', [userId]);
  await c.query('DELETE FROM push_subscriptions WHERE session_id = ANY($1::uuid[])', [rows.map((r) => r.id)]);
  for (const r of rows) await enqueueOutbox(c, 'session.revoke', { sessionId: r.id });
  return rows.length;
}

/**
 * Hoy alguien probó un correo que nadie había probado, y la cuenta ya existía: la pudo abrir quien escribió un correo ajeno. Deja de servir todo con
 * lo que esa persona volvería a entrar: contraseña, sesiones, la cuenta de Apple que haya vinculado y las conexiones con otras IA. Devuelve si había
 * contraseña o sesiones, para decírselo a quien entra (también pudo ser la misma persona).
 */
export async function takeBack(c: Tx, userId: string): Promise<boolean> {
  const apple = await lockAppleAccountForDeletion(c, userId);
  const { rows: [u] } = await c.query('SELECT password_hash IS NOT NULL AS password FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  await queueAppleAccountRevocation(c, userId, apple);
  await c.query('DELETE FROM user_identities WHERE user_id = $1', [userId]);
  await c.query('UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  await c.query('UPDATE users SET password_hash = NULL WHERE id = $1', [userId]);
  const open = await endSessions(c, userId);
  return !!u?.password || open > 0;
}
