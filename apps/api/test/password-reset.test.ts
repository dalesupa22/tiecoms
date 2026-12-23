/**
 * «Olvidé mi contraseña» (docs/REGISTRO.md): un enlace de un solo uso, por una hora, al correo de la cuenta. Aquí mismo con un Brevo falso;
 * las rutas, contra el API (que necesita su propio correo falso en BREVO_FAKE).
 *   DATABASE_URL=… API_URL=… BREVO_FAKE=… npx vitest run test/password-reset.test.ts
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthResult } from '@tiecoms/contracts';
import { brevo, mailOff, mailOn, mailsTo, mailTo } from './inbox.ts';
import { API, call, localDb, run } from './social-help.ts';

const auth = await import('../src/modules/auth.ts'), sso = await import('../src/modules/sso.ts'), { forgotPassword, previewReset, resetPassword } = await import('../src/modules/password.ts'), { pool } = await import('../src/db.ts');

const OLD = 'clave-segura-123', NEW = 'otra-clave-nueva-456';
const device = (platform: 'web' | 'ios' = 'web') => ({ deviceId: randomUUID(), name: 'vitest', platform, contract: '2026-09-23' });
const at = (who: string, domain = 'gmail.com') => `${who}.clave.${run}@${domain}`;
/** Una cuenta con contraseña y el correo sin probar (o ya probado). */
async function account(email: string, proven = false): Promise<AuthResult> {
  mailOff();
  const r = await auth.signup({ name: 'Ana Ruiz', email, orgName: `Ana ${run}`, password: OLD, device: device() } as Parameters<typeof auth.signup>[0]);
  mailOn();
  if (proven) await pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [r.user.id]);
  return r;
}
let from = 0;
/** Cada pedido desde otra conexión, para no chocar con su tope. */
const forgot = (email: string, ip = `198.51.100.${++from}-${run}`, lang?: string) => forgotPassword({ email, lang }, ip);
const link = async (email: string, n = 1) => { await forgot(email); return (await mailTo(email, n)).token; };
/** Ni se puede mirar ni se puede usar. */
const dead = async (token: string, why: object) => {
  await expect(previewReset(token)).rejects.toMatchObject(why);
  await expect(resetPassword({ token, password: 'una-mas-para-mi-789', device: device() })).rejects.toMatchObject(why);
};
const code = (p: Promise<unknown>) => p.then(() => 'sirvió', (e) => e.code as string);
const login = (email: string, password: string) => code(auth.login({ email, password, device: device() }));
const alive = async (r: AuthResult) => !!(await pool.query('SELECT 1 FROM sessions WHERE id = $1 AND revoked_at IS NULL', [r.sessionId])).rowCount;

