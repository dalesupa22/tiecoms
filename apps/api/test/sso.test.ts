/**
 * Inicio de sesión con Google / Microsoft y dominios de empresa.
 * Las reglas de identidad corren siempre; el flujo completo necesita una base de
 * pruebas (DATABASE_URL de tiecoms_test) y un proveedor falso con llaves locales.
 *   npx vitest run test/sso.test.ts   (con --env-file o variables exportadas)
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';

process.env.DATABASE_URL ??= 'postgres://nadie:nada@127.0.0.1:1/ninguna';
process.env.JWT_SECRET ??= 'x'.repeat(40);
process.env.GOOGLE_CLIENT_ID ??= 'google-test-client';
process.env.GOOGLE_CLIENT_SECRET ??= 'google-test-secret';
process.env.MICROSOFT_CLIENT_ID ??= 'ms-test-client';
process.env.MICROSOFT_CLIENT_SECRET ??= 'ms-test-secret';

const sso = await import('../src/modules/sso.ts');
const domains = await import('../src/modules/domains.ts');
const { pool } = await import('../src/db.ts');

const MS_TID = '11111111-2222-3333-4444-555555555555';

describe('reglas de identidad', () => {
  const g = sso.providers.google;
  const ms = sso.providers.microsoft;

  it('Google Workspace prueba el dominio; Gmail no', () => {
    const ws = g.identity({ iss: 'https://accounts.google.com', sub: '1', email: 'Ana@Acme.co', email_verified: true, hd: 'acme.co', name: 'Ana' });
    expect(ws).toMatchObject({ email: 'ana@acme.co', emailVerified: true, domainProof: { provider: 'google', tenant: 'acme.co' } });
    const gmail = g.identity({ iss: 'https://accounts.google.com', sub: '2', email: 'ana@gmail.com', email_verified: true });
    expect(gmail.domainProof).toBeNull();
    const unverified = g.identity({ iss: 'accounts.google.com', sub: '3', email: 'x@acme.co', email_verified: false, hd: 'acme.co' });
    expect(unverified).toMatchObject({ emailVerified: false, domainProof: null });
    expect(() => g.identity({ iss: 'https://evil.example', sub: '4', email: 'a@b.co' })).toThrow();
  });

  it('Microsoft: emisor del propio tenant, sin cuentas personales, correo solo con xms_edov', () => {
    const base = { iss: `https://login.microsoftonline.com/${MS_TID}/v2.0`, tid: MS_TID, oid: 'o1', name: 'Luis' };
    const ok = ms.identity({ ...base, email: 'luis@nexo.co', xms_edov: true });
    expect(ok).toMatchObject({ subject: `${MS_TID}:o1`, emailVerified: true, domainProof: { provider: 'microsoft', tenant: MS_TID } });
    // nOAuth: el correo sin xms_edov no sirve para vincular ni reclamar.
    expect(ms.identity({ ...base, email: 'ceo@banco.com' })).toMatchObject({ emailVerified: false, domainProof: null });
    expect(ms.identity({ ...base, preferred_username: 'luis@nexo.co' }).emailVerified).toBe(false);
    expect(() => ms.identity({ ...base, iss: 'https://login.microsoftonline.com/otro/v2.0' })).toThrow();
    const consumer = '9188040d-6c67-4c5b-b112-36a304b66dad';
    expect(() => ms.identity({ ...base, tid: consumer, iss: `https://login.microsoftonline.com/${consumer}/v2.0`, email: 'a@outlook.com' })).toThrow(/personales/);
  });

  it('el canje acepta el cuerpo de las apps iOS/Android (code_verifier)', async () => {
    const { SsoExchangeInput } = await import('@tiecoms/contracts');
    const v = 'a'.repeat(64);
    const device = { deviceId: 'dispositivo-1', name: 'iPhone', platform: 'ios', contract: '2026-09-23' };
    expect(SsoExchangeInput.parse({ code: 'c'.repeat(43), code_verifier: v, device }).codeVerifier).toBe(v);
    expect(SsoExchangeInput.parse({ code: 'c'.repeat(43), codeVerifier: v, device }).codeVerifier).toBe(v);
    expect(() => SsoExchangeInput.parse({ code: 'c'.repeat(43), code_verifier: 'corto', device })).toThrow();
  });

  it('dominios', () => {
    expect(domains.normalizeDomain(' https://www.Acme.co/contacto ')).toBe('acme.co');
    expect(() => domains.normalizeDomain('no es dominio')).toThrow();
    expect(domains.isPublicDomain('gmail.com')).toBe(true);
    expect(domains.isPublicDomain('acme.co')).toBe(false);
  });
});

// ---------- Flujo completo contra la base de pruebas ----------
const dbUp = await pool.query('SELECT 1').then(() => true, () => false);
const describeDb = dbUp && /tiecoms_test/.test(process.env.DATABASE_URL!) ? describe : describe.skip;

describeDb('flujo SSO con la base de pruebas', () => {
  const run = randomUUID().slice(0, 8);
  const issued = new Map<string, Record<string, unknown>>(); // código del proveedor → claims
  let key: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    key = pair.privateKey;
    const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
    for (const p of [sso.providers.google, sso.providers.microsoft]) {
      p.jwks = createLocalJWKSet({ keys: [jwk] });
      p.exchange = async (code) => {
        const claims = issued.get(code);
        if (!claims) throw new Error('código desconocido');
        return new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuedAt().setExpirationTime('5m').sign(key);
      };
    }
  });

  const pkce = () => {
    const verifier = randomBytes(32).toString('base64url');
    return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
  };

  /** Recorre start → proveedor → callback y devuelve lo que recibe el cliente. */
  async function roundTrip(provider: 'google' | 'microsoft', claims: Record<string, unknown>, extra: Record<string, string> = {}, platform = 'ios') {
    const { verifier, challenge } = pkce();
    const { url, state } = await sso.start(provider, { platform, code_challenge: challenge, code_challenge_method: 'S256', ...extra });
    const authorize = new URL(url);
    const idpCode = randomUUID();
    const aud = provider === 'google' ? process.env.GOOGLE_CLIENT_ID : process.env.MICROSOFT_CLIENT_ID;
    issued.set(idpCode, { ...claims, aud, nonce: authorize.searchParams.get('nonce') });
    const target = new URL(await sso.callback(provider, { code: idpCode, state }, state));
    return { target, verifier, platform };
  }

  const device = (platform: string) => ({ deviceId: randomUUID(), name: 'vitest', platform: platform as any, contract: '2026-09-23' });
  const google = (email: string, hd?: string) => ({ iss: 'https://accounts.google.com', sub: `g-${randomUUID()}`, email, email_verified: true, ...(hd ? { hd } : {}), name: 'Prueba SSO' });

  it('crea la cuenta y la empresa con dominio confirmado por Google Workspace', async () => {
    const domain = `acme-${run}.co`;
    const { target, verifier } = await roundTrip('google', google(`ana@${domain}`, domain), { org_name: `Acme ${run}` });
    expect(target.protocol).toBe('tiecoms:');
    const code = target.searchParams.get('code')!;
    const auth = await sso.exchange({ code, codeVerifier: verifier, device: device('ios') });
    expect(auth.user.email).toBe(`ana@${domain}`);
    expect(auth.refreshToken).toBeTruthy();
    const d = await pool.query('SELECT status FROM org_domains WHERE domain = $1', [domain]);
    expect(d.rows[0].status).toBe('idp');
    // Un solo uso.
    await expect(sso.exchange({ code, codeVerifier: verifier, device: device('ios') })).rejects.toThrow();
  });

  it('el código exige el verifier y la plataforma del cliente que empezó, y se quema al primer intento', async () => {
    const { target, verifier } = await roundTrip('google', google(`beto.${run}@gmail.com`));
    const code = target.searchParams.get('code')!;
    await expect(sso.exchange({ code, codeVerifier: pkce().verifier, device: device('ios') })).rejects.toThrow(/dispositivo/);
    await expect(sso.exchange({ code, codeVerifier: verifier, device: device('ios') })).rejects.toThrow(/ya no es válido/);
    const other = await roundTrip('google', google(`beto2.${run}@gmail.com`));
    await expect(sso.exchange({ code: other.target.searchParams.get('code')!, codeVerifier: other.verifier, device: device('android') })).rejects.toThrow(/plataforma/);
  });

  it('otra persona del mismo dominio no crea una empresa duplicada', async () => {
    const domain = `nexo-${run}.co`;
    const first = await roundTrip('google', google(`uno@${domain}`, domain));
    expect(first.target.searchParams.get('code')).toBeTruthy();
    // Migration 045 changed the default to auto; exercise invite policy explicitly.
    await pool.query(`UPDATE organizations SET join_policy = 'invite' WHERE id = (SELECT org_id FROM org_domains WHERE domain = $1)`, [domain]);
    const second = await roundTrip('google', google(`dos@${domain}`, domain), {}, 'web');
    expect(second.target.origin + second.target.pathname).toMatch(/\/auth\/sso$/);
    expect(second.target.searchParams.get('error')).toBe('domain_claimed');
    // Con unión automática, entra como miembro de esa empresa.
    await pool.query(`UPDATE organizations SET join_policy = 'auto' WHERE id = (SELECT org_id FROM org_domains WHERE domain = $1)`, [domain]);
    const third = await roundTrip('google', google(`tres@${domain}`, domain));
    const auth = await sso.exchange({ code: third.target.searchParams.get('code')!, codeVerifier: third.verifier, device: device('ios') });
    const firstOrg = await pool.query('SELECT org_id FROM org_domains WHERE domain = $1', [domain]);
    expect(auth.user.primaryOrgId).toBe(firstOrg.rows[0].org_id);
  });

  it('Microsoft sin dominio verificado no crea ni vincula cuentas', async () => {
    const claims = { iss: `https://login.microsoftonline.com/${MS_TID}/v2.0`, tid: MS_TID, oid: randomUUID(), email: `ceo@banco-${run}.com` };
    const r = await roundTrip('microsoft', claims);
    expect(r.target.searchParams.get('error')).toBe('sso_email_unverified');
    const ok = await roundTrip('microsoft', { ...claims, oid: randomUUID(), xms_edov: true });
    expect(ok.target.searchParams.get('code')).toBeTruthy();
  });

  it('la misma identidad vuelve a la misma cuenta', async () => {
    const claims = google(`carla.${run}@gmail.com`);
    const a = await roundTrip('google', claims);
    const b = await roundTrip('google', { ...claims, email: `carla.nuevo.${run}@gmail.com` });
    const ua = await sso.exchange({ code: a.target.searchParams.get('code')!, codeVerifier: a.verifier, device: device('ios') });
    const ub = await sso.exchange({ code: b.target.searchParams.get('code')!, codeVerifier: b.verifier, device: device('ios') });
    expect(ub.user.id).toBe(ua.user.id);
  });

  it('si la cuenta tenía una contraseña y nadie había probado el correo, deja de servir y a quien entra se le avisa una vez', async () => {
    const email = `clave.${run}@gmail.com`, claims = google(email), { login, signup } = await import('../src/modules/auth.ts');
    const old = await signup({ name: 'Clave', email, password: 'clave-segura-123', orgName: 'Clave', device: device('web') } as any);
    const enter = async (x: Record<string, unknown>) => { const r = await roundTrip('google', x, {}, 'web'); return sso.exchange({ code: r.target.searchParams.get('code')!, codeVerifier: r.verifier, device: device('web') }); };
    const back = await enter(claims);
    expect([back.user.id, back.notice]).toEqual([old.user.id, 'password_cleared']);
    await expect(login({ email, password: 'clave-segura-123', device: device('web') } as any)).rejects.toMatchObject({ status: 401, message: 'Correo o contraseña incorrectos. Si entraste con Google o Microsoft, usa ese botón.', details: { reason: 'wrong_login', how: 'Google/Microsoft' } });
    await expect(login({ email: `nadie.${run}@gmail.com`, password: 'clave-segura-123', device: device('web') } as any)).rejects.toMatchObject({ status: 401, message: 'Correo o contraseña incorrectos. Si entraste con Google o Microsoft, usa ese botón.', details: { reason: 'wrong_login', how: 'Google/Microsoft' } });
    // La segunda vez ya no, ni a quien abre su cuenta con Google.
    for (const x of [claims, google(`primera.${run}@gmail.com`)]) expect(await enter(x)).not.toHaveProperty('notice');
    // Con el correo ya probado, Google se suma y la contraseña sigue.
    const proven = `probado.${run}@gmail.com`;
    await signup({ name: 'Probado', email: proven, password: 'clave-segura-123', orgName: 'Probado', device: device('web') } as any);
    await pool.query('UPDATE users SET email_verified_at = now() WHERE email = $1', [proven]);
    expect(await enter(google(proven))).not.toHaveProperty('notice');
    expect((await login({ email: proven, password: 'clave-segura-123', device: device('web') } as any)).user.email).toBe(proven);
  });

  it('a quien invitaron por correo y llega sin el enlace se le lleva a ese grupo; si iba a otra parte, a esa', async () => {
    const { createGroup } = await import('../src/modules/groups.ts'), { CreateGroupInput } = await import('@tiecoms/contracts');
    const boss = `jefa-${run}.co`, r = await roundTrip('google', google(`jefa@${boss}`, boss)), owner = await sso.exchange({ code: r.target.searchParams.get('code')!, codeVerifier: r.verifier, device: device('ios') });
    process.env.SIGNUP_MODE = 'corporate';
    try {
      const who = ['mario', 'marta', 'mateo'].map((x) => `${x}.${run}@gmail.com`);
      const g = await createGroup(owner.user.id, CreateGroupInput.parse({ name: 'Obra', target: { kind: 'org' }, memberIds: [], inviteEmails: who }));
      const lands = async (email: string, extra: Record<string, string>) => (await roundTrip('google', google(email), extra, 'web')).target.searchParams.get('next');
      expect([await lands(who[0]!, {}), await lands(who[1]!, { next: '/' }), await lands(who[2]!, { next: '/tasks' })]).toEqual([`/c/${g.conversationId}`, `/c/${g.conversationId}`, '/tasks']);
      // En un celular el rechazo dice qué hacer ahí.
      const no = async (platform: string) => (await roundTrip('google', google(`sola.${run}@gmail.com`), {}, platform)).target.searchParams;
      expect([(await no('ios')).get('error'), (await no('ios')).get('message')?.includes('navegador del celular'), (await no('web')).get('message')?.includes('celular')]).toEqual(['work_email_needed', true, false]);
    } finally { delete process.env.SIGNUP_MODE; }
  });

  it('lo vencido del ingreso se borra solo', async () => {
    await pool.query(`INSERT INTO password_resets (email_key, ip_key, expires_at, created_at) VALUES ('viejo-${run}','x', now() - interval '8 days', now() - interval '8 days'), ('nuevo-${run}','x', now(), now())`);
    await pool.query(`INSERT INTO signup_confirmations (email, name, password_hash, token_hash, expires_at) VALUES ('viejo.${run}@acme.co','V','h',$1, now() - interval '31 days'), ('nuevo.${run}@acme.co','N','h',$2, now() - interval '1 day')`, [randomBytes(32), randomBytes(32)]);
    await sso.cleanupExpired();
    expect((await pool.query("SELECT email_key FROM password_resets WHERE email_key LIKE $1", [`%-${run}`])).rows).toEqual([{ email_key: `nuevo-${run}` }]);
    expect((await pool.query("SELECT email::text FROM signup_confirmations WHERE email::text LIKE $1", [`%.${run}@acme.co`])).rows).toEqual([{ email: `nuevo.${run}@acme.co` }]);
  });

  it('las apps nuevas vuelven a chaggu:// y las anteriores a tiecoms://', async () => {
    const nuevo = await roundTrip('google', google(`nuevo.${run}@gmail.com`), { redirect_scheme: 'chaggu' });
    expect(`${nuevo.target.protocol}//${nuevo.target.host}${nuevo.target.pathname}`).toBe('chaggu://auth/callback');
    expect(nuevo.target.searchParams.get('code')).toBeTruthy();
    const viejo = await roundTrip('google', google(`viejo.${run}@gmail.com`));
    expect(`${viejo.target.protocol}//${viejo.target.host}${viejo.target.pathname}`).toBe('tiecoms://auth/callback');
    const { challenge } = pkce();
    await expect(sso.start('google', { platform: 'ios', code_challenge: challenge, code_challenge_method: 'S256', redirect_scheme: 'https' })).rejects.toThrow();
  });

  it('con SIGNUP_INVITE_ONLY solo nacen cuentas con invitación; las existentes siguen entrando', async () => {
    const domain = `uniandes-${run}.edu.co`;
    const ms = (email: string, oid = randomUUID()) => ({ iss: `https://login.microsoftonline.com/${MS_TID}/v2.0`, tid: MS_TID, oid, email, xms_edov: true, name: 'James' });
    // Antes de la pausa: la dueña crea la empresa.
    const owner = await roundTrip('google', google(`duena@${domain}`, domain), { org_name: `Uniandes ${run}` });
    const ownerAuth = await sso.exchange({ code: owner.target.searchParams.get('code')!, codeVerifier: owner.verifier, device: device('ios') });
    const ownerOid = randomUUID();
    const before = await roundTrip('microsoft', ms(`luisa.${run}@gmail.com`, ownerOid), { org_name: `Otra ${run}` });
    expect(before.target.searchParams.get('code')).toBeTruthy();
    process.env.SIGNUP_INVITE_ONLY = 'true';
    try {
      // Sin invitación: no se crea nada.
      const paused = await roundTrip('microsoft', ms(`nadie.${run}@gmail.com`), { org_name: `Nueva ${run}` }, 'web');
      expect(paused.target.searchParams.get('error')).toBe('signup_paused');
      expect((await pool.query('SELECT 1 FROM users WHERE email = $1', [`nadie.${run}@gmail.com`])).rowCount).toBe(0);
      // La cuenta que ya existía entra igual.
      const back = await roundTrip('microsoft', ms(`luisa.${run}@gmail.com`, ownerOid));
      expect(back.target.searchParams.get('code')).toBeTruthy();
      // Con la invitación de la empresa (ligada a su correo) sí entra, a esa empresa.
      const token = randomBytes(24).toString('base64url');
      await pool.query(
        `INSERT INTO org_invitations (token_hash, org_id, invited_by, email, expires_at)
         VALUES (sha256($1::bytea), $2, $3, $4, now() + interval '1 day')`,
        [Buffer.from(token), ownerAuth.user.primaryOrgId, ownerAuth.user.id, `james@${domain}`],
      );
      const other = await roundTrip('microsoft', ms(`intruso@${domain}`), { org: token }, 'web');
      expect(other.target.searchParams.get('error')).toBeTruthy();
      const invited = await roundTrip('microsoft', ms(`james@${domain}`), { org: token });
      const auth = await sso.exchange({ code: invited.target.searchParams.get('code')!, codeVerifier: invited.verifier, device: device('ios') });
      expect(auth.user.primaryOrgId).toBe(ownerAuth.user.primaryOrgId);
      // Registro con contraseña sin invitación: pausado.
      const { signup } = await import('../src/modules/auth.ts');
      await expect(signup({ name: 'X', email: `x.${run}@gmail.com`, password: 'clave-segura-123', orgName: 'X', device: device('web') } as any)).rejects.toMatchObject({ code: 'signup_paused' });
    } finally {
      delete process.env.SIGNUP_INVITE_ONLY;
    }
  });

  it('al volver trae el código y el motivo, no solo un texto; y lo que no cuadra no dice que la contraseña está mal', async () => {
    process.env.SIGNUP_INVITE_ONLY = 'true';
    try {
      const unproven = { iss: `https://login.microsoftonline.com/${MS_TID}/v2.0`, tid: MS_TID, oid: randomUUID(), email: `ceo@pausa-${run}.com` };
      const q = (await roundTrip('microsoft', unproven, {}, 'web')).target.searchParams;
      expect([q.get('error'), q.get('reason'), /[Cc]rea tu cuenta/.test(q.get('message')!)]).toEqual(['signup_paused', 'sso_paused', false]);
    } finally { delete process.env.SIGNUP_INVITE_ONLY; }
    const bad = (await roundTrip('google', { ...google(`mal.${run}@gmail.com`), iss: 'https://otro.example' }, {}, 'web')).target.searchParams;
    expect([bad.get('error'), bad.has('reason')]).toEqual(['sso_failed', false]);
  });

  it('a quien se pasa del tope se le devuelve a la entrada, en la web o en su app', () => {
    const at = (q: unknown) => { const u = new URL(sso.tooMany(q)); return [`${u.protocol}//${u.host}${u.pathname}`, u.searchParams.get('error'), u.searchParams.get('message')!.includes('Espera un minuto')]; };
    expect(at({ platform: 'web' })[0]).toMatch(/\/auth\/sso$/);
    expect([at({ platform: 'ios', redirect_scheme: 'chaggu' }), at({ platform: 'android' })]).toEqual([['chaggu://auth/callback', 'rate_limited', true], ['tiecoms://auth/callback', 'rate_limited', true]]);
    // Nada de lo que venga en la dirección decide a dónde se vuelve.
    for (const q of [undefined, {}, { platform: 'https://malo.example', redirect_scheme: 'https' }, { platform: ['web', 'x'] }]) expect(at(q)).toEqual(at({ platform: 'web' }));
  });

  it('el state debe volver al mismo navegador', async () => {
    const { challenge } = pkce();
    const { state } = await sso.start('google', { platform: 'ios', code_challenge: challenge, code_challenge_method: 'S256' });
    const target = new URL(await sso.callback('google', { code: 'x', state }, 'otra-cookie'));
    expect(target.searchParams.get('error')).toBe('sso_state');
  });

  it('rechaza next externo y PKCE que no sea S256', async () => {
    const { challenge } = pkce();
    await expect(sso.start('google', { platform: 'web', code_challenge: challenge, code_challenge_method: 'S256', next: '//evil.example' })).rejects.toThrow();
    await expect(sso.start('google', { platform: 'web', code_challenge: challenge, code_challenge_method: 'plain' })).rejects.toThrow();
  });
});
