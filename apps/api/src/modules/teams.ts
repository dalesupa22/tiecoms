import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { TeamsChatDTO, TeamsConnectionDTO, TeamsMessageDTO } from '@tiecoms/contracts';
import { config } from '../config.ts';
import { audit, pool, tx } from '../db.ts';
import { ApiError, badRequest, notFound } from '../errors.ts';

/**
 * Microsoft Teams en chaggu (docs/TEAMS.md).
 * - Cada persona conecta su cuenta de trabajo o escuela con OAuth (misma app «Chaggu» de Entra y misma redirect URI
 *   que el inicio de sesión; el state `teams_` la distingue). Permisos delegados: User.Read y Chat.ReadWrite.
 * - Chats y mensajes se leen EN VIVO de Microsoft Graph con el token de la persona. No se guardan: solo el token
 *   (cifrado), el vuelo de un solo uso y lo que la persona decide en chaggu (teams_chat_prefs).
 * - Responder sale de la cuenta de la persona (POST /chats/{id}/messages). Es API oficial: no hay riesgo de suspensión.
 * - Las cuentas personales de Microsoft (hotmail, outlook.com) no tienen API de chats: el login es /organizations.
 */

const FLOW_TTL_MIN = 10;
const CONFIRM_TTL_SECONDS = 120;
const PAGE = 50;
const MSG_PAGE = 50;
const MAX_TEXT = 20_000;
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
const graph = () => base('TEAMS_MS_API', 'https://graph.microsoft.com/v1.0');
const ssoRedirect = () => `${config.apiPublicOrigin}/api/v1/auth/microsoft/callback`;

// ---------- Cifrado de tokens (llave propia, derivada como la del correo) ----------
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
async function api(at: string, url: string, init: RequestInit = {}): Promise<any> {
  const res = await request(url, { ...init, headers: { authorization: `Bearer ${at}`, ...(init.headers ?? {}) } });
  if (res.status === 202 || res.status === 204) return {};
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status, j?.error?.code ?? 'provider_failed', `Microsoft respondió HTTP ${res.status}`);
  return j;
}
async function fetchMe(at: string): Promise<Me> {
  const m = await api(at, `${graph()}/me?$select=id,displayName,mail,userPrincipalName`);
  return { id: String(m.id), displayName: m.displayName ?? null, email: String(m.mail ?? m.userPrincipalName ?? '').toLowerCase() || null };
}

/** Ids de chat de Teams: «19:…@thread.v2», «19:…@unq.gbl.spaces», «48:notes». Nada de rutas ni consultas. */
export function validChatId(id: string): string {
  if (!/^\d{2}:[\w.\-:@]{1,300}$/.test(id)) throw badRequest('Chat de Teams inválido');
  return id;
}

// ---------- Texto ----------
// Igual que htmlToText del correo, sin importar mailbox.ts (que arrastra WhatsApp y MCP).
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z]+|#39);/gi, (m, e: string) => {
      if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : m; }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
/** Cuerpo de Teams (HTML) a texto: imágenes y tarjetas quedan como marca, menciones como nombre. */
export function teamsText(body: { contentType?: string; content?: string } | null | undefined): string {
  const raw = String(body?.content ?? '');
  if (body?.contentType !== 'html') return raw.trim().slice(0, MAX_TEXT);
  const html = raw
    .replace(/<img\b[^>]*>/gi, ' 📷 ')
    .replace(/<attachment\b[^>]*>\s*<\/attachment>/gi, '')
    .replace(/<emoji\b[^>]*alt="([^"]*)"[^>]*>(?:\s*<\/emoji>)?/gi, '$1');
  return htmlToText(html).replace(/[ \t]{2,}/g, ' ').trim().slice(0, MAX_TEXT);
}
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

