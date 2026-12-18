import { createHash, randomBytes, randomUUID, verify } from 'node:crypto';
import { authenticator } from './receipt-authenticator.ts';
import { afterAll, describe, expect, it } from 'vitest';

process.env.DATABASE_URL ??= 'postgres://127.0.0.1:1/disabled';
process.env.JWT_SECRET ??= 'isolated-test-passkeys-signing-secret';
const { pool, tx } = await import('../src/db.ts');
const { sha256, hashPassword } = await import('../src/security.ts');
const { config } = await import('../src/config.ts');
const keys = await import('../src/modules/receipt-passkeys.ts');
const { origin } = new URL(config.publicOrigin);
const digest = sha256('Acepto esta versión').toString('hex');
const bad = { code: 'invalid_passkey', status: 403 };

it('rechaza un reto ajeno, incompleto o de un marco de otro origen antes de consultar credenciales', async () => {
  const key = authenticator(origin);
  const response = key.register(randomBytes(32).toString('base64url'));
  for (const data of [null, {}, { ...response, response: { ...response.response, clientDataJSON: '!!!' } },
    { ...response, response: { ...response.response, clientDataJSON: Buffer.from(JSON.stringify({
      challenge: randomBytes(32).toString('base64url'), crossOrigin: true,
    })).toString('base64url') } }]) {
    await expect(keys.registerFinish(randomUUID(), randomUUID(), data)).rejects.toMatchObject(bad);
  }
});

// Ejecutar las pruebas con una base local migrada y dedicada al visor de constancias.
const target = new URL(config.databaseUrl);
const local = ['localhost', '127.0.0.1'].includes(target.hostname) && target.pathname === '/tiecoms_test_passkeys';
const fixtureIds: string[] = [];
async function session(userId: string) {
  const { rows } = await pool.query(
    `INSERT INTO sessions(user_id,device_id,device_name,platform,contract,refresh_hash,expires_at)
     VALUES ($1,'fixture','QA','web','test',$2,now()+interval '1 day') RETURNING id`, [userId, randomBytes(32)]);
  return rows[0].id as string;
}
async function account() {
  const user = randomUUID();
  await pool.query("INSERT INTO users (id, name, email, password_hash) VALUES ($1,'Test',$2,$3)",
    [user, user + '@example.test', await hashPassword('synthetic password')]);
  fixtureIds.push(user);
  return { user, sid: await session(user) };
}
afterAll(async () => {
  if (local && fixtureIds.length) {
    await pool.query('DELETE FROM audit_events WHERE actor_id = ANY($1::uuid[])', [fixtureIds]);
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [fixtureIds]);
  }
  await pool.end();
});

