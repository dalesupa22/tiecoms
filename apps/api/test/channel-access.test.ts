/**
 * A quién le salen Gmail, Outlook y Teams, y la aprobación del administrador en Microsoft (CH140, docs/CORREO.md). Necesita el API (API_URL)
 * con su base (DATABASE_URL), MAIL_ENABLED y TEAMS_ENABLED en true y test/fake-teams.mjs (FAKE_TEAMS). La lista de empresas se prueba con los
 * módulos, en este proceso: al API de las pruebas no se le pone. Es un Microsoft falso: esto NO prueba una aprobación de verdad.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import { bootstrap } from '../src/modules/bootstrap.ts';
import { CLOSED, canUse, channelsOf, connectError } from '../src/modules/channel-access.ts';
import * as mailbox from '../src/modules/mailbox.ts';
import * as meetings from '../src/modules/meetings.ts';
import * as teams from '../src/modules/teams.ts';

const API = process.env.API_URL ?? 'http://localhost:3097', FAKE = process.env.FAKE_TEAMS ?? 'http://localhost:59398', run = randomUUID().slice(0, 8);
interface Actor { token: string; id: string; orgId: string }
const ip = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function signup(name: string, email?: string): Promise<Actor> {
  const res = await fetch(`${API}/api/v1/auth/signup`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip() }, body: JSON.stringify({
    name, email: email ?? `${name.toLowerCase().replace(/\s/g, '.')}.ca.${run}@example.com`, password: 'clave-segura-123', orgName: `${name} SAS ${run}`, device: { deviceId: randomUUID(), name: 'vitest', platform: 'web' } }) });
  const j: any = await res.json(); expect(res.status).toBe(200);
  return { token: j.accessToken, id: j.user.id, orgId: j.user.primaryOrgId };
}
const verified = (a: Actor) => pool.query('UPDATE users SET email_verified_at = now() WHERE id = $1', [a.id]);
const all = { google: true, microsoft: true, teams: true }, none = { google: false, microsoft: false, teams: false }, ms = { google: false, microsoft: true, teams: true };
const only = (...orgs: string[]) => { process.env.CHANNELS_ORGS = orgs.join(','); };
const proof = { platform: 'web', proofChallenge: createHash('sha256').update('x').digest('base64url') };
const go = (path: string, cookie?: string) => fetch(`${API}/api/v1/auth/microsoft/${path}`, { redirect: 'manual', headers: { 'x-forwarded-for': ip(), ...(cookie ? { cookie } : {}) } });
const to = (r: Response) => new URL(r.headers.get('location')!);

beforeAll(() => { process.env.MAIL_ENABLED = 'true'; process.env.TEAMS_ENABLED = 'true'; process.env.MICROSOFT_CLIENT_ID ??= 'x'; });
afterEach(() => { delete process.env.CHANNELS_ORGS; });
afterAll(async () => { await pool.end(); });

describe('por qué volvió sin conectar', () => {
  it('distingue al que cerró, al que necesita a su administrador y lo demás', () => {
    expect(connectError({ error: 'access_denied' })).toBe('cancelled');
    expect(connectError({ error: 'access_denied', error_description: 'AADSTS65004: User declined to consent' })).toBe('cancelled');
    for (const code of ['65001', '90094', '90095']) expect(connectError({ error: 'access_denied', error_description: `AADSTS${code}: requires admin` })).toBe('admin_consent');
    expect(connectError({ error: 'consent_required' })).toBe('admin_consent');
    expect(connectError({ error: 'server_error', error_description: 'AADSTS90033' })).toBe('denied');
  });
});

describe('a quién le sale', () => {
  let ana: Actor, beto: Actor, caro: Actor;
  beforeAll(async () => {
    [ana, beto, caro] = [await signup('Ana Adentro'), await signup('Beto Afuera'), await signup('Caro Suspendida')];
    await pool.query("INSERT INTO organization_memberships (org_id, user_id, role, suspended_at) VALUES ($1,$2,'member', now())", [ana.orgId, caro.id]);
  });

  it('sin lista, a todo el mundo', async () => {
    expect([await channelsOf(ana.id), await channelsOf(beto.id)]).toEqual([all, all]);
    expect((await bootstrap(beto.id)).features).toMatchObject({ mail: true, mailbox: true, teams: true });
  });
  it('con lista, solo a la gente activa de esas empresas; mal escrita, a nadie', async () => {
    only(` ${ana.orgId.toUpperCase()} `, randomUUID());
    expect([await channelsOf(ana.id), await channelsOf(beto.id), await channelsOf(caro.id), await channelsOf(randomUUID())]).toEqual([all, none, none, none]);
    only('xertify');
    expect(await channelsOf(ana.id)).toEqual(none);
  });
  it('a quien no le sale: ni botón ni conexión, pero sí ve lo que le llevan al chat', async () => {
    only(ana.orgId);
    expect((await bootstrap(beto.id)).features).toMatchObject({ mail: true, mailbox: false, teams: false });
    expect((await bootstrap(ana.id)).features).toMatchObject({ mail: true, mailbox: true, teams: true });
    expect((await mailbox.listConnections(beto.id)).map((c) => [c.provider, c.available, c.closed, c.unavailableReason])).toEqual([['google', false, true, CLOSED], ['microsoft', false, true, CLOSED]]);
    expect(await teams.connection(beto.id)).toMatchObject({ available: false, closed: true, unavailableReason: CLOSED });
    await expect(mailbox.startConnect(beto.id, 'google', proof)).rejects.toMatchObject({ status: 403, code: 'provider_closed' });
    await expect(teams.startConnect(beto.id, proof)).rejects.toMatchObject({ status: 403, code: 'provider_closed' });
    expect((await pool.query('SELECT 1 FROM mail_flows WHERE user_id = $1 UNION ALL SELECT 1 FROM teams_flows WHERE user_id = $1', [beto.id])).rowCount).toBe(0);
  });
  it('quien ya lo tenía conectado lo conserva', async () => {
    only(ana.orgId);
    await pool.query("INSERT INTO mail_connections (user_id, provider, account_email, status) VALUES ($1,'google',$2,'active')", [beto.id, `beto@${run}.example`]);
    expect(await channelsOf(beto.id)).toEqual({ google: true, microsoft: false, teams: false });
    // El otro, que no se le abrió, ni se nombra.
    expect((await mailbox.listConnections(beto.id)).map((c) => [c.provider, c.available, c.status])).toEqual([['google', true, 'active']]);
    expect((await bootstrap(beto.id)).features).toMatchObject({ mailbox: true, teams: false });
  });
});

describe('el administrador aprueba', () => {
  const start = async () => { const r = await go('approve'); return { url: to(r), cookie: r.headers.get('set-cookie')!.split(';')[0]!, raw: r.headers.get('set-cookie')! }; };
  const saved = async (t: string) => (await pool.query('SELECT 1 FROM ms_approvals WHERE tenant_id = $1', [t])).rowCount === 1;
  const cb = (q: Record<string, string>) => `callback?${new URLSearchParams(q)}`;

  it('sin cuenta: lo lleva a Microsoft a pedir de una vez el correo, Teams y el calendario', async () => {
    const { url, cookie, raw } = await start(), q = url.searchParams;
    expect(`${url.origin}${url.pathname}`).toBe('https://login.microsoftonline.com/organizations/v2.0/adminconsent');
    expect(q.get('scope')!.split(' ').sort()).toEqual(['Calendars.ReadWrite', 'Chat.ReadWrite', 'Mail.ReadWrite', 'Mail.Send', 'User.Read'].map((x) => `https://graph.microsoft.com/${x}`).concat(['email', 'offline_access', 'openid', 'profile']).sort());
    expect(q.get('redirect_uri')).toMatch(/\/api\/v1\/auth\/microsoft\/callback$/); expect(q.get('client_secret')).toBeNull();
    expect(q.get('state')).toMatch(/^admin_[\w-]{43}$/); expect(cookie).toBe(`tc_ms_admin=${q.get('state')}`); expect(raw).toMatch(/HttpOnly/i); expect(raw).toMatch(/SameSite=Lax/i);
  });
  it('solo vale en el navegador que empezó, y con un sí de verdad', async () => {
    const t = randomUUID(), { url, cookie } = await start(), state = url.searchParams.get('state')!, yes = { admin_consent: 'True', tenant: t, state };
    const error = async (q: Record<string, string>, c?: string) => { const u = to(await go(cb(q), c)); return [u.pathname, u.searchParams.get('error'), u.searchParams.get('ok')]; };
    expect(await error(yes)).toEqual(['/microsoft', 'expired', null]);
    expect(await error({ ...yes, state: `admin_${randomBytes(32).toString('base64url')}` }, cookie)).toEqual(['/microsoft', 'expired', null]);
    // Al negarse, Microsoft también manda admin_consent=True.
    expect(await error({ ...yes, error: 'consent_required', error_description: 'AADSTS65004: The resource owner denied the request' }, cookie)).toEqual(['/microsoft', 'cancelled', null]);
    expect(await error({ state, error: 'access_denied' }, cookie)).toEqual(['/microsoft', 'cancelled', null]);
    expect(await error({ state, error: 'server_error' }, cookie)).toEqual(['/microsoft', 'failed', null]);
    expect(await error({ ...yes, tenant: 'x' }, cookie)).toEqual(['/microsoft', 'failed', null]);
    expect(await error({ ...yes, admin_consent: 'False' }, cookie)).toEqual(['/microsoft', 'failed', null]);
    expect(await saved(t)).toBe(false);
    const r = await go(cb(yes), cookie);
    expect([to(r).pathname, to(r).searchParams.get('ok')]).toEqual(['/microsoft', '1']); expect(r.headers.get('set-cookie')).toMatch(/tc_ms_admin=;/);
    expect(await saved(t)).toBe(true);
    // Otra vez, igual de bien.
    expect(await error(yes, cookie)).toEqual(['/microsoft', null, '1']);
  });
  it('a su gente se le abren Outlook y Teams, no Gmail; a quien no comprobó su correo, no', async () => {
    const T = randomUUID(), SUR = `sur-ca-${run}.example`, OTRO = `otro-ca-${run}.example`;
    await fetch(`${FAKE}/world`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ me: { id: `w-${run}`, name: 'X', email: `x@${SUR}` }, domains: { [SUR]: T } }) });
    const [eva, ivo, luz, sam] = [await signup('Eva Sur', `eva@${SUR}`), await signup('Ivo Sinprobar', `ivo@${SUR}`), await signup('Luz Otra', `luz@${OTRO}`), await signup('Sam Entra')];
    await verified(eva); await verified(luz); await pool.query('UPDATE users SET email_verified_at = NULL WHERE id = $1', [ivo.id]);
    // Sam entró a chaggu con su cuenta de Microsoft de esa organización, aunque su correo sea otro.
    await pool.query("INSERT INTO user_identities (provider, subject, user_id, tenant_id) VALUES ('microsoft',$1,$2,$3)", [`${T}:${randomUUID()}`, sam.id, T]);
    only(randomUUID());
    expect(await channelsOf(sam.id)).toEqual(none);
    const { url, cookie } = await start();
    expect(to(await go(cb({ admin_consent: 'True', tenant: T, state: url.searchParams.get('state')! }), cookie)).searchParams.get('ok')).toBe('1');
    // Al aprobar, el API averigua los dominios de la gente que ya está.
    for (let n = 0; n < 40 && !(await canUse(eva.id, 'teams')); n++) await new Promise((r) => setTimeout(r, 100));
    expect([await channelsOf(eva.id), await channelsOf(sam.id), await channelsOf(ivo.id), await channelsOf(luz.id)]).toEqual([ms, ms, none, none]);
    expect((await mailbox.listConnections(eva.id)).map((c) => [c.provider, c.available])).toEqual([['microsoft', true]]);
    expect((await bootstrap(eva.id)).features).toMatchObject({ mailbox: true, teams: true });
  });
});

describe('Outlook y el calendario también lo dicen', () => {
  it('cuando la empresa pide un administrador, se vuelve con ese motivo', async () => {
    const a = await signup('Rita Correo'), post = async (path: string) => (await (await fetch(`${API}/api/v1${path}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${a.token}`, 'x-forwarded-for': ip() }, body: JSON.stringify(proof) })).json()) as any;
    const why = { error: 'access_denied', error_description: 'AADSTS90094: The grant requires admin permission.' };
    const mail = new URL((await post('/mail/connect/microsoft')).url), back = to(await go(cbOf(mail, why)));
    expect([back.pathname, back.searchParams.get('provider'), back.searchParams.get('error')]).toEqual(['/correo', 'microsoft', 'admin_consent']);
  });
});
describe('la app de escritorio', () => {
  it('vuelve a la pantalla donde empezó, en correo, Teams y reuniones', async () => {
    const a = await signup('Dario Mac'), from = { ...proof, platform: 'desktop' }, no = (url: string) => ({ state: new URL(url).searchParams.get('state')!, error: 'access_denied' });
    process.env.MEETINGS_ENABLED = 'true';
    expect(await mailbox.finishConnect(no((await mailbox.startConnect(a.id, 'microsoft', from)).url), 'microsoft')).toBe('chaggu://correo?mail=1&provider=microsoft&error=cancelled');
    expect(await teams.finishConnect(no((await teams.startConnect(a.id, from)).url))).toBe('chaggu://teams?teams=1&error=cancelled');
    expect(await meetings.finishConnect(no((await meetings.startConnect(a.id, 'microsoft', from)).url), 'microsoft')).toBe('chaggu://ajustes?provider=microsoft&error=cancelled');
  });
});
const cbOf = (u: URL, q: Record<string, string>) => `callback?${new URLSearchParams({ state: u.searchParams.get('state')!, ...q })}`;