function chatTitle(c: any, meId: string, meName: string | null): { title: string; members: string[] } {
  const all: any[] = Array.isArray(c.members) ? c.members : [];
  const others = all.filter((m) => m.userId !== meId);
  const members = others.map((m) => String(m.displayName ?? '').trim()).filter(Boolean);
  if (c.topic) return { title: String(c.topic), members };
  if (members.length) return { title: members.slice(0, 4).join(', ') + (members.length > 4 ? ` +${members.length - 4}` : ''), members };
  return { title: meName ? `${meName} (tú)` : 'Chat', members };
}
export function toChatDTO(c: any, me: { id: string; name: string | null }, pref?: { inbox_place: string | null; inbox_pinned_at: Date | null }): TeamsChatDTO {
  const { title, members } = chatTitle(c, me.id, me.name);
  const last = c.lastMessagePreview ?? null;
  const lastAt: string | null = last?.createdDateTime ?? c.lastUpdatedDateTime ?? null;
  const fromId: string | null = last?.from?.user?.id ?? null;
  const fromMe = !!fromId && fromId === me.id;
  const readAt: string | null = c.viewpoint?.lastMessageReadDateTime ?? null;
  const unread = !!last && !fromMe && !last.isDeleted && last.messageType !== 'systemEventMessage' && (!readAt || Date.parse(readAt) < Date.parse(lastAt ?? '0'));
  const author = !fromMe && c.chatType !== 'oneOnOne' ? last?.from?.user?.displayName : null;
  const text = last ? (last.isDeleted ? 'Mensaje eliminado' : flat(teamsText(last.body))) : null;
  return {
    id: String(c.id), kind: c.chatType === 'oneOnOne' ? 'oneOnOne' : c.chatType === 'meeting' ? 'meeting' : 'group',
    title, members, memberCount: Array.isArray(c.members) ? c.members.length : 0,
    lastMessageAt: lastAt, lastPreview: text ? `${fromMe ? 'Tú: ' : author ? `${String(author).split(' ')[0]}: ` : ''}${text}`.slice(0, 200) : null,
    lastFromMe: fromMe, unread, webUrl: c.webUrl ?? null, hidden: !!c.viewpoint?.isHidden,
    inboxPlace: (pref?.inbox_place as TeamsChatDTO['inboxPlace']) ?? null, inboxPinnedAt: pref?.inbox_pinned_at ? new Date(pref.inbox_pinned_at).toISOString() : null,
  };
}
export function toMessageDTO(m: any, meId: string): TeamsMessageDTO {
  const fromId: string | null = m.from?.user?.id ?? null;
  const system = m.messageType !== 'message';
  return {
    id: String(m.id),
    author: m.from?.user?.displayName ?? m.from?.application?.displayName ?? null,
    fromMe: !!fromId && fromId === meId,
    body: m.deletedDateTime ? '' : teamsText(m.body),
    sentAt: m.createdDateTime,
    edited: !!m.lastEditedDateTime && !m.deletedDateTime,
    deleted: !!m.deletedDateTime,
    system,
    attachments: (Array.isArray(m.attachments) ? m.attachments : [])
      .filter((a: any) => a.contentType === 'reference' || a.name)
      .map((a: any) => ({ name: String(a.name ?? 'Archivo'), url: typeof a.contentUrl === 'string' && /^https:\/\//.test(a.contentUrl) ? a.contentUrl : null })),
  };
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
  return tx(async (c) => {
    const { rows } = await c.query(
      'DELETE FROM teams_confirmations WHERE receipt_hash = $1 AND user_id = $2 AND proof_challenge = $3 AND expires_at > now() RETURNING *',
      [sha(input.receipt), userId, s256(input.proofVerifier)],
    );
    const p = rows[0];
    if (!p) throw new ApiError(409, 'teams_confirmation_invalid', 'La conexión venció o no pertenece a esta sesión. Conecta Teams de nuevo.');
    const { tk, me } = JSON.parse(open(p.tokens_enc)!) as { tk: Tokens; me: Me };
    await c.query(
      `INSERT INTO teams_connections (user_id, ms_user_id, tenant_id, account_email, display_name, scopes, access_token_enc, refresh_token_enc, expires_at, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() + make_interval(secs => $9), 'active', now())
       ON CONFLICT (user_id) DO UPDATE SET ms_user_id = EXCLUDED.ms_user_id, tenant_id = EXCLUDED.tenant_id, account_email = EXCLUDED.account_email,
         display_name = EXCLUDED.display_name, scopes = EXCLUDED.scopes, access_token_enc = EXCLUDED.access_token_enc,
         refresh_token_enc = EXCLUDED.refresh_token_enc, expires_at = EXCLUDED.expires_at, status = 'active', updated_at = now(), generation = gen_random_uuid()`,
      [userId, me.id, tk.tenantId, me.email, me.displayName, tk.scope, seal(tk.access), seal(tk.refresh), Math.max(60, tk.expiresIn - 60)],
    );
    // Si cambió de cuenta, lo decidido sobre los chats de la otra cuenta ya no aplica.
    await c.query('DELETE FROM teams_chat_prefs WHERE user_id = $1 AND NOT EXISTS (SELECT 1 FROM teams_connections WHERE user_id = $1 AND ms_user_id = $2)', [userId, me.id]);
    await audit(c, userId, 'teams.connected', { type: 'user', id: userId }, {});
    forget(userId);
    return { ok: true as const, accountEmail: me.email };
  });
}

export async function disconnect(userId: string) {
  forget(userId);
  await pool.query('DELETE FROM teams_flows WHERE user_id = $1', [userId]);
  await pool.query('DELETE FROM teams_confirmations WHERE user_id = $1', [userId]);
  await pool.query('DELETE FROM teams_connections WHERE user_id = $1', [userId]);
  await pool.query('DELETE FROM teams_chat_prefs WHERE user_id = $1', [userId]);
  return { ok: true };
}

const reconnect = () => new ApiError(409, 'reconnect_required', 'Vuelve a conectar Teams: el permiso venció o se revocó');
interface Session { access: string; meId: string; meName: string | null; tenantId: string | null }
async function session(userId: string): Promise<Session> {
  const r = (await pool.query('SELECT * FROM teams_connections WHERE user_id = $1', [userId])).rows[0];
  if (!r) throw new ApiError(409, 'not_connected', 'Conecta tu cuenta de Teams para ver tus chats');
  if (r.status === 'reconnect') throw reconnect();
  const out = (access: string): Session => ({ access, meId: r.ms_user_id, meName: r.display_name, tenantId: r.tenant_id });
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
async function withTeams<T>(userId: string, fn: (s: Session) => Promise<T>): Promise<T> {
  if (!teamsEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const s = await session(userId);
  try { return await fn(s); } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof ProviderError) {
      if (e.status === 401) { await pool.query("UPDATE teams_connections SET status = 'reconnect' WHERE user_id = $1", [userId]); forget(userId); throw reconnect(); }
      if (e.status === 403) throw new ApiError(403, 'teams_forbidden', 'Microsoft no dio permiso: la cuenta no tiene Teams o no aceptó todos los permisos. Vuelve a conectar.');
      if (e.status === 404) throw notFound('Chat de Teams');
      if (e.status === 429) throw new ApiError(429, 'provider_busy', 'Microsoft pidió esperar un momento. Inténtalo de nuevo.');
      if (e.status === 400) throw badRequest('Microsoft no aceptó la petición');
    }
    throw new ApiError(502, 'provider_unreachable', 'Microsoft no respondió; inténtalo de nuevo');
  }
}

// ---------- Caché corta en memoria (la pantalla pregunta cada pocos segundos) ----------
const chatCache = new Map<string, { at: number; body: { chats: TeamsChatDTO[]; nextPage: string | null } }>();
const CHAT_TTL = 8_000;
function forget(userId: string) { for (const k of chatCache.keys()) if (k.startsWith(`${userId}|`)) chatCache.delete(k); }

// ---------- Chats y mensajes ----------
export async function listChats(userId: string, page?: string | null, fresh = false): Promise<{ chats: TeamsChatDTO[]; nextPage: string | null; me: { name: string | null } }> {
  const key = `${userId}|${page ?? ''}`;
  const hit = chatCache.get(key);
  const prefs = async () => new Map((await pool.query('SELECT chat_id, inbox_place, inbox_pinned_at FROM teams_chat_prefs WHERE user_id = $1', [userId])).rows.map((r) => [r.chat_id, r]));
  return withTeams(userId, async (s) => {
    let body = !fresh && hit && Date.now() - hit.at < CHAT_TTL ? hit.body : null;
    if (!body) {
      let url = `${graph()}/me/chats?${new URLSearchParams({ $expand: 'members,lastMessagePreview', $top: String(PAGE), $orderby: 'lastMessagePreview/createdDateTime desc' })}`;
      // La página siguiente es la URL que da Graph: solo se sigue si es de Graph.
      if (page) { if (!page.startsWith(`${graph()}/`)) throw badRequest('Página inválida'); url = page; }
      const j = await api(s.access, url);
      const p = await prefs();
      const chats = (j.value ?? []).map((c: any) => toChatDTO(c, { id: s.meId, name: s.meName }, p.get(String(c.id))));
      body = { chats, nextPage: typeof j['@odata.nextLink'] === 'string' ? j['@odata.nextLink'] : null };
      if (chatCache.size > 2000) chatCache.clear();
      chatCache.set(key, { at: Date.now(), body });
    }
    return { ...body, me: { name: s.meName } };
  });
}

export async function listMessages(userId: string, chatId: string, before?: string | null): Promise<{ messages: TeamsMessageDTO[]; nextPage: string | null }> {
  validChatId(chatId);
  return withTeams(userId, async (s) => {
    let url = `${graph()}/chats/${encodeURIComponent(chatId)}/messages?$top=${MSG_PAGE}`;
    if (before) { if (!before.startsWith(`${graph()}/chats/${encodeURIComponent(chatId)}/messages`)) throw badRequest('Página inválida'); url = before; }
    const j = await api(s.access, url);
    // Graph las da de la más nueva a la más vieja: se devuelven en orden de lectura.
    const messages = (j.value ?? []).map((m: any) => toMessageDTO(m, s.meId)).reverse();
    return { messages, nextPage: typeof j['@odata.nextLink'] === 'string' ? j['@odata.nextLink'] : null };
  });
}

const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export async function send(userId: string, chatId: string, text: string): Promise<TeamsMessageDTO> {
  validChatId(chatId);
  const body = text.trim();
  if (!body) throw badRequest('Escribe un mensaje');
  return withTeams(userId, async (s) => {
    const m = await api(s.access, `${graph()}/chats/${encodeURIComponent(chatId)}/messages`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: { contentType: 'html', content: escapeHtml(body).replace(/\n/g, '<br>') } }),
    });
    forget(userId);
    return toMessageDTO(m, s.meId);
  });
}

