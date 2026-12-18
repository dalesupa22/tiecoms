import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { decodeClientDataJSON } from '@simplewebauthn/server/helpers';
import { z } from 'zod';
import { config } from '../config.ts';
import { audit, pool, tx, type Db, type Tx } from '../db.ts';
import { ApiError, conflict, unauthorized } from '../errors.ts';
import { randomToken, sha256, verifyPassword } from '../security.ts';

const timeout = 300_000;
const supportedAlgorithmIDs = [-7, -257]; // ES256 y RS256. Mismos algoritmos que el verificador independiente.
const invalid = () => new ApiError(403, 'invalid_passkey', 'No se pudo verificar la llave de acceso. Inicia de nuevo la operación.');
const recentLoginRequired = () => new ApiError(403, 'recent_login_required', 'Vuelve a iniciar sesión o confirma tu contraseña para registrar una llave.');

function relyingParty() {
  const url = new URL(config.publicOrigin);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost')) {
    throw new ApiError(503, 'passkeys_unavailable', 'Este origen no admite llaves de acceso.');
  }
  return { rpId: url.hostname, origin: url.origin };
}

// La identificación del usuario se deriva de un UUID opaco. No se utiliza el correo como identificador en el autenticador.
const handle = (rpId: string, userId: string) => sha256(['chaggu-passkey-user-v1', rpId, userId].join('\n'));
const receiptChallenge = (origin: string, userId: string, digest: string, nonce: string) =>
  sha256(['chaggu-receipt-v1', origin, userId, digest, nonce].join('\n'));

const binary = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/)
  .refine(value => Buffer.from(value, 'base64url').toString('base64url') === value);
const credential = z.object({
  id: binary(1364), rawId: binary(1364), type: z.literal('public-key'), clientExtensionResults: z.object({}).default({}),
});
const registration = credential.extend({ response: z.object({ clientDataJSON: binary(8192), attestationObject: binary(65536) }) });
const assertion = credential.extend({ response: z.object({
  clientDataJSON: binary(8192), authenticatorData: binary(8192), signature: binary(2048), userHandle: binary(86),
}) });

/** Se usa solo para localizar el reto de BD. La librería vuelve a comprobar el reto, origen, tipo, RP ID, UP y UV. */
function challengeOf(clientDataJSON: string) {
  try {
    const data = decodeClientDataJSON(clientDataJSON);
    if (typeof data.challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(data.challenge)
      || (data.crossOrigin !== undefined && data.crossOrigin !== false) || data.topOrigin !== undefined) throw invalid();
    return data.challenge;
  } catch { throw invalid(); }
}

type Account = { name: string; email: string; password_hash: string | null; recent: boolean };
async function account(db: Db, userId: string, sessionId: string, lock = false) {
  const { rows } = await db.query<Account>(
    `SELECT u.name, u.email, u.password_hash,
            (s.created_at >= clock_timestamp() - interval '10 minutes') AS recent
       FROM users u JOIN sessions s ON s.user_id = u.id
      WHERE u.id = $1 AND s.id = $2 AND u.kind = 'human' AND u.disabled_at IS NULL
        AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp()
      ${lock ? 'FOR SHARE OF s, u' : ''}`, [userId, sessionId]);
  if (!rows[0]) throw unauthorized();
  return rows[0];
}

async function activeKeys(userId: string, rpId: string) {
  const { rows } = await pool.query<{ id: string }>(
    'SELECT credential_id AS id FROM receipt_passkeys WHERE user_id = $1 AND rp_id = $2 AND revoked_at IS NULL',
    [userId, rpId]);
  return rows;
}

export async function keyStatus(userId: string, sessionId: string) {
  const actor = await account(pool, userId, sessionId);
  const keys = await activeKeys(userId, relyingParty().rpId);
  return { hasKey: keys.length > 0, recent: actor.recent, hasPassword: !!actor.password_hash };
}