describe.skipIf(!localDb)('olvidé mi contraseña', () => {
  beforeEach(mailOn);
  afterAll(() => { mailOff(); brevo.close(); });

  it('contesta lo mismo haya o no cuenta, sin esperar al correo, y solo le escribe a quien la tiene', async () => {
    const email = at('ana');
    await account(email);
    let go = () => {};
    brevo.hold = new Promise((r) => { go = r; });
    // El correo está detenido y aun así contesta: si no, lo que tarda diría quién tiene cuenta.
    const t0 = Date.now(), said = [await forgot(email), await forgot(at('nadie'))];
    expect([said, Date.now() - t0 < 3000]).toEqual([[{ ok: true }, { ok: true }], true]);
    expect(mailsTo(email)).toEqual([]);
    go(); brevo.hold = null;
    const m = await mailTo(email);
    expect(m.tag).toBe('password-reset');
    expect(m.text).toContain('/clave/');
    expect(mailsTo(at('nadie'))).toEqual([]);
    // En la base quedan solo huellas: ni el enlace, ni a quién buscaban, ni desde dónde.
    const { rows } = await pool.query('SELECT to_jsonb(r)::text AS row FROM password_resets r');
    expect(rows.some((r) => r.row.includes(m.token) || r.row.includes('@') || r.row.includes('198.51.100'))).toBe(false);
  });

  it('la cambia una sola vez: entra, cierra lo que hubiera abierto y el correo queda probado', async () => {
    const email = at('beto'), before = await account(email), first = await link(email), second = await link(email, 2);
    expect(await previewReset(second)).toEqual({ email: 'b…@gmail.com' });
    const r = await resetPassword({ token: second, password: NEW, device: device() });
    expect(r.user.id).toBe(before.user.id);
    expect([await alive(before), await alive(r)]).toEqual([false, true]);
    expect([await login(email, OLD), await login(email, NEW)]).toEqual(['unauthorized', 'sirvió']);
    const { rows: [u] } = await pool.query("SELECT email_verified_at, (SELECT count(*)::int FROM audit_events WHERE actor_id = $1 AND action = 'auth.password_reset') AS noted FROM users WHERE id = $1", [r.user.id]);
    expect([!!u.email_verified_at, u.noted]).toEqual([true, 1]);
    // Ni ese enlace ni el otro que había pedido sirven ya.
    for (const token of [second, first]) await dead(token, { status: 410, code: 'reset_used' });
    expect(await login(email, NEW)).toBe('sirvió');
  });

  it('con el correo ya probado también cierra las demás sesiones, y corta lo que tuvieran abierto', async () => {
    const email = at('iris'), before = await account(email, true), phone = await auth.login({ email, password: OLD, device: device('ios') });
    const r = await resetPassword({ token: await link(email), password: NEW, device: device() });
    expect([await alive(before), await alive(phone), await alive(r)]).toEqual([false, false, true]);
    const { rows } = await pool.query("SELECT payload->>'sessionId' AS id FROM outbox WHERE topic = 'session.revoke' AND payload->>'sessionId' = ANY($1)", [[before.sessionId, phone.sessionId, r.sessionId]]);
    expect(rows.map((x) => x.id).sort()).toEqual([before.sessionId, phone.sessionId].sort());
  });

  it('dos veces a la vez, solo una la cambia', async () => {
    const email = at('doble');
    await account(email);
    const token = await link(email);
    const out = await Promise.all(['una-clave-larga-1', 'una-clave-larga-2'].map((password) => code(resetPassword({ token, password, device: device() }))));
    expect(out.sort()).toEqual(['reset_used', 'sirvió']);
  });

  it('dura una hora, y uno inventado no dice nada', async () => {
    const email = at('carla');
    await account(email);
    const token = await link(email);
    const { rows: [r] } = await pool.query('SELECT extract(epoch FROM r.expires_at - r.created_at)::int AS secs FROM password_resets r JOIN users u ON u.id = r.user_id WHERE u.email = $1', [email]);
    expect(r.secs).toBe(3600);
    await pool.query("UPDATE password_resets SET expires_at = now() - interval '1 second' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [email]);
    await dead(token, { status: 410, code: 'reset_expired' });
    for (const x of ['corto', 'x'.repeat(43), `${token}a`]) await expect(previewReset(x)).rejects.toMatchObject({ status: 404, code: 'not_found', details: { reason: 'link_missing' } });
    expect(await login(email, OLD)).toBe('sirvió');
  });

  it('como mucho 3 correos por cuenta y 10 pedidos por conexión cada hora', async () => {
    const email = at('dora');
    await account(email);
    for (let i = 0; i < 5; i++) expect(await forgot(email)).toEqual({ ok: true });
    await mailTo(email, 3);
    await new Promise((r) => setTimeout(r, 100));
    expect(mailsTo(email)).toHaveLength(3);
    // Pasada la hora vuelve a poder. El tope es del buzón: escribirlo con puntos no da otros tres.
    await pool.query("UPDATE password_resets SET created_at = created_at - interval '61 minutes' WHERE user_id = (SELECT id FROM users WHERE email = $1)", [email]);
    await forgot(email); await mailTo(email, 4);
    const ip = `203.0.113.7-${run}`;
    for (let i = 0; i < 10; i++) await forgot(at(`quien${i}`), ip);
    await expect(forgot(at('quien11'), ip)).rejects.toMatchObject({ status: 429, code: 'reset_limit' });
    await expect(forgot(email, ip)).rejects.toMatchObject({ status: 429, code: 'reset_limit' });
    expect(await forgot(at('quien12'), `203.0.113.8-${run}`)).toEqual({ ok: true });
    // Todos a la vez tampoco pasan de ahí.
    const other = `203.0.113.9-${run}`, all = await Promise.all(Array.from({ length: 14 }, (_, i) => code(forgot(at(`junto${i}`), other))));
    expect(all.filter((x) => x === 'sirvió')).toHaveLength(10);
  });

  it('si a la empresa solo se entra con Google o Microsoft, el correo lo dice y no trae con qué cambiarla', async () => {
    const email = at('eva', `solosso-${run}.com`), eva = await account(email, true);
    const before = await link(email);
    await pool.query('UPDATE organizations SET require_sso = true WHERE id = $1', [eva.user.primaryOrgId]);
    await forgot(email);
    const m = await mailTo(email, 2);
    expect(m.token).toBe('');
    expect([m.subject, m.text]).toEqual(['Cómo entras a chaggu', expect.stringContaining('A tu empresa solo se entra con Google o Microsoft')]);
    const { rows } = await pool.query('SELECT token_hash IS NULL AS none FROM password_resets WHERE user_id = $1 ORDER BY created_at', [eva.user.id]);
    expect(rows).toEqual([{ none: false }, { none: true }]);
    // El que había pedido antes tampoco.
    await dead(before, { status: 403, code: 'reset_sso_only' });
    expect(await alive(eva)).toBe(true);
  });

  it('a quien entra con Google se le dice, y si quiere puede ponerse una', async () => {
    const email = at('fabio');
    await sso.resolveUser({ provider: 'google', subject: `g-${randomUUID()}`, tenant: null, email, emailVerified: true, domainProof: null, name: 'Fabio' }, {});
    await forgot(email, undefined, 'en-US,en;q=0.9');
    const m = await mailTo(email);
    expect(m.text).toMatch(/sign in with Google/i);
    await resetPassword({ token: m.token, password: NEW, device: device() });
    expect(await login(email, NEW)).toBe('sirvió');
    // Su Google sigue siendo suyo: solo se quita lo de una cuenta que nadie había probado.
    expect((await pool.query("SELECT 1 FROM user_identities i JOIN users u ON u.id = i.user_id WHERE u.email = $1 AND i.provider = 'google'", [email])).rowCount).toBe(1);
  });

  it('si la cuenta la abrió otro con un correo ajeno, a quien sí tiene el buzón no le queda nadie más adentro', async () => {
    const domain = `ajeno-${run}.com`, email = at('gina', domain), intruder = await account(email), id = intruder.user.id, sub = `apple-${randomUUID()}`;
    await pool.query("INSERT INTO user_identities (provider, subject, user_id, email) VALUES ('apple',$1,$2,$3)", [sub, id, 'otro@privaterelay.appleid.com']);
    await pool.query("INSERT INTO apple_auth_tokens (id, subject_hash, user_id, encrypted_token) VALUES (gen_random_uuid(), sha256($1::bytea), $2, 'v1.a.b.c')", [Buffer.from(sub), id]);
    await pool.query("INSERT INTO mcp_tokens (user_id, name, token_hash, token_hint) VALUES ($1,'IA de otro', sha256($2::bytea), 'abcd')", [id, Buffer.from(randomUUID())]);
    await resetPassword({ token: await link(email), password: NEW, device: device() });
    const left = await pool.query(
      `SELECT (SELECT count(*)::int FROM user_identities WHERE user_id = $1) AS identities, (SELECT count(*)::int FROM mcp_tokens WHERE user_id = $1 AND revoked_at IS NULL) AS tokens,
              (SELECT revoke_pending FROM apple_auth_tokens WHERE subject_hash = sha256($2::bytea)) AS revoking`, [id, Buffer.from(sub)]);
    expect(left.rows).toEqual([{ identities: 0, tokens: 0, revoking: true }]);
    expect(await alive(intruder)).toBe(false);
    // Y el dominio de su empresa queda comprobado: lo escribió esta cuenta, y no hay nadie más adentro.
    expect((await pool.query('SELECT status FROM org_domains WHERE domain = $1', [domain])).rows).toEqual([{ status: 'email' }]);
  });

  it('una cuenta cerrada no recibe nada, y sin correos se dice la verdad y lo que sí sirve, igual para todos', async () => {
    const email = at('hugo'), hugo = await account(email), token = await link(email);
    await pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [hugo.user.id]);
    expect(await forgot(email)).toEqual({ ok: true });
    await expect(previewReset(token)).rejects.toMatchObject({ status: 404 });
    await new Promise((r) => setTimeout(r, 100));
    expect(mailsTo(email)).toHaveLength(1);
    mailOff();
    const says = (message: string) => Promise.all([email, at('nadie')].map((who) => expect(forgot(who)).rejects.toMatchObject({ status: 503, code: 'reset_unavailable', message })));
    await says('Por ahora chaggu no puede mandarte el enlace para cambiarla. Si el correo de tu cuenta es de Google o de Microsoft, entra con ese botón: no necesitas la contraseña.');
    // Solo se ofrece lo que ese servidor tiene.
    const { config } = await import('../src/config.ts'), was = [config.google.clientId, config.microsoft.clientId];
    try {
      Object.assign(config.google, { clientId: '' }); await says('Por ahora chaggu no puede mandarte el enlace para cambiarla. Si el correo de tu cuenta es de Microsoft, entra con ese botón: no necesitas la contraseña.');
      Object.assign(config.microsoft, { clientId: '' }); await says('Por ahora chaggu no puede mandarte el enlace para cambiarla.');
    } finally { Object.assign(config.google, { clientId: was[0] }); Object.assign(config.microsoft, { clientId: was[1] }); }
  });
});