describe.skipIf(!local)('WebAuthn · PostgreSQL local', () => {
  it('la rotación del token no renueva el plazo de alta y solo una contraseña válida lo suple', async () => {
    const { user, sid } = await account();
    expect(await keys.keyStatus(user, sid)).toEqual({ hasKey: false, recent: true, hasPassword: true });
    const start = await keys.registerOptions(user, sid);
    await pool.query("UPDATE sessions SET created_at = now() - interval '11 minutes', rotated_at = now() WHERE id = $1", [sid]);
    const key = authenticator(origin);
    const denied = { code: 'recent_login_required', status: 403 };
    await expect(keys.registerFinish(user, sid, key.register(start.challenge))).rejects.toMatchObject(denied);
    await expect(keys.registerOptions(user, sid, 'incorrect')).rejects.toMatchObject(denied);
    const options = await keys.registerOptions(user, sid, 'synthetic password');
    await expect(keys.registerFinish(user, sid, key.register(options.challenge, 0x41))).rejects.toMatchObject(bad);
    await expect(keys.registerFinish(user, sid, { ...key.register(options.challenge), rawId: randomBytes(32).toString('base64url') }))
      .rejects.toMatchObject(bad);
    await keys.registerFinish(user, sid, key.register(options.challenge));
    expect(await keys.keyStatus(user, sid)).toEqual({ hasKey: true, recent: false, hasPassword: true });
    await expect(keys.registerFinish(user, sid, key.register(options.challenge))).rejects.toMatchObject(bad);
  });

  it('vincula cuenta, sesión, origen, UV y decisión. Un intento concurrente no reutiliza el reto', async () => {
    const { user, sid } = await account();
    const key = authenticator(origin);
    const reg = await keys.registerOptions(user, sid);
    await keys.registerFinish(user, sid, key.register(reg.challenge));
    const options = await keys.assertionOptions(user, sid, digest);
    expect(options.allowCredentials?.map(k => k.id)).toEqual([key.id]);
    const proof = key.assert(options.challenge, reg.user.id, 1);
    const check = (response = proof, sessionId = sid, binding = digest) =>
      tx(c => keys.verifyAssertion(c, user, sessionId, binding, response));
    await expect(check({ ...proof, rawId: randomBytes(32).toString('base64url') })).rejects.toMatchObject(bad);
    await expect(check(proof, await session(user))).rejects.toMatchObject(bad);
    await expect(check(proof, sid, sha256('Rechazo').toString('hex'))).rejects.toMatchObject(bad);
    await expect(check(key.assert(options.challenge, randomBytes(32).toString('base64url'), 1))).rejects.toMatchObject(bad);
    await expect(check(key.assert(options.challenge, reg.user.id, 1, 1))).rejects.toMatchObject(bad);
    await expect(check(key.assert(options.challenge, reg.user.id, 1, 5, { origin: 'https://other.invalid' }))).rejects.toMatchObject(bad);
    const settled = await Promise.allSettled([check(), check()]);
    const accepted = settled.filter(r => r.status === 'fulfilled');
    expect(accepted).toHaveLength(1);
    const receipt = accepted[0]!.value;
    expect(receipt.challenge).toBe(sha256(['chaggu-receipt-v1', origin, user, digest, receipt.nonce].join('\n')).toString('base64url'));
    expect(JSON.stringify(receipt)).not.toContain(sid);
    const data = Buffer.concat([Buffer.from(receipt.authenticatorData, 'base64url'),
      createHash('sha256').update(Buffer.from(receipt.clientDataJSON, 'base64url')).digest()]);
    expect(verify('sha256', data, key.publicKey, Buffer.from(receipt.signature, 'base64url'))).toBe(true);
    const next = await keys.assertionOptions(user, sid, digest);
    await expect(check(key.assert(next.challenge, reg.user.id, 1))).rejects.toMatchObject(bad);
    await pool.query('UPDATE receipt_passkeys SET revoked_at = now() WHERE user_id = $1', [user]);
    await expect(check(key.assert(next.challenge, reg.user.id, 2))).rejects.toMatchObject(bad);
    await expect(keys.assertionOptions(user, sid, digest)).rejects.toMatchObject({ code: 'passkey_required' });
  });

  it('inhabilitar la cuenta revoca sus llaves y borra los retos pendientes', async () => {
    const { user, sid } = await account();
    const reg = await keys.registerOptions(user, sid);
    await keys.registerFinish(user, sid, authenticator(origin).register(reg.challenge));
    await keys.assertionOptions(user, sid, digest);
    await pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [user]);
    expect((await pool.query('SELECT 1 FROM receipt_passkey_challenges WHERE user_id = $1', [user])).rowCount).toBe(0);
    expect((await pool.query('SELECT 1 FROM receipt_passkeys WHERE user_id = $1 AND revoked_at IS NOT NULL', [user])).rowCount).toBe(1);
    await expect(keys.keyStatus(user, sid)).rejects.toMatchObject({ status: 401 });
  });

  it('rechaza retos vencidos y sesiones revocadas. Los autenticadores sin contador también usan un reto único', async () => {
    const { user, sid } = await account();
    const key = authenticator(origin);
    const reg = await keys.registerOptions(user, sid);
    await keys.registerFinish(user, sid, key.register(reg.challenge));
    const attempt = async () => {
      const { challenge } = await keys.assertionOptions(user, sid, digest);
      const response = key.assert(challenge, reg.user.id, 0);
      return () => tx(c => keys.verifyAssertion(c, user, sid, digest, response));
    };
    const first = await attempt();
    await first();
    await expect(first()).rejects.toMatchObject(bad);
    const expired = await attempt();
    await pool.query('UPDATE receipt_passkey_challenges SET expires_at = now() WHERE user_id = $1', [user]);
    await expect(expired()).rejects.toMatchObject(bad);
    const revoked = await attempt();
    await pool.query('UPDATE sessions SET revoked_at = now() WHERE id = $1', [sid]);
    await expect(revoked()).rejects.toMatchObject({ status: 401 });
  });
});
