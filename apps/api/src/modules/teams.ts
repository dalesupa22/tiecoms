import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { TeamsConnectionDTO } from '@tiecoms/contracts';
import { config } from '../config.ts';
import { audit, pool, tx, type Tx } from '../db.ts';
import { ApiError, badRequest, notFound } from '../errors.ts';

/**
 * La cuenta de Microsoft Teams de cada quien (docs/TEAMS.md): conectarla, renovar su permiso y pedirle cosas a Microsoft Graph. Qué se
 * hace con sus chats está en teams-people.ts.
 * - Se conecta con OAuth: la misma app «Chaggu» de Entra y la misma dirección de vuelta que el inicio de sesión; el state `teams_` la
 *   distingue. Permisos delegados: User.Read y Chat.ReadWrite.
 * - Chats y mensajes se leen EN VIVO y no se guardan: quedan solo los permisos (cifrados) y la conexión a medias, de un solo uso.
 * - Lo que se responde sale de la cuenta de la persona. Es la API oficial.
 * - Las cuentas personales de Microsoft (hotmail, outlook.com) no tienen API de chats: se entra por /organizations.
 */

const FLOW_TTL_MIN = 10;
const CONFIRM_TTL_SECONDS = 120;
const sha = (s: string) => createHash('sha256').update(s).digest();
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');
const token = (n = 32) => randomBytes(n).toString('base64url');
const env = (k: string, d = '') => process.env[k] ?? d;
const base = (k: string, d: string) => env(k, d).replace(/\/$/, '');
const request = (url: string, init: RequestInit = {}, ms = 20_000) => fetch(url, { ...init, signal: AbortSignal.timeout(ms) });

export const teamsEnabled = () => process.env.TEAMS_ENABLED === 'true';
const OFF_REASON = 'Teams en chaggu se activa pronto: estamos terminando los permisos con Microsoft.';
const configured = () => !!(config.microsoft.clientId && config.microsoft.clientSecret);
const missing = () => (!teamsEnabled() ? OFF_REASON : configured() ? null : 'Falta MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET en el servidor');