describe.skipIf(!localDb || !process.env.API_URL || !process.env.BREVO_FAKE)('olvidé mi contraseña, por el API', () => {
  it('las tres rutas: pedirla, ver de quién es y cambiarla; en la web la sesión queda en la cookie', async () => {
    const email = `ines.api.${run}@gmail.com`;
    expect((await call('/auth/signup', { body: { name: 'Inés', email, orgName: 'Inés', password: OLD, device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } } })).status).toBe(200);
    const { rows: [{ now }] } = await pool.query('SELECT now()');
    const ask = async (body: object, headers = {}) => {
      const res = await fetch(`${API}/api/v1/auth/password/forgot`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.250', ...headers }, body: JSON.stringify(body) });
      return [res.status, await res.json()];
    };
    expect(await ask({ email: email.toUpperCase(), lang: 'es' })).toEqual([200, { ok: true }]);
    expect(await ask({ email: `nadie.${run}@gmail.com` })).toEqual([200, { ok: true }]);
    expect((await call('/auth/password/forgot', { body: { email: 'esto no es un correo' } })).status).toBe(400);
    // Los pedidos de una misma conexión se cuentan juntos.
    expect((await pool.query('SELECT count(*)::int AS asked, count(DISTINCT ip_key)::int AS from FROM password_resets WHERE created_at >= $1', [now])).rows).toEqual([{ asked: 2, from: 1 }]);
    const got = async (n: number) => {
      for (let i = 0; i < 40; i++) {
        const mine = ((await (await fetch(`${process.env.BREVO_FAKE}/sent`)).json()) as any[]).filter((m) => m.to[0].email === email && m.tags.includes('password-reset'));
        if (mine.length >= n) return mine.at(-1);
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error(`no llegó el correo ${n} a ${email}`);
    };
    expect((await got(1)).subject).toBe('Cambia tu contraseña de chaggu');
    // Quien no dice el idioma lo recibe en el de su navegador.
    expect(await ask({ email }, { 'accept-language': 'en-US,en;q=0.9' })).toEqual([200, { ok: true }]);
    const last = await got(2), token = /\/clave\/([\w-]+)/.exec(last.textContent)![1]!;
    expect(last.subject).toBe('Change your chaggu password');
    const seen = await fetch(`${API}/api/v1/auth/password/reset/${token}`);
    expect([seen.status, seen.headers.get('cache-control'), await seen.json()]).toEqual([200, 'no-store', { email: 'i…@gmail.com' }]);
    expect((await call('/auth/password/reset', { body: { token, password: 'corta', device: device() } })).status).toBe(400);
    const res = await fetch(`${API}/api/v1/auth/password/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, password: NEW, device: device() }) });
    const body = await res.json() as any;
    expect([res.status, body.user.email, 'refreshToken' in body, /tc_rt=.*HttpOnly/i.test(res.headers.get('set-cookie') ?? '')]).toEqual([200, email, false, true]);
    expect((await call('/bootstrap', { token: body.accessToken })).status).toBe(200);
    expect((await call('/auth/password/reset', { body: { token, password: NEW, device: device('ios') } })).json.error.code).toBe('reset_used');
  });
});
