import { createSign } from 'node:crypto';
import { pool } from '../db.ts';
import { ApiError } from '../errors.ts';
import { ProviderError, accessToken, apiBase, meetUrl, request } from './meetings.ts';

/**
 * Calendarios reales de quienes atienden las citas (docs/CITAS.md).
 * - Se lee la agenda con la MISMA conexión de Reuniones (Google `calendar.events.owned`, Microsoft `Calendars.ReadWrite`):
 *   no se pide ningún permiso nuevo. Solo se miran horas ocupadas; no se guarda ni se muestra el contenido de los eventos.
 * - El evento de la cita se crea en el calendario de quien organiza, con Meet o Teams, y el proveedor invita al tercero.
 * - Cuenta de servicio de Google Workspace (CH101): con GOOGLE_WORKSPACE_SA_JSON (el JSON o en base64) y
 *   GOOGLE_WORKSPACE_DOMAINS (p. ej. xertify.co), quien tenga correo de esos dominios cuenta como «Google conectado» sin
 *   hacer nada: se lee su agenda con delegación de dominio (calendar.readonly). Si la delegación también permite
 *   calendar.events, el evento de la cita se crea en su calendario; si no, la cita se confirma sin evento externo
 *   (correo al tercero y aviso de gg) y la cita de chaggu sigue bloqueando ese horario. La conexión propia gana.
 */

export type CalendarProvider = 'google' | 'microsoft';
export type Interval = [number, number];
export type BusyResult =
  | { state: 'ok'; provider: CalendarProvider; intervals: Interval[]; generation:string }
  | { state: 'none'; intervals: [] }
  | { state: 'reconnect'; provider: CalendarProvider; intervals: [] }
  | { state: 'error'; intervals: [] };

/** Proveedor de calendario conectado y activo de una persona (Google primero). */
export async function connectedCalendar(userId: string, o: { workspace?: boolean } = {}): Promise<{ provider: CalendarProvider | null; reconnect: boolean; via?: 'oauth' | 'workspace' }> {
  const { rows } = await pool.query("SELECT provider, status FROM meeting_connections WHERE user_id = $1 AND provider IN ('google','microsoft')", [userId]);
  const active = (['google', 'microsoft'] as const).find((p) => rows.some((r) => r.provider === p && r.status === 'active'));
  if (active) return { provider: active, reconnect: false, via: 'oauth' };
  // Sin conexión propia: la cuenta de servicio del dominio (si aplica) hace las veces de «Google conectado».
  if (o.workspace !== false && await workspaceEmail(userId)) return { provider: 'google', reconnect: false, via: 'workspace' };
  return { provider: null, reconnect: rows.some((r) => r.status === 'reconnect') };
}

// ---------- Cuenta de servicio de Google Workspace ----------
const SCOPE_READ = 'https://www.googleapis.com/auth/calendar.readonly';
const SCOPE_WRITE = 'https://www.googleapis.com/auth/calendar.events';
interface ServiceAccount { client_email: string; private_key: string; token_uri: string }
let saParsed: ServiceAccount | null | undefined;
function serviceAccount(): ServiceAccount | null {
  if (saParsed !== undefined) return saParsed;
  const raw = (process.env.GOOGLE_WORKSPACE_SA_JSON ?? '').trim();
  saParsed = null;
  if (raw) {
    try {
      const j = JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8'));
      if (j.client_email && j.private_key) saParsed = { client_email: j.client_email, private_key: j.private_key, token_uri: process.env.GOOGLE_WORKSPACE_TOKEN_URL || j.token_uri || 'https://oauth2.googleapis.com/token' };
    } catch { console.log('[booking] GOOGLE_WORKSPACE_SA_JSON no es un JSON válido'); }
  }
  return saParsed;
}
const domains = () => (process.env.GOOGLE_WORKSPACE_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);

/** Correo de la persona si su dominio está cubierto por la cuenta de servicio. */
async function workspaceEmail(userId: string): Promise<string | null> {
  if (!serviceAccount() || !domains().length) return null;
  const email: string | undefined = (await pool.query('SELECT email FROM users WHERE id = $1 AND disabled_at IS NULL', [userId])).rows[0]?.email;
  const domain = email?.split('@')[1]?.toLowerCase();
  return email && domain && domains().includes(domain) ? email : null;
}

const saTokens = new Map<string, { access: string; until: number }>();
/** Alcances que Google negó a la delegación (se recuerda 10 min para no pedirlos en cada consulta). */
const saDenied = new Map<string, number>();
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