export const TEAMS_SCOPE = 'openid email profile offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Chat.ReadWrite';
const authUrl = () => base('TEAMS_MS_AUTH', 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize');
const tokenUrl = () => base('TEAMS_MS_TOKEN', 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token');
export const graph = () => base('TEAMS_MS_API', 'https://graph.microsoft.com/v1.0');
const ssoRedirect = () => `${config.apiPublicOrigin}/api/v1/auth/microsoft/callback`;

// ---------- Los permisos, cifrados (llave propia, derivada como la del correo) ----------
const KEY = createHash('sha256').update(`chaggu:teams:${process.env.TEAMS_TOKEN_KEY ?? config.jwtSecret}`).digest();
function seal(v: string | null | undefined): Buffer | null {
  if (!v) return null;
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
function open(b: Buffer | null): string | null {
  if (!b) return null;
  const d = createDecipheriv('aes-256-gcm', KEY, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// ---------- Proveedor ----------
class ProviderError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }
interface Tokens { access: string; refresh: string | null; expiresIn: number; scope: string; tenantId: string | null }
interface Me { id: string; displayName: string | null; email: string | null }

async function form(body: Record<string, string>) {
  const res = await request(tokenUrl(), { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status, json?.error ?? 'token_failed', `HTTP ${res.status}`);
  return json;
}
function tenantOf(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try { return JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString()).tid ?? null; } catch { return null; }
}
const toTokens = (j: any, prev: string | null = null): Tokens => ({
  access: j.access_token, refresh: j.refresh_token ?? prev, expiresIn: Number(j.expires_in ?? 3600), scope: j.scope ?? '', tenantId: tenantOf(j.id_token),
});
/** Le pide algo a Graph. `at`: el permiso de esa persona. */
export async function api(at: string, url: string, init: RequestInit = {}): Promise<any> {
  const ask = () => request(url, { ...init, headers: { authorization: `Bearer ${at}`, ...(init.headers ?? {}) } });
  let res = await ask();
  // Cuando pide esperar y es poco, se espera: con 429 no hizo nada, así que repetirlo no manda un mensaje dos veces.
  if (res.status === 429) { const s = Number(res.headers.get('retry-after') ?? 1); if (s <= 4) { await new Promise((r) => setTimeout(r, Math.max(1, s) * 1000)); res = await ask(); } }
  if (res.status === 202 || res.status === 204) return {};
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status, j?.error?.code ?? 'provider_failed', `Microsoft respondió HTTP ${res.status}`);
  return j;
}
async function fetchMe(at: string): Promise<Me> {
  const m = await api(at, `${graph()}/me?$select=id,displayName,mail,userPrincipalName`);
  return { id: String(m.id), displayName: m.displayName ?? null, email: String(m.mail ?? m.userPrincipalName ?? '').toLowerCase() || null };
}

/**
 * De qué organización de Microsoft es un dominio de correo. Lo responde Microsoft sin cuenta ni permisos, y solo lo tiene la que probó que
 * es suyo: así se sabe si el correo que trae una cuenta de afuera es de verdad o lo escribió cualquiera.
 */
const tenants = new Map<string, { at: number; id: Promise<string | null> }>();
export function domainTenant(domain: string): Promise<string | null> {
  if (!/^[a-z0-9][a-z0-9.-]{0,250}\.[a-z]{2,24}$/.test(domain)) return Promise.resolve(null);
  const had = tenants.get(domain);
  if (had && Date.now() - had.at < 86_400_000) return had.id;
  if (tenants.size >= 5000) tenants.clear();
  const id = request(`${base('TEAMS_MS_LOGIN', 'https://login.microsoftonline.com')}/${domain}/v2.0/.well-known/openid-configuration`, {}, 5_000)
    .then(async (r) => (r.ok ? /\/([0-9a-f-]{36})\/v2\.0\/?$/.exec(String(((await r.json()) as any)?.issuer ?? ''))?.[1] ?? null : null))
    .catch(() => { tenants.delete(domain); return null; });
  tenants.set(domain, { at: Date.now(), id });
  return id;
}

// ---------- Conexión ----------
export async function connection(userId: string): Promise<TeamsConnectionDTO> {
  const why = missing();
  const r = (await pool.query('SELECT account_email, display_name, status FROM teams_connections WHERE user_id = $1', [userId])).rows[0];
  return { available: !why, unavailableReason: why, status: r ? r.status : 'none', accountEmail: r?.account_email ?? null, displayName: r?.display_name ?? null };
}

export async function startConnect(userId: string, opts: { platform: string; redirectScheme?: string | null; proofChallenge: string }) {
  const why = missing();
  if (why) throw new ApiError(503, 'provider_unavailable', why);
  const state = `teams_${token(32)}`;
  const verifier = token(48);
  await pool.query('DELETE FROM teams_flows WHERE expires_at < now()');
  await pool.query(
    `INSERT INTO teams_flows (state_hash, user_id, verifier, platform, native_scheme, proof_challenge, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(mins => $7))`,
    [sha(state), userId, verifier, opts.platform, opts.redirectScheme ?? null, opts.proofChallenge, FLOW_TTL_MIN],
  );
  const url = `${authUrl()}?${new URLSearchParams({
    client_id: config.microsoft.clientId, redirect_uri: ssoRedirect(), response_type: 'code', scope: TEAMS_SCOPE, prompt: 'select_account',
    state, code_challenge: s256(verifier), code_challenge_method: 'S256',
  })}`;
  return { url };
}
export const isTeamsState = (state: string | undefined) => !!state && state.startsWith('teams_');

function backTo(platform: string, scheme: string | null, params: Record<string, string>) {
  const q = new URLSearchParams({ teams: '1', ...params });
  if (platform === 'web' || platform === 'desktop') return `${config.publicOrigin}/teams?${q}`;
  return `${scheme || 'chaggu'}://teams/connected?${q}`;
}

/** El callback nunca activa credenciales: entrega un recibo que solo canjea el navegador que tiene la prueba. */
export async function finishConnect(query: Record<string, string | undefined>): Promise<string> {
  if (!teamsEnabled()) return backTo('web', null, { error: 'disabled' });
  const { rows } = await pool.query('DELETE FROM teams_flows WHERE state_hash = $1 RETURNING *', [sha(query.state ?? '')]);
  const flow = rows[0];
  if (!flow || new Date(flow.expires_at) < new Date()) return backTo('web', null, { error: 'expired' });
  const back = (p: Record<string, string>) => backTo(flow.platform, flow.native_scheme, p);
  if (query.error) {
    // AADSTS65001/90094: la organización exige que un administrador apruebe la app.
    const admin = /AADSTS(65001|90094|90095)/.test(query.error_description ?? '') || query.error === 'consent_required';
    return back({ error: query.error === 'access_denied' && !admin ? 'cancelled' : admin ? 'admin_consent' : 'denied' });
  }
  if (!query.code) return back({ error: 'no_code' });
  try {
    const tk = toTokens(await form({
      grant_type: 'authorization_code', code: query.code, code_verifier: flow.verifier, redirect_uri: ssoRedirect(),
      client_id: config.microsoft.clientId, client_secret: config.microsoft.clientSecret, scope: TEAMS_SCOPE,
    }));
    if (!tk.access) return back({ error: 'failed' });
    const me = await fetchMe(tk.access);
    const receipt = token(32);
    await pool.query('DELETE FROM teams_confirmations WHERE expires_at < now()');
    await pool.query(
      `INSERT INTO teams_confirmations (receipt_hash, user_id, proof_challenge, tokens_enc, expires_at)
       VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5))`,
      [sha(receipt), flow.user_id, flow.proof_challenge, seal(JSON.stringify({ tk, me })), CONFIRM_TTL_SECONDS],
    );
    return back({ receipt });
  } catch {
    // Los errores del proveedor pueden traer códigos o credenciales: nunca se registran.
    return back({ error: 'failed' });
  }
}

export async function confirmConnect(userId: string, input: { receipt: string; proofVerifier: string }) {
  if (!teamsEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const done = await tx(async (c) => {
    const { rows } = await c.query(
      'DELETE FROM teams_confirmations WHERE receipt_hash = $1 AND user_id = $2 AND proof_challenge = $3 AND expires_at > now() RETURNING *',
      [sha(input.receipt), userId, s256(input.proofVerifier)],
    );
    const p = rows[0];
    if (!p) throw new ApiError(409, 'teams_confirmation_invalid', 'La conexión venció o no pertenece a esta sesión. Conecta Teams de nuevo.');
    const { tk, me } = JSON.parse(open(p.tokens_enc)!) as { tk: Tokens; me: Me };
    const had = (await c.query('SELECT ms_user_id FROM teams_connections WHERE user_id = $1 FOR UPDATE', [userId])).rows[0]?.ms_user_id as string | undefined;
    await c.query(
      `INSERT INTO teams_connections (user_id, ms_user_id, tenant_id, account_email, display_name, scopes, access_token_enc, refresh_token_enc, expires_at, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9), 'active', now())
       ON CONFLICT (user_id) DO UPDATE SET ms_user_id = EXCLUDED.ms_user_id, tenant_id = EXCLUDED.tenant_id, account_email = EXCLUDED.account_email,
         display_name = EXCLUDED.display_name, scopes = EXCLUDED.scopes, access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc, expires_at = EXCLUDED.expires_at, status = 'active', updated_at = now(), generation = gen_random_uuid()`,
      [userId, me.id, tk.tenantId, me.email, me.displayName, tk.scope, seal(tk.access), seal(tk.refresh), Math.max(60, tk.expiresIn - 60)],
    );
    // Con otra cuenta de Microsoft, lo que decidí sobre los chats de la anterior ya no aplica.
    if (had && had !== me.id) await forgetChoices(c, userId);
    await audit(c, userId, 'teams.connected', { type: 'user', id: userId }, {});
    return { ok: true as const, accountEmail: me.email };
  });
  changed(userId);
  return done;
}

/** Qué chat de Teams va con cuál de chaggu y lo que di por resuelto. */
async function forgetChoices(c: Tx, userId: string) {
  await c.query('DELETE FROM teams_chat_links WHERE user_id = $1', [userId]);
  await c.query("DELETE FROM owed_done WHERE user_id = $1 AND channel = 'teams'", [userId]);
}
export async function disconnect(userId: string) {
  await tx(async (c) => {
    for (const table of ['teams_flows', 'teams_confirmations', 'teams_connections']) await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
    await forgetChoices(c, userId);
  });
  changed(userId);
  return { ok: true as const };
}

const watching = new Set<(userId: string) => void>();
/** Se conectó, se desconectó o cambió de cuenta: lo que se tenía en memoria ya no vale. */
export const onTeamsChange = (f: (userId: string) => void) => { watching.add(f); };
const changed = (userId: string) => watching.forEach((f) => f(userId));

const reconnect = () => new ApiError(409, 'reconnect_required', 'Vuelve a conectar Teams: el permiso venció o se revocó');
export interface Session { access: string; meId: string; meName: string | null; meEmail: string | null; tenantId: string | null }
async function session(userId: string): Promise<Session> {
  const r = (await pool.query('SELECT * FROM teams_connections WHERE user_id = $1', [userId])).rows[0];
  if (!r) throw new ApiError(409, 'not_connected', 'Conecta tu cuenta de Teams para ver tus chats');
  if (r.status === 'reconnect') throw reconnect();
  const out = (access: string): Session => ({ access, meId: r.ms_user_id, meName: r.display_name, meEmail: r.account_email, tenantId: r.tenant_id });
  if (r.expires_at && new Date(r.expires_at).getTime() > Date.now() + 30_000) return out(open(r.access_token_enc)!);
  const refresh = open(r.refresh_token_enc);
  const mark = () => pool.query("UPDATE teams_connections SET status = 'reconnect', updated_at = now() WHERE user_id = $1 AND generation = $2", [userId, r.generation]);
  if (!refresh) { await mark(); throw reconnect(); }
  try {
    const tk = toTokens(await form({ grant_type: 'refresh_token', refresh_token: refresh, client_id: config.microsoft.clientId, client_secret: config.microsoft.clientSecret, scope: TEAMS_SCOPE }), refresh);
    await pool.query(
      `UPDATE teams_connections SET access_token_enc = $3, refresh_token_enc = COALESCE($4, refresh_token_enc), expires_at = now() + make_interval(secs => $5), updated_at = now()
       WHERE user_id = $1 AND generation = $2`,
      [userId, r.generation, seal(tk.access), seal(tk.refresh), Math.max(60, tk.expiresIn - 60)],
    );
    return out(tk.access);
  } catch (e) {
    if (e instanceof ProviderError && e.status >= 400 && e.status < 500) { await mark(); throw reconnect(); }
    throw new ApiError(502, 'provider_unreachable', 'Microsoft no respondió; inténtalo de nuevo');
  }
}
/** Hace algo con la cuenta de esa persona. Un permiso vencido queda en «reconectar» y los demás errores se dicen como son. */
export async function withTeams<T>(userId: string, fn: (s: Session) => Promise<T>): Promise<T> {
  if (!teamsEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  let s = await session(userId);
  for (let again = true; ; again = false) try { return await fn(s); } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof ProviderError) {
      // Microsoft puede dejar de aceptar un permiso antes de su hora: se renueva una vez antes de pedir que lo conecten de nuevo.
      if (e.status === 401 && again) { await pool.query('UPDATE teams_connections SET expires_at = now() WHERE user_id = $1', [userId]); s = await session(userId); continue; }
      if (e.status === 401) { await pool.query("UPDATE teams_connections SET status = 'reconnect', updated_at = now() WHERE user_id = $1", [userId]); throw reconnect(); }
      if (e.status === 403) throw new ApiError(403, 'teams_forbidden', 'Microsoft no dio permiso: la cuenta no tiene Teams o no aceptó todos los permisos. Vuelve a conectar.');
      if (e.status === 404) throw notFound('Chat de Teams');
      if (e.status === 429) throw new ApiError(429, 'provider_busy', 'Microsoft pidió esperar un momento. Inténtalo de nuevo.');
      if (e.status === 400) throw badRequest('Microsoft no aceptó la petición');
    }
    throw new ApiError(502, 'provider_unreachable', 'Microsoft no respondió; inténtalo de nuevo');
  }
}