/** Marca el chat como leído en Teams (lo que la persona ve en chaggu cuenta como leído allá también). */
export async function markRead(userId: string, chatId: string) {
  validChatId(chatId);
  return withTeams(userId, async (s) => {
    await api(s.access, `${graph()}/chats/${encodeURIComponent(chatId)}/markChatReadForUser`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ user: { id: s.meId, ...(s.tenantId ? { tenantId: s.tenantId } : {}) } }),
    });
    forget(userId);
    return { ok: true };
  });
}

/** Bandeja de chaggu: llevar un chat de Teams a Grupos o DMs y fijarlo arriba (como WhatsApp). */
export async function updatePrefs(userId: string, chatId: string, input: { title?: string; kind?: TeamsChatDTO['kind']; inboxPlace?: 'groups' | 'dms' | 'auto' | null; inboxPinned?: boolean }) {
  validChatId(chatId);
  const cur = (await pool.query('SELECT * FROM teams_chat_prefs WHERE user_id = $1 AND chat_id = $2', [userId, chatId])).rows[0];
  let place: string | null = cur?.inbox_place ?? null;
  let pinned: Date | null = cur?.inbox_pinned_at ?? null;
  const auto = input.kind === 'oneOnOne' ? 'dms' : 'groups';
  if (input.inboxPlace !== undefined) place = input.inboxPlace === 'auto' ? auto : input.inboxPlace;
  if (input.inboxPinned === true) { pinned = new Date(); if (!place) place = auto; }
  if (input.inboxPinned === false || place === null) pinned = null;
  await pool.query(
    `INSERT INTO teams_chat_prefs (user_id, chat_id, title, inbox_place, inbox_pinned_at, updated_at) VALUES ($1,$2,$3,$4,$5, now())
     ON CONFLICT (user_id, chat_id) DO UPDATE SET title = COALESCE(NULLIF(EXCLUDED.title, ''), teams_chat_prefs.title), inbox_place = EXCLUDED.inbox_place, inbox_pinned_at = EXCLUDED.inbox_pinned_at, updated_at = now()`,
    [userId, chatId, (input.title ?? '').slice(0, 200), place, pinned],
  );
  forget(userId);
  return { chatId, inboxPlace: place as TeamsChatDTO['inboxPlace'], inboxPinnedAt: pinned ? pinned.toISOString() : null };
}