type Purpose = 'login' | 'password' | 'assert';
async function saveChallenge(userId: string, sessionId: string, origin: string, challenge: string, purpose: Purpose,
  intent?: { digest: string; nonce: string; allowedIds: string[] }) {
  await pool.query('DELETE FROM receipt_passkey_challenges WHERE expires_at <= now()');
  await pool.query(
    `INSERT INTO receipt_passkey_challenges(challenge, user_id, session_id, origin, purpose, digest, nonce, allowed_ids)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [challenge, userId, sessionId, origin, purpose, intent?.digest, intent?.nonce, intent?.allowedIds]);
}

export async function registerOptions(userId: string, sessionId: string, password?: string) {
  const { origin, rpId } = relyingParty();
  const actor = await account(pool, userId, sessionId);
  if (!actor.recent && (!actor.password_hash || !password || password.length > 200 || !await verifyPassword(password, actor.password_hash))) {
    throw recentLoginRequired();
  }
  const options = await generateRegistrationOptions({
    rpName: 'Chaggu', rpID: rpId, userName: actor.email, userDisplayName: actor.name,
    userID: handle(rpId, userId), timeout, supportedAlgorithmIDs, attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: await activeKeys(userId, rpId),
  });
  await saveChallenge(userId, sessionId, origin, options.challenge, actor.recent ? 'login' : 'password');
  return options;
}

export async function registerFinish(userId: string, sessionId: string, response: unknown) {
  const { origin, rpId } = relyingParty();
  const parsed = registration.safeParse(response);
  if (!parsed.success || parsed.data.id !== parsed.data.rawId) throw invalid();
  const challenge = challengeOf(parsed.data.response.clientDataJSON);
  return tx(async c => {
    const actor = await account(c, userId, sessionId, true);
    const { rows } = await c.query<{ purpose: 'login' | 'password' }>(
      `DELETE FROM receipt_passkey_challenges
        WHERE challenge = $1 AND user_id = $2 AND session_id = $3 AND origin = $4
          AND purpose IN ('login','password') AND expires_at > clock_timestamp() RETURNING purpose`,
      [challenge, userId, sessionId, origin]);
    const enrollment = rows[0]?.purpose;
    if (!enrollment) throw invalid();
    if (enrollment === 'login' ? !actor.recent : !actor.password_hash) throw recentLoginRequired();
    const result = await verifyRegistrationResponse({
      response: parsed.data, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpId,
      requireUserVerification: true, requireUserPresence: true, supportedAlgorithmIDs,
    }).catch(() => { throw invalid(); });
    if (!result.verified || !result.registrationInfo.userVerified) throw invalid();
    const { credential: key, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
    if (key.id !== parsed.data.id) throw invalid();
    const created = await c.query(
      `INSERT INTO receipt_passkeys (credential_id,user_id,rp_id,public_key,counter,device_type,backed_up,enrolled_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (credential_id) DO NOTHING`,
      [key.id, userId, rpId, Buffer.from(key.publicKey), key.counter, credentialDeviceType, credentialBackedUp, enrollment]);
    if (!created.rowCount) throw conflict('Esta llave ya está registrada.');
    await audit(c, userId, 'receipt.passkey_registered', { type: 'user', id: userId }, { enrollment, rpId, deviceType: credentialDeviceType });
    return { ok: true as const };
  });
}

export async function assertionOptions(userId: string, sessionId: string, digest: string) {
  if (!/^[0-9a-f]{64}$/.test(digest)) throw invalid();
  const { origin, rpId } = relyingParty();
  await account(pool, userId, sessionId);
  const keys = await activeKeys(userId, rpId);
  if (!keys.length) throw new ApiError(403, 'passkey_required', 'Registra una llave de acceso para continuar.');
  const nonce = randomToken(32);
  const options = await generateAuthenticationOptions({
    rpID: rpId, timeout, allowCredentials: keys, userVerification: 'required',
    challenge: receiptChallenge(origin, userId, digest, nonce),
  });
  await saveChallenge(userId, sessionId, origin, options.challenge, 'assert', { digest, nonce, allowedIds: keys.map(k => k.id) });
  return options;
}

type StoredKey = { public_key: Buffer; counter: number; device_type: string; created_at: Date };

/** Reto, contador y aceptación se confirman en una misma transacción. Conservar byte por byte los datos firmados. */
export async function verifyAssertion(c: Tx, userId: string, sessionId: string, digest: string, response: unknown) {
  const { origin, rpId } = relyingParty();
  const parsed = assertion.safeParse(response);
  if (!parsed.success || parsed.data.id !== parsed.data.rawId || !/^[0-9a-f]{64}$/.test(digest)) throw invalid();
  const { id, response: signed } = parsed.data;
  const userHandle = handle(rpId, userId).toString('base64url');
  if (signed.userHandle !== userHandle) throw invalid();
  const challenge = challengeOf(signed.clientDataJSON);
  await account(c, userId, sessionId, true);
  const result = await c.query<{ nonce: string }>(
    `DELETE FROM receipt_passkey_challenges
      WHERE challenge = $1 AND user_id = $2 AND session_id = $3 AND origin = $4 AND purpose = 'assert'
        AND digest = $5 AND $6 = ANY(allowed_ids) AND expires_at > clock_timestamp() RETURNING nonce`,
    [challenge, userId, sessionId, origin, digest, id]);
  const nonce = result.rows[0]?.nonce;
  if (!nonce || receiptChallenge(origin, userId, digest, nonce).toString('base64url') !== challenge) throw invalid();
  const { rows } = await c.query<StoredKey>(
    `SELECT public_key,counter,device_type,created_at FROM receipt_passkeys
      WHERE credential_id = $1 AND user_id = $2 AND rp_id = $3 AND revoked_at IS NULL FOR UPDATE`, [id, userId, rpId]);
  const key = rows[0];
  if (!key) throw invalid();
  const { verified, authenticationInfo: info } = await verifyAuthenticationResponse({
    response: parsed.data, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpId,
    credential: { id, publicKey: new Uint8Array(key.public_key), counter: key.counter }, requireUserVerification: true,
  }).catch(() => { throw invalid(); });
  if (!verified || !info.userVerified || info.credentialDeviceType !== key.device_type) throw invalid();
  await c.query(
    'UPDATE receipt_passkeys SET counter = $2, backed_up = $3, last_used_at = clock_timestamp() WHERE credential_id = $1',
    [id, info.newCounter, info.credentialBackedUp]);
  return {
    method: 'webauthn' as const, version: 1 as const, userId, userHandle, origin, rpId, digest, nonce, challenge,
    credentialId: id, publicKeyCose: key.public_key.toString('base64url'), credentialCreatedAt: key.created_at.toISOString(),
    clientDataJSON: signed.clientDataJSON, authenticatorData: signed.authenticatorData, signature: signed.signature,
    userVerified: true as const, previousCounter: key.counter, counter: info.newCounter,
    deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp,
  };
}