/** Token de acceso «como» esa persona. null si la delegación no incluye ese alcance. */
async function workspaceToken(email: string, scope: string): Promise<string | null> {
  const sa = serviceAccount();
  if (!sa) return null;
  const key = `${email}|${scope}`;
  const hit = saTokens.get(key);
  if (hit && hit.until > Date.now()) return hit.access;
  if ((saDenied.get(scope) ?? 0) > Date.now()) return null;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iss: sa.client_email, sub: email, scope, aud: sa.token_uri, iat: now, exp: now + 3600 }))}`;
  const jwt = `${unsigned}.${b64url(createSign('RSA-SHA256').update(unsigned).sign(sa.private_key))}`;
  const res = await request(sa.token_uri, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (j?.error === 'unauthorized_client' || j?.error === 'access_denied') { saDenied.set(scope, Date.now() + 10 * 60_000); return null; }
    throw new ProviderError(res.status, j?.error ?? 'workspace_token_failed', `Google (cuenta de servicio) respondió HTTP ${res.status}`);
  }
  saTokens.set(key, { access: j.access_token, until: Date.now() + Math.max(60, Number(j.expires_in ?? 3600) - 120) * 1000 });
  return j.access_token;
}

/** Token para leer o escribir el calendario de la persona: su conexión propia o, si no, la cuenta de servicio. */
async function calendarToken(userId: string, provider: CalendarProvider, write: boolean): Promise<{ access: string; generation: string }> {
  const c = await connectedCalendar(userId);
  if (c.via !== 'workspace' || provider !== 'google') { const t = await accessToken(userId, provider); return { access: t.access, generation: t.generation }; }
  const email = (await workspaceEmail(userId))!;
  const access = (write ? await workspaceToken(email, SCOPE_WRITE) : (await workspaceToken(email, SCOPE_READ)) ?? await workspaceToken(email, SCOPE_WRITE));
  if (!access) throw new ApiError(409, write ? 'calendar_readonly' : 'not_connected', write ? 'La cuenta de servicio no puede crear eventos en este calendario' : 'La cuenta de servicio no puede leer este calendario');
  return { access, generation: 'workspace' };
}

// ---------- Horas ocupadas ----------
const cache = new Map<string, { at: number; value: BusyResult }>();
const CACHE_MS = Number(process.env.BOOKING_CACHE_MS ?? 45_000);

/** Ocupado entre `from` y `to` (ms). `tz` interpreta los eventos de todo el día. Se guarda 45 s en memoria por persona. */
export async function busyIntervals(userId: string, from: number, to: number, tz: string, fresh = false, ignoreExternalId?: string): Promise<BusyResult> {
  const key = `${userId}|${tz}|${Math.floor(from / 3_600_000)}|${Math.ceil(to / 3_600_000)}`;
  const hit = cache.get(key);
  if (!fresh && !ignoreExternalId && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = await load(userId, from, to, tz, ignoreExternalId);
  // Lo que se calculó ignorando un evento no sirve para los demás: no se guarda.
  if (!ignoreExternalId) {
    if (cache.size > 500) cache.clear();
    cache.set(key, { at: Date.now(), value });
  }
  return value;
}
export const forgetBusy = (userId: string) => { for (const k of cache.keys()) if (k.startsWith(`${userId}|`)) cache.delete(k); };

async function load(userId: string, from: number, to: number, tz: string, ignore?: string): Promise<BusyResult> {
  const { provider, reconnect } = await connectedCalendar(userId);
  if (!provider) return reconnect ? { state: 'reconnect', provider: 'google', intervals: [] } : { state: 'none', intervals: [] };
  try {
    const { access, generation } = await calendarToken(userId, provider, false);
    const intervals = provider === 'google' ? await googleBusy(access, from, to, tz, ignore) : await microsoftBusy(access, from, to, ignore);
    return { state: 'ok', provider, intervals,generation };
  } catch (e: any) {
    if (e instanceof ApiError && e.code === 'reconnect_required') return { state: 'reconnect', provider, intervals: [] };
    if (e instanceof ApiError && e.code === 'not_connected') return { state: 'none', intervals: [] };
    if (e instanceof ProviderError && (e.status === 401 || e.status === 403)) return { state: 'reconnect', provider, intervals: [] };
    console.log(`[booking] no se pudo leer el calendario de ${userId} (${provider}): ${e?.message ?? e}`);
    return { state: 'error', intervals: [] };
  }
}

const gBase = () => apiBase('MEETINGS_GOOGLE_API', 'https://www.googleapis.com/calendar/v3');
const msBase = () => apiBase('MEETINGS_MS_API', 'https://graph.microsoft.com/v1.0');

async function getJson(url: string, access: string, headers: Record<string, string> = {}) {
  const res = await request(url, { headers: { authorization: `Bearer ${access}`, ...headers } });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status, j?.error?.code ?? j?.error?.status ?? 'calendar_failed', `El calendario respondió HTTP ${res.status}`);
  return j;
}

/** «2026-10-01» a las 00:00 en `tz`, en ms. Para los eventos de todo el día de Google. */
function startOfDay(date: string, tz: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(guess));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return guess - (asUtc - guess);
}

async function googleBusy(access: string, from: number, to: number, tz: string, ignore?: string): Promise<Interval[]> {
  const out: Interval[] = [];
  let pageToken = '';
  for (let i = 0; i < 6; i++) {
    const q = new URLSearchParams({
      timeMin: new Date(from).toISOString(), timeMax: new Date(to).toISOString(), singleEvents: 'true', orderBy: 'startTime', maxResults: '250',
      fields: 'nextPageToken,items(id,status,transparency,start,end,attendees(self,responseStatus))',
    });
    if (pageToken) q.set('pageToken', pageToken);
    const j = await getJson(`${gBase()}/calendars/primary/events?${q}`, access);
    for (const ev of j.items ?? []) {
      if (ev.status === 'cancelled' || ev.transparency === 'transparent' || (ignore && ev.id === ignore)) continue;
      if ((ev.attendees ?? []).some((a: any) => a.self && a.responseStatus === 'declined')) continue;
      const s = ev.start?.dateTime ? Date.parse(ev.start.dateTime) : ev.start?.date ? startOfDay(ev.start.date, tz) : NaN;
      const e = ev.end?.dateTime ? Date.parse(ev.end.dateTime) : ev.end?.date ? startOfDay(ev.end.date, tz) : NaN;
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) out.push([s, e]);
    }
    pageToken = j.nextPageToken ?? '';
    if (!pageToken) return out;
  }
  // Más de 1 500 eventos en la ventana: no se puede afirmar qué está libre.
  throw new ProviderError(502, 'too_many_events', 'Demasiados eventos en la ventana');
}

async function microsoftBusy(access: string, from: number, to: number, ignore?: string): Promise<Interval[]> {
  const out: Interval[] = [];
  const q = new URLSearchParams({ startDateTime: new Date(from).toISOString(), endDateTime: new Date(to).toISOString(), $select: 'id,start,end,showAs,isCancelled', $top: '250' });
  let url: string | null = `${msBase()}/me/calendarView?${q}`;
  for (let i = 0; url && i < 6; i++) {
    const j: any = await getJson(url, access, { prefer: 'outlook.timezone="UTC"' });
    for (const ev of j.value ?? []) {
      if (ev.isCancelled || ev.showAs === 'free' || (ignore && ev.id === ignore)) continue;
      const s = Date.parse(`${String(ev.start?.dateTime).replace(/Z$/, '').slice(0, 19)}Z`);
      const e = Date.parse(`${String(ev.end?.dateTime).replace(/Z$/, '').slice(0, 19)}Z`);
      if (Number.isFinite(s) && Number.isFinite(e) && e > s) out.push([s, e]);
    }
    url = j['@odata.nextLink'] ?? null;
  }
  if (url) throw new ProviderError(502, 'too_many_events', 'Demasiados eventos en la ventana');
  return out;
}

// ---------- Crear, mover y cancelar el evento ----------
export interface EventInput {
  /** Llave estable de la cita (su id): reintentar no duplica el evento. */
  key: string; title: string; description: string; startsAt: string; endsAt: string; timezone: string;
  attendees: { email: string; name: string }[];
  /** Videollamada de chaggu (sala). Sin ella se pide Meet o Teams al proveedor. */
  joinUrl?: string | null;
}
export interface CreatedEvent { provider: CalendarProvider; externalId: string; joinUrl: string | null }

export async function createCalendarEvent(organizerId: string, e: EventInput): Promise<CreatedEvent> {
  const { provider } = await connectedCalendar(organizerId);
  if (!provider) throw new ApiError(409, 'organizer_not_connected', 'Quien atiende no tiene un calendario conectado');
  const { access } = await calendarToken(organizerId, provider, true);
  return provider === 'google' ? googleCreate(access, e) : microsoftCreate(access, e);
}

async function googleCreate(access: string, e: EventInput): Promise<CreatedEvent> {
  // Los ids de evento de Google aceptan base32hex: un uuid sin guiones es válido y hace el POST idempotente.
  const id = e.key.replace(/-/g, '');
  const read = async () => {
    const r = await request(`${gBase()}/calendars/primary/events/${id}`, { headers: { authorization: `Bearer ${access}` } });
    return r.ok ? await r.json().catch(() => null) as any : null;
  };
  let ev: any = await read();
  if (ev?.status === 'cancelled') throw new ApiError(409, 'slot_failed', 'El evento de esta cita fue cancelado');
  if (!ev) {
    const res = await request(`${gBase()}/calendars/primary/events?${e.joinUrl ? '' : 'conferenceDataVersion=1&'}sendUpdates=all`, {
      method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        id, summary: e.title, description: e.description,
        start: { dateTime: e.startsAt, timeZone: e.timezone }, end: { dateTime: e.endsAt, timeZone: e.timezone },
        attendees: e.attendees.map((a) => ({ email: a.email, displayName: a.name })),
        ...(e.joinUrl ? { location: e.joinUrl } : { conferenceData: { createRequest: { requestId: e.key, conferenceSolutionKey: { type: 'hangoutsMeet' } } } }),
        guestsCanModify: false, guestsCanInviteOthers: false,
      }),
    });
    if (res.status === 409) ev = await read();
    else {
      ev = await res.json().catch(() => ({}));
      if (!res.ok) throw new ProviderError(res.status, 'google_failed', `Google respondió HTTP ${res.status}`);
    }
  }
  if (e.joinUrl) return { provider: 'google', externalId: id, joinUrl: e.joinUrl };
  let url = meetUrl(ev);
  // Meet a veces tarda un instante en salir: una relectura corta antes de rendirse.
  for (let i = 0; !url && i < 3; i++) { await new Promise((r) => setTimeout(r, 700)); url = meetUrl(await read()); }
  return { provider: 'google', externalId: id, joinUrl: url };
}

/** Graph quiere la hora local de la zona indicada, sin desfase. */
const localIso = (iso: string, tz: string) => new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(new Date(iso)).replace(' ', 'T');

async function microsoftCreate(access: string, e: EventInput): Promise<CreatedEvent> {
  const res = await request(`${msBase()}/me/events`, {
    method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', prefer: `outlook.timezone="${e.timezone}"` },
    body: JSON.stringify({
      subject: e.title, body: { contentType: 'text', content: e.description },
      start: { dateTime: localIso(e.startsAt, e.timezone), timeZone: e.timezone }, end: { dateTime: localIso(e.endsAt, e.timezone), timeZone: e.timezone },
      attendees: e.attendees.map((a) => ({ emailAddress: { address: a.email, name: a.name }, type: 'required' })),
      ...(e.joinUrl ? { location: { displayName: e.joinUrl } } : { isOnlineMeeting: true, onlineMeetingProvider: 'teamsForBusiness' }), transactionId: e.key.slice(0, 64),
    }),
  });
  const ev: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status, ev?.error?.code ?? 'microsoft_failed', `Microsoft respondió HTTP ${res.status}`);
  return { provider: 'microsoft', externalId: ev.id, joinUrl: e.joinUrl ?? ev?.onlineMeeting?.joinUrl ?? null };
}

/** Mueve el evento (mismo enlace de Meet/Teams) y avisa a los invitados. */
export async function moveCalendarEvent(organizerId: string, provider: CalendarProvider, externalId: string, startsAt: string, endsAt: string, timezone: string) {
  const { access } = await calendarToken(organizerId, provider, true);
  if (provider === 'google') {
    const res = await request(`${gBase()}/calendars/primary/events/${encodeURIComponent(externalId)}?sendUpdates=all`, {
      method: 'PATCH', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
      body: JSON.stringify({ start: { dateTime: startsAt, timeZone: timezone }, end: { dateTime: endsAt, timeZone: timezone } }),
    });
    if (!res.ok) throw new ProviderError(res.status, 'google_failed', `Google respondió HTTP ${res.status}`);
  } else {
    const res = await request(`${msBase()}/me/events/${encodeURIComponent(externalId)}`, {
      method: 'PATCH', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json', prefer: `outlook.timezone="${timezone}"` },
      body: JSON.stringify({ start: { dateTime: localIso(startsAt, timezone), timeZone: timezone }, end: { dateTime: localIso(endsAt, timezone), timeZone: timezone } }),
    });
    if (!res.ok) throw new ProviderError(res.status, 'microsoft_failed', `Microsoft respondió HTTP ${res.status}`);
  }
  forgetBusy(organizerId);
}

/** Cancela el evento y avisa a los invitados. Si ya no existe, da lo mismo. */
export async function cancelCalendarEvent(organizerId: string, provider: CalendarProvider, externalId: string) {
  const { access } = await calendarToken(organizerId, provider, true);
  if (provider === 'google') {
    const res = await request(`${gBase()}/calendars/primary/events/${encodeURIComponent(externalId)}?sendUpdates=all`, { method: 'DELETE', headers: { authorization: `Bearer ${access}` } });
    if (!res.ok && res.status !== 404 && res.status !== 410) throw new ProviderError(res.status, 'google_failed', `Google respondió HTTP ${res.status}`);
  } else {
    const res = await request(`${msBase()}/me/events/${encodeURIComponent(externalId)}/cancel`, {
      method: 'POST', headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' }, body: JSON.stringify({ comment: 'Cita cancelada' }),
    });
    if (!res.ok && res.status !== 404 && res.status !== 410) throw new ProviderError(res.status, 'microsoft_failed', `Microsoft respondió HTTP ${res.status}`);
  }
  forgetBusy(organizerId);
}
