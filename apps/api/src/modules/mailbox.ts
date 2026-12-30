import { ownChat } from './whatsapp.ts';
import { requireWaVisible } from './wa-privacy.ts';
import { discardWaCopy,prepareWaCopy,insertWaCopy } from './wa-media.ts';
import { claimForMessage,linkToMessage,toDTO as attachmentDTO } from './attachments.ts';
import { toMessageDTO } from './messages.ts';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { z } from 'zod';
import type {
  MailAddressDTO, MailAttachmentInfoDTO, MailConnectionDTO, MailListDTO, MailListItemDTO, MailListQuery, MailMessageDTO, MailProvider,
  ForwardSharedInput, MailReplyInput, MailTaskInput, MessageDTO, ShareMailInput, ShareWaInput, SharedMailCommentDTO, SharedMailDTO,
  AttachmentDTO, MailThreadItemDTO, MailTree, RawMail, SharedThreadItemDTO, WaSharedItemDTO,
} from '@tiecoms/contracts';
import { MAX_MAIL_FILES, MAX_MAIL_FILES_BYTES, WA_SHARE_MAX_FILES, emailDomain, isMailer, isPersonalDomain, mainDomain, pathTo, quotedIn, reSubject, readThread, withoutQuote } from '@tiecoms/contracts';
import { conversationAccess, ifAllowed } from '../access.ts';
import { config } from '../config.ts';
import { audit, pool, tx, type Db, type Tx } from '../db.ts';
import { decodeWords, flat, htmlToText, parseAddress, safeHtml } from './mail-html.ts';
import { byHeaders, byIndex, type Parent } from './mail-parents.ts';
export { htmlToText, parseAddress };
import { safeGet, sniffImage } from './link-preview.ts';
import { ApiError, badRequest, forbidden, notFound } from '../errors.ts';
import { getObject } from '../storage.ts';
import { ByteLru } from '../lru.ts';
import { appendEvent, appendMessage } from './messages.ts';
import { bumpCommentNotice } from './chat-notices.ts';
import { requireConsent } from './gg-side.ts';
import { createIssue, updateIssue } from './issues.ts';
import { CLOSED, canUse, channelsOf, connectError } from './channel-access.ts';

/**
 * Correo en el chat (docs/CORREO.md).
 * - La bandeja NO se guarda: listar, buscar y abrir consultan a Gmail u Outlook en vivo con el token de la persona.
 * - Llevar un correo a un chat guarda SOLO ese correo en texto (asunto, remitente, cuerpo) para que el chat lo lea.
 * - Los adjuntos se bajan del buzón de quien lo compartió cuando alguien los abre; nunca se guardan.
 * - Solo quien lo compartió responde (sale de su buzón). Programar lo guarda en mail_replies y lo manda el worker.
 * - OAuth igual que las reuniones: state `mail_`, recibo de un solo uso y prueba PKCE del cliente que lo inició.
 */

const FLOW_TTL_MIN = 10;
const CONFIRM_TTL_SECONDS = 120;
const PAGE = 50;
const MAX_BODY = 50_000;
/** Lo que se guarda del correo compartido: solo el texto nuevo (sin historial citado ni firma), hasta 20 000 caracteres. */
const MAX_STORED = 20_000;
const MAX_ATTACHMENT = MAX_MAIL_FILES_BYTES;
const sha = (s: string) => createHash('sha256').update(s).digest();
const s256 = (v: string) => createHash('sha256').update(v).digest('base64url');
const token = (n = 32) => randomBytes(n).toString('base64url');
const sys = (k: string, p: Record<string, unknown> = {}) => JSON.stringify({ k, ...p });
const iso = (d: any) => (d ? new Date(d).toISOString() : null);
const env = (k: string, d = '') => process.env[k] ?? d;
const base = (k: string, d: string) => env(k, d).replace(/\/$/, '');
const request = (url: string, init: RequestInit = {}, ms = 20_000) => fetch(url, { ...init, signal: AbortSignal.timeout(ms) });

export const mailEnabled = () => process.env.MAIL_ENABLED === 'true';

// ---------- Caché en memoria (nunca en disco ni en la base) ----------
// La lista y el correo abierto se piden mucho seguido (volver a la pestaña, abrir la vista previa, compartir).
// Se guardan unos segundos en memoria del proceso, por persona. Desconectar o responder invalida lo de esa persona.
const listCache = new ByteLru<{ body: Buffer }>(300, 16 * 1024 * 1024, 60_000);
const msgCache = new ByteLru<{ body: Buffer }>(300, 24 * 1024 * 1024, 5 * 60_000);
const userGen = new Map<string, number>();
const genOf = (userId: string) => userGen.get(userId) ?? 0;
const bumpUser = (userId: string) => userGen.set(userId, genOf(userId) + 1);
async function cached<T>(lru: ByteLru<{ body: Buffer }>, key: string, load: () => Promise<T>): Promise<T> {
  const v = await lru.through(key, async () => ({ body: Buffer.from(JSON.stringify(await load())) }));
  return JSON.parse(v.body.toString('utf8')) as T;
}

// ---------- Limpieza del cuerpo ----------
/** Deja solo lo nuevo del correo: corta el historial citado y la firma (mail-chat.ts). Si cortar lo deja casi vacío, no corta. */
export function cleanBody(text: string): { text: string; trimmed: boolean } {
  const t = text.replace(/\r\n?/g, '\n');
  let out = withoutQuote(t);
  if (out.replace(/\s/g, '').length < 3) out = t.trim();
  const trimmed = out.length < t.trim().length;
  if (out.length > MAX_STORED) return { text: `${out.slice(0, MAX_STORED - 1)}…`, trimmed: true };
  return { text: out, trimmed };
}
const OFF_REASON = 'El correo en el chat se activa pronto: estamos terminando los permisos con Google y Microsoft.';

// ---------- Cifrado de tokens ----------
const KEY = createHash('sha256').update(`chaggu:mail:${process.env.MAIL_TOKEN_KEY ?? config.jwtSecret}`).digest();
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

// ---------- Texto ----------
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** Lista separada por comas, sin partir comas dentro de comillas. */
export function parseAddressList(raw: string | null | undefined): MailAddressDTO[] {
  if (!raw) return [];
  const out: string[] = []; let cur = ''; let q = false;
  for (const ch of raw) { if (ch === '"') q = !q; if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; }
  out.push(cur);
  return out.map(parseAddress).filter((x): x is MailAddressDTO => !!x);
}
const fmtAddress = (a: MailAddressDTO) => (a.name ? `${encodeHeader(a.name)} <${a.email}>` : a.email);
/** RFC 2047 para lo que lleva tildes: palabras de máximo 75 letras, sin partir ninguna letra. */
function encodeWords(v: string) {
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const words: string[] = []; let part = '';
  for (const ch of v) { if (Buffer.byteLength(part + ch) > 45) { words.push(part); part = ''; } part += ch; }
  return [...words, part].map((w) => `=?UTF-8?B?${Buffer.from(w, 'utf8').toString('base64')}?=`).join('\r\n ');
}
/** El nombre de alguien: con comas o comillas va entre comillas. En un asunto no, porque ahí se verían. */
const encodeHeader = (v: string) => (/^[\x20-\x7e]*$/.test(v) && /[",<>@;:()[\]\\]/.test(v) ? `"${v.replace(/["\\]/g, '')}"` : encodeWords(v));

// ---------- Proveedores ----------
interface Tokens { access: string; refresh: string | null; expiresIn: number; email: string | null; scope: string }
/** `parent` y `orphan` (mail-parents.ts) solo vienen cuando se lee el hilo. */
export interface Full extends MailMessageDTO, Partial<Parent> { internetId: string | null; references: string | null; html?: string | null }
export interface OutFile { name: string; contentType: string; bytes: Buffer }
interface ReplyOut { to: MailAddressDTO[]; cc: MailAddressDTO[]; bcc?: MailAddressDTO[]; subject: string; body: string; files: OutFile[] }
/** A quién se busca: cada persona con sus direcciones. together: el hilo es de un grupo y deben aparecer al menos dos. */
export interface Who { people: string[][]; together: boolean }
/** Un hilo en resumen. count = null: el proveedor no dice cuántos correos tiene sin abrirlo. */
export interface ThreadHead {
  id: string; subject: string; count: number | null; people: MailAddressDTO[]; last: MailListItemDTO; unread: boolean;
  /** Los correos que se conocen sin abrirlo, para saber cuáles van aparte. */
  mails: (MailListItemDTO & { cc: MailAddressDTO[] } & Parent)[];
  /** Lo último que escribió cada quien. */
  says: { email: string; at: string; snippet: string }[];
  /** Publicidad, según el buzón, y nadie de aquí ha escrito en él. Solo lo dice Gmail. */
  promo?: boolean;
}
const THREAD_PAGE = 20;
export const THREAD_MAX = 100;
interface Provider {
  label: 'Gmail' | 'Outlook';
  configured(): boolean;
  authorize(state: string, verifier: string): string;
  exchange(code: string, verifier: string): Promise<Tokens>;
  refresh(refresh: string): Promise<Tokens>;
  revoke?(t: string): Promise<void>;
  list(at: string, q: z.infer<typeof MailListQuery>): Promise<{ items: MailListItemDTO[]; nextPage: string | null }>;
  get(at: string, id: string): Promise<Full>;
  attachment(at: string, messageId: string, attachmentId: string): Promise<{ bytes: Buffer }>;
  /** `quote`: lo que venían hablando, para quien entra ahora. Outlook lo pone solo, citando el que se contesta. `bare`: alguno de los que van no lo recibió, y no se cita. */
  reply(at: string, original: { externalId: string; threadId: string | null; internetId: string | null; references: string | null; quote?: string; bare?: boolean }, out: ReplyOut): Promise<void>;
  /** Un correo nuevo (no una respuesta). Lo usa gg, siempre después de que la persona lo confirma (gg-actions.ts). threadId: en qué hilo quedó. */
  send(at: string, out: ReplyOut): Promise<{ threadId: string | null }>;
  /** Hilos donde aparece alguna de estas direcciones, o juntas de a dos (`pairs`), del más reciente al más antiguo. */
  threads(at: string, who: Who, page: string | null): Promise<{ threads: ThreadHead[]; next: string | null }>;
  /** El resumen de estos hilos (los que se pusieron a mano). Uno que ya no exista no vuelve. */
  heads(at: string, ids: string[]): Promise<ThreadHead[]>;
  /** Un hilo completo, sin borradores ni lo que está en la papelera; hasta THREAD_MAX correos, los más recientes. */
  thread(at: string, id: string): Promise<{ mails: Full[]; cut: boolean }>;
  /** El HTML del correo, si lo tiene (Gmail ya lo trae en get). */
  html?(at: string, id: string): Promise<string | null>;
  /** Sin leer en Recibidos › Principal (Gmail) o Prioritarios (Outlook), hasta UNREAD_CAP. Una sola petición barata. */
  unread(at: string): Promise<number>;
}
const UNREAD_CAP = 100;
export class ProviderError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

async function form(url: string, body: Record<string, string>) {
  const res = await request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new ProviderError(res.status, json?.error ?? 'token_failed', json?.error_description ?? `HTTP ${res.status}`);
  return json;
}
async function api(at: string, url: string, init: RequestInit = {}, ms?: number): Promise<any> {
  const res = await request(url, { ...init, headers: { authorization: `Bearer ${at}`, ...(init.headers ?? {}) } }, ms);
  if (res.status === 202 || res.status === 204) return {};
  const j: any = await res.json().catch(() => ({}));
  // Google dice el motivo aparte del código (que es el mismo número del estado HTTP).
  if (!res.ok) throw new ProviderError(res.status, j?.error?.details?.find?.((d: any) => d?.reason)?.reason ?? j?.error?.errors?.[0]?.reason ?? j?.error?.code ?? j?.error?.status ?? 'provider_failed', `El proveedor respondió HTTP ${res.status}`);
  return j;
}
function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== 'string') return null;
  try { const p = JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString()); return (p.email ?? p.preferred_username ?? null)?.toLowerCase() ?? null; } catch { return null; }
}
const toTokens = (j: any, prev: string | null = null): Tokens => ({
  access: j.access_token, refresh: j.refresh_token ?? prev, expiresIn: Number(j.expires_in ?? 3600), email: emailFromIdToken(j.id_token), scope: j.scope ?? '',
});
const ssoRedirect = (p: MailProvider) => `${config.apiPublicOrigin}/api/v1/auth/${p}/callback`;
const truthy = (v: string | undefined) => v === '1' || v === 'true';
const ymd = (s: string) => s.replace(/-/g, '/');
const nextDay = (s: string) => new Date(Date.parse(`${s}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const quoteQ = (s: string) => (/\s/.test(s) ? `"${s.replace(/"/g, '')}"` : s.replace(/"/g, ''));

// Gmail: leer y enviar, nada más (chaggu no guarda borradores allá). gmail.readonly es un permiso restringido: exige verificación y CASA.
const GMAIL_NEEDS = ['readonly', 'send'].map((x) => `https://www.googleapis.com/auth/gmail.${x}`);
export const GOOGLE_MAIL_SCOPE = ['openid', 'email', ...GMAIL_NEEDS].join(' ');
/** Google pone una casilla por permiso y deja seguir sin marcarlas: la cuenta quedaría «conectada» y nada cargaría. Sin `scope`, dio todo lo pedido. */
export const unticked = (provider: MailProvider, scope: string) => provider === 'google' && !!scope && !GMAIL_NEEDS.every((x) => scope.split(' ').includes(x));
export const MS_MAIL_SCOPE = 'openid email offline_access https://graph.microsoft.com/Mail.ReadWrite https://graph.microsoft.com/Mail.Send';
const gApi = () => base('MAIL_GOOGLE_API', 'https://gmail.googleapis.com/gmail/v1');
const msApi = () => base('MAIL_MS_API', 'https://graph.microsoft.com/v1.0');

/** Consulta de Gmail a partir de los filtros (misma sintaxis que el buscador de Gmail). */
export function gmailQuery(q: z.infer<typeof MailListQuery>): string {
  const parts: string[] = [];
  if (q.box === 'inbox') parts.push('in:inbox'); else if (q.box === 'sent') parts.push('in:sent');
  if (q.box === 'inbox' && q.category && q.category !== 'any') parts.push(`category:${q.category === 'focused' ? 'primary' : q.category === 'other' ? 'promotions' : q.category}`);
  if (q.q) parts.push(q.q);
  if (q.from) parts.push(`from:${quoteQ(q.from)}`);
  if (q.to) parts.push(`to:${quoteQ(q.to)}`);
  if (q.after) parts.push(`after:${ymd(q.after)}`);
  if (q.before) parts.push(`before:${ymd(nextDay(q.before))}`);
  if (truthy(q.attachments)) parts.push('has:attachment');
  if (truthy(q.unread)) parts.push('is:unread');
  if (q.label) parts.push(`label:${quoteQ(q.label)}`);
  return parts.join(' ');
}

type GPart = { mimeType?: string; filename?: string; headers?: { name: string; value: string }[]; body?: { data?: string; attachmentId?: string; size?: number }; parts?: GPart[]; partId?: string };
const gHeader = (p: GPart | undefined, n: string) => p?.headers?.find((h) => h.name.toLowerCase() === n.toLowerCase())?.value ?? null;
const b64u = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
/** Los logos de una firma vienen como imágenes pegadas en el texto: las pequeñas no son un adjunto. Una captura pegada sí se muestra. */
const LOGO = 30 * 1024;
const isContent = (f: MailAttachmentInfoDTO) => !f.inline || (f.size >= LOGO && /^image\//.test(f.contentType));
function gWalk(p: GPart, acc: { plain: string[]; html: string[]; files: (MailAttachmentInfoDTO & { cid?: string })[] }) {
  if (p.filename && p.body?.attachmentId) {
    acc.files.push({ id: p.body.attachmentId, name: p.filename, size: p.body.size ?? 0, contentType: p.mimeType ?? 'application/octet-stream', cid: gHeader(p, 'Content-ID')?.replace(/^\s*<|>\s*$/g, '') });
  } else if (p.mimeType === 'text/plain' && p.body?.data) acc.plain.push(b64u(p.body.data).toString('utf8'));
  else if (p.mimeType === 'text/html' && p.body?.data) acc.html.push(b64u(p.body.data).toString('utf8'));
  for (const c of p.parts ?? []) gWalk(c, acc);
}
function gItem(m: any): MailListItemDTO {
  const labels: string[] = m.labelIds ?? [];
  return {
    provider: 'google', id: m.id, threadId: m.threadId ?? null, from: parseAddress(gHeader(m.payload, 'From')), to: parseAddressList(gHeader(m.payload, 'To')),
    subject: decodeWords(gHeader(m.payload, 'Subject') ?? ''), snippet: htmlToText(m.snippet ?? ''), date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : iso(gHeader(m.payload, 'Date')),
    unread: labels.includes('UNREAD'), hasAttachments: m.payload?.mimeType === 'multipart/mixed' || !!m.payload?.parts?.some((p: GPart) => p.filename),
    box: labels.includes('SENT') && !labels.includes('INBOX') ? 'sent' : 'inbox',
  };
}
/**
 * Lote de Gmail (multipart/mixed): hasta 100 GET en una sola petición HTTP. Devuelve el JSON de cada parte en el
 * mismo orden, o null si esa parte no fue 200.
 */
async function gmailBatch(at: string, paths: string[]): Promise<(any | null)[]> {
  if (!paths.length) return [];
  const b = `batch_${token(12)}`;
  const body = paths.map((p, k) => `--${b}\r\nContent-Type: application/http\r\nContent-ID: <i${k}>\r\n\r\nGET ${p}\r\n`).join('') + `--${b}--`;
  const res = await request(base('MAIL_GOOGLE_BATCH', 'https://gmail.googleapis.com/batch/gmail/v1'), {
    method: 'POST', headers: { authorization: `Bearer ${at}`, 'content-type': `multipart/mixed; boundary=${b}` }, body,
  });
  if (res.status === 401) throw new ProviderError(401, 'unauthorized', 'HTTP 401');
  if (!res.ok) throw new ProviderError(res.status, 'batch_failed', `HTTP ${res.status}`);
  const rb = /boundary="?([^";]+)"?/i.exec(res.headers.get('content-type') ?? '')?.[1];
  if (!rb) throw new ProviderError(502, 'batch_failed', 'Lote sin boundary');
  const out: (any | null)[] = new Array(paths.length).fill(null);
  for (const part of (await res.text()).split(`--${rb}`)) {
    const id = /Content-ID:\s*<?response-i(\d+)>?/i.exec(part)?.[1];
    const status = /HTTP\/[\d.]+\s+(\d{3})/.exec(part)?.[1];
    if (id == null || status !== '200') continue;
    const json = part.slice(part.indexOf('{'), part.lastIndexOf('}') + 1);
    try { out[Number(id)] = JSON.parse(json); } catch {}
  }
  return out;
}
/** Pide varios en paralelo, de a pocos (Gmail limita las ráfagas por usuario). */
async function inBatches<T, R>(list: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => { while (i < list.length) { const k = i++; out[k] = await fn(list[k]!); } }));
  return out;
}
/** Las direcciones de un correo, sin repetir. */
const everyone = (mails: { from: MailAddressDTO | null; to: MailAddressDTO[]; cc?: MailAddressDTO[] }[]) => {
  const by = new Map<string, MailAddressDTO>();
  for (const m of mails) for (const p of [m.from, ...m.to, ...(m.cc ?? [])]) if (p && (!by.has(p.email) || (!by.get(p.email)!.name && p.name))) by.set(p.email, p);
  return [...by.values()];
};
const saysOf = (items: MailListItemDTO[]): ThreadHead['says'] => [...new Map(items.flatMap((m) => (m.from && m.date ? [[m.from.email, { email: m.from.email, at: m.date, snippet: m.snippet }] as const] : []))).values()];
/** De a dos personas (en un grupo) mientras la consulta quepa; con más gente se pide ancho y se filtra al volver. */
const MAX_PAIRED = 6;
/** Arma la consulta de «alguna de estas personas» o «dos de estas personas» con la sintaxis de cada proveedor. */
export function whoQuery(who: Who, one: (email: string) => string, or: (x: string[]) => string, and: (a: string, b: string) => string): string {
  const each = who.people.map((list) => or(list.map(one)));
  if (!who.together || each.length > MAX_PAIRED) return or(each);
  return or(each.flatMap((a, i) => each.slice(i + 1).map((b) => and(a, b))));
}
const gOr = (x: string[]) => (x.length === 1 ? x[0]! : `{${x.join(' ')}}`);
export const gmailWho = (who: Who) => `${whoQuery(who, (e) => `{from:${quoteQ(e)} to:${quoteQ(e)} cc:${quoteQ(e)}}`, gOr, (a, b) => `(${a} ${b})`)} -in:drafts -in:chats`;
const kOr = (x: string[]) => (x.length === 1 ? x[0]! : `(${x.join(' OR ')})`);
export const graphWho = (who: Who) => whoQuery(who, (e) => `participants:${e.replace(/["'\s()]/g, '')}`, kOr, (a, b) => `(${a} AND ${b})`);
const G_GONE = ['DRAFT', 'TRASH', 'SPAM'];
const G_HEAD = `format=metadata&${['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'In-Reply-To'].map((h) => `metadataHeaders=${h}`).join('&')}&fields=${encodeURIComponent('id,messages(id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers,parts(filename)))')}`;
const gHeadUrl = (id: string) => `/users/me/threads/${encodeURIComponent(id)}?${G_HEAD}`;
const gKin = (m: any) => ({ id: m.id, internetId: gHeader(m.payload, 'Message-ID'), inReplyTo: gHeader(m.payload, 'In-Reply-To'), references: gHeader(m.payload, 'References') });
function gHead(t: any): ThreadHead | null {
  const live = (t?.messages ?? []).filter((m: any) => !(m.labelIds ?? []).some((l: string) => G_GONE.includes(l)));
  if (!live.length) return null;
  const kin = byHeaders(live.map(gKin)), items: ThreadHead['mails'] = live.map((m: any) => ({ ...gItem(m), cc: parseAddressList(gHeader(m.payload, 'Cc')), ...kin.get(m.id)! }));
  return { id: t.id, subject: items[0]!.subject, count: live.length, people: everyone(items), last: items.at(-1)!, unread: items.some((i) => i.unread), mails: items, says: saysOf(items),
    ...(live.every((m: any) => (m.labelIds ?? []).includes('CATEGORY_PROMOTIONS')) ? { promo: true } : {}) };
}
/** Un hilo que ya no está (404) no vuelve; cualquier otra falla sí se cuenta: no se muestra una lista a medias como si fuera todo. */
async function gHeads(at: string, ids: string[]): Promise<ThreadHead[]> {
  let got: any[];
  try { got = await gmailBatch(at, ids.map((id) => `/gmail/v1${gHeadUrl(id)}`)); } catch (e) { if (e instanceof ProviderError && e.status === 401) throw e; got = ids.map(() => null); }
  const miss = ids.map((id, k) => ({ id, k })).filter((x) => !got[x.k]);
  await inBatches(miss, 5, async ({ id, k }) => { got[k] = await api(at, `${gApi()}${gHeadUrl(id)}`).catch((e) => { if (e instanceof ProviderError && e.status === 404) return null; throw e; }); });
  return got.map(gHead).filter((x): x is ThreadHead => !!x);
}
/** A quién le mandé copia oculta: solo lo trae la copia que queda en mis enviados. */
const hidden = (bcc: MailAddressDTO[]) => (bcc.length ? { bcc } : {});
function gFull(m: any): Full {
  const acc = { plain: [] as string[], html: [] as string[], files: [] as (MailAttachmentInfoDTO & { cid?: string })[] };
  if (m.payload) gWalk(m.payload, acc);
  // Pegada en el texto: el HTML la llama por su Content-ID.
  const html = acc.html.join('\n'), files = acc.files.map(({ cid, ...f }): MailAttachmentInfoDTO => (cid && (html.includes(`cid:${cid}`) || html.includes(`cid:${encodeURIComponent(cid)}`)) ? { ...f, inline: true } : f)).filter(isContent);
  const body = acc.plain.length ? acc.plain.join('\n\n').trim() : htmlToText(html);
  return {
    ...gItem(m), hasAttachments: files.length > 0, cc: parseAddressList(gHeader(m.payload, 'Cc')), ...hidden(parseAddressList(gHeader(m.payload, 'Bcc'))), body: clip(body, MAX_BODY), attachments: files, html: html || null,
    internetId: gHeader(m.payload, 'Message-ID'), references: gHeader(m.payload, 'References'),
  };
}
/** El correo que se contesta, citado como lo hace Gmail. */
export function quoteBelow(m: { from: MailAddressDTO | null; date: string | null; body: string }, lang: 'es' | 'en' = 'es', timezone?: string): string {
  const say = (o: Intl.DateTimeFormatOptions) => { const at = (timeZone: string) => new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'es-CO', { timeZone, ...o }).format(new Date(m.date!)); try { return at(timezone || 'America/Bogota'); } catch { return at('America/Bogota'); } };
  const en = lang === 'en', when = !m.date ? '' : `${en ? 'On' : 'El'} ${say({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} ${en ? 'at' : 'a las'} ${say({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}, `;
  const who = (m.from?.name ? `${m.from.name} <${m.from.email}>` : m.from?.email ?? '').replace(/\s+/g, ' ');
  return `${when}${who} ${en ? 'wrote' : 'escribió'}:\n${m.body.trim().split('\n').map((l) => (l.startsWith('>') ? `>${l}` : `> ${l}`)).join('\n')}`;
}
const MAX_TRAIL = 60_000;
/** Lo que venían hablando, uno dentro de otro como lo hace Gmail: del último hacia atrás, hasta uno que ya traiga citado lo anterior. Lo que sale de chaggu no cita nada: con solo el último, quien entra no sabría de qué se habla. */
export function trailBelow(said: readonly Full[], lang?: 'es' | 'en', timezone?: string): string {
  const list: Full[] = [];
  for (let i = said.length - 1, room = MAX_TRAIL; i >= 0 && list.length < 12; i--) {
    const m = said[i]!;
    // El que se contesta va siempre; de los de antes, los que quepan.
    if (list.length && m.body.length > room) break;
    list.unshift(m); room -= m.body.length;
    if (quotedIn(m.body, 1).length) break;
  }
  return list.reduce((older, m) => quoteBelow({ ...m, body: [m.body.trim(), older].filter(Boolean).join('\n\n') }, lang, timezone), '');
}
function mime(out: ReplyOut, headers: Record<string, string | null>): string {
  const b = `chaggu_${token(12)}`;
  const head = Object.entries({
    To: out.to.map(fmtAddress).join(', '), ...(out.cc.length ? { Cc: out.cc.map(fmtAddress).join(', ') } : {}), ...(out.bcc?.length ? { Bcc: out.bcc.map(fmtAddress).join(', ') } : {}),
    Subject: encodeWords(out.subject), 'MIME-Version': '1.0', ...headers,
  }).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`);
  const text = Buffer.from(out.body, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');
  if (!out.files.length) return [...head, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', text].join('\r\n');
  const parts = [`--${b}`, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', text];
  for (const f of out.files) {
    const name = encodeWords(f.name.replace(/["\\]/g, "'"));
    parts.push(`--${b}`, `Content-Type: ${f.contentType}; name="${name}"`, `Content-Disposition: attachment; filename="${name}"`, 'Content-Transfer-Encoding: base64', '',
      f.bytes.toString('base64').replace(/.{76}/g, '$&\r\n'));
  }
  parts.push(`--${b}--`);
  return [...head, `Content-Type: multipart/mixed; boundary="${b}"`, '', ...parts].join('\r\n');
}

const UPLOAD_MS = 180_000, JSON_POST = { method: 'POST', headers: { 'content-type': 'application/json' } };
const gUpload = () => { const u = new URL(gApi()); return `${u.origin}/upload${u.pathname}`; };
/** Lo que pasa de unos 5 MB no cabe en una petición normal de Gmail: va por su puerta de subidas. El Bcc lo entrega Gmail, y nadie más lo ve. */
async function gSend(at: string, raw: string, threadId: string | null): Promise<{ threadId: string | null }> {
  const meta = threadId ? { threadId } : {}, bytes = Buffer.from(raw, 'utf8');
  let j: any;
  if (bytes.length <= 5 * 1024 * 1024) j = await api(at, `${gApi()}/users/me/messages/send`, { ...JSON_POST, body: JSON.stringify({ raw: bytes.toString('base64url'), ...meta }) });
  else {
    const b = `chaggu_up_${randomBytes(12).toString('hex')}`;
    const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${b}\r\nContent-Type: message/rfc822\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
    j = await api(at, `${gUpload()}/users/me/messages/send?uploadType=multipart`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${b}` }, body }, UPLOAD_MS);
  }
  return { threadId: typeof j?.threadId === 'string' ? j.threadId : null };
}

/** Prioritarios u Otros en Outlook (solo en Recibidos). */
const outlookClass = (q: z.infer<typeof MailListQuery>) => (q.box !== 'inbox' || !q.category || q.category === 'any' ? null : q.category === 'primary' || q.category === 'focused' ? 'focused' : 'other');
/** Outlook: KQL para $search (texto, persona, fechas, adjuntos, categoría); $filter cuando no hay texto. */
export function graphListUrl(q: z.infer<typeof MailListQuery>): string {
  const folder = q.box === 'inbox' ? '/me/mailFolders/inbox/messages' : q.box === 'sent' ? '/me/mailFolders/sentitems/messages' : '/me/messages';
  const p = new URLSearchParams({ $top: String(PAGE), $select: 'id,conversationId,subject,bodyPreview,from,toRecipients,receivedDateTime,sentDateTime,isRead,hasAttachments,inferenceClassification' });
  if (q.q || q.from || q.to || q.label) {
    const k: string[] = [];
    if (q.q) k.push(q.q.replace(/"/g, ''));
    if (q.from) k.push(`from:${quoteQ(q.from)}`);
    if (q.to) k.push(`to:${quoteQ(q.to)}`);
    if (q.label) k.push(`category:${quoteQ(q.label)}`);
    if (q.after) k.push(`received>=${q.after}`);
    if (q.before) k.push(`received<=${q.before}`);
    if (truthy(q.attachments)) k.push('hasattachments:true');
    p.set('$search', `"${k.join(' AND ').replace(/"/g, "'")}"`);
  } else {
    const f: string[] = [];
    if (q.after) f.push(`receivedDateTime ge ${q.after}T00:00:00Z`);
    if (q.before) f.push(`receivedDateTime lt ${nextDay(q.before)}T00:00:00Z`);
    if (truthy(q.attachments)) f.push('hasAttachments eq true');
    if (truthy(q.unread)) f.push('isRead eq false');
    const ic = outlookClass(q);
    if (ic) f.push(`inferenceClassification eq '${ic}'`);
    if (f.length) p.set('$filter', f.join(' and '));
    p.set('$orderby', 'receivedDateTime desc');
  }
  return `${msApi()}${folder}?${p}`;
}
const msAddr = (r: any): MailAddressDTO | null => (r?.emailAddress?.address ? { name: r.emailAddress.name || null, email: String(r.emailAddress.address).toLowerCase() } : null);
const msAddrs = (l: any[] | undefined) => (l ?? []).map(msAddr).filter((x): x is MailAddressDTO => !!x);
function msItem(m: any, box: 'inbox' | 'sent'): MailListItemDTO {
  return {
    provider: 'microsoft', id: m.id, threadId: m.conversationId ?? null, from: msAddr(m.from), to: msAddrs(m.toRecipients), subject: m.subject ?? '',
    snippet: flat(m.bodyPreview ?? ''), date: m.receivedDateTime ?? m.sentDateTime ?? null, unread: m.isRead === false, hasAttachments: !!m.hasAttachments, box,
  };
}
const MS_ITEM = 'id,conversationId,subject,bodyPreview,from,toRecipients,ccRecipients,receivedDateTime,sentDateTime,isRead,isDraft,hasAttachments,parentFolderId,internetMessageId,conversationIndex';
const msKin = (list: any[]) => byIndex(list.map((m) => ({ id: m.id, index: m.conversationIndex })));
/** La papelera del buzón: lo que está ahí no se muestra. Si no se puede saber cuál es, no se esconde nada. */
const msTrash = (at: string): Promise<string | null> => api(at, `${msApi()}/me/mailFolders/deleteditems?$select=id`).then((f) => f.id ?? null, (e) => { if (e instanceof ProviderError && e.status === 401) throw e; return null; });
const msLive = (list: any[], trash: string | null) => list.filter((m) => !m.isDraft && !(trash && m.parentFolderId === trash));
const msBody = (m: any) => { const raw = m.body?.content ?? ''; return m.body?.contentType === 'html' || /<(p|div|br|html|body|table|span)\b/i.test(raw) ? htmlToText(raw) : String(raw).trim(); };
const msFiles = (list: any[]): MailAttachmentInfoDTO[] => list.filter((a: any) => a['@odata.type'] !== '#microsoft.graph.itemAttachment')
  .map((a: any): MailAttachmentInfoDTO => ({ id: a.id, name: a.name ?? 'adjunto', size: Number(a.size ?? 0), contentType: a.contentType ?? 'application/octet-stream', ...(a.isInline ? { inline: true as const } : {}) })).filter(isContent);
const byConversation = (id: string) => `conversationId eq '${id.replace(/'/g, "''")}'`;
function msHead(id: string, list: any[], count: number | null): ThreadHead {
  const kin = msKin(list), items = list.map((m) => ({ ...msItem(m, 'inbox'), cc: msAddrs(m.ccRecipients), ...kin.get(m.id)! })).sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return { id, subject: items[0]!.subject, count, people: everyone(items), last: items.at(-1)!, unread: items.some((i) => i.unread), mails: items, says: saysOf(items) };
}
const msRecip = (a: MailAddressDTO) => ({ emailAddress: { address: a.email, ...(a.name ? { name: a.name } : {}) } });
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** Lo que Graph recibe dentro de una petición. Un archivo más grande se sube por partes, de menos de 4 MB cada una. */
const MS_INLINE = 3 * 1024 * 1024, MS_PART = 3 * 1024 * 1024;
const msFile = (f: OutFile) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: f.name, contentType: f.contentType, contentBytes: f.bytes.toString('base64') });
const msSmall = (files: OutFile[]) => files.reduce((n, f) => n + f.bytes.length, 0) <= MS_INLINE;
const msPeople = (out: ReplyOut) => ({ toRecipients: out.to.map(msRecip), ccRecipients: out.cc.map(msRecip), bccRecipients: (out.bcc ?? []).map(msRecip) });
async function msAttach(at: string, id: string, f: OutFile) {
  const url = `${msApi()}/me/messages/${encodeURIComponent(id)}/attachments`;
  if (f.bytes.length < MS_INLINE) { await api(at, url, { ...JSON_POST, body: JSON.stringify(msFile(f)) }, UPLOAD_MS); return; }
  const { uploadUrl } = await api(at, `${url}/createUploadSession`, { ...JSON_POST, body: JSON.stringify({ AttachmentItem: { attachmentType: 'file', name: f.name, size: f.bytes.length, contentType: f.contentType } }) });
  for (let from = 0; from < f.bytes.length; from += MS_PART) {
    const part = f.bytes.subarray(from, from + MS_PART);
    // La dirección ya trae su permiso: con el token, Microsoft la rechaza.
    const r = await request(uploadUrl, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'content-range': `bytes ${from}-${from + part.length - 1}/${f.bytes.length}` }, body: part }, UPLOAD_MS);
    if (!r.ok) throw new ProviderError(r.status, 'upload_failed', `Outlook respondió HTTP ${r.status}`);
  }
}
/** Lo que Outlook puso solo en el borrador de una respuesta: el correo de antes, con las imágenes que traía. Se quita, y queda `text`. */
async function msBare(at: string, one: string, text: string) {
  const had = await api(at, `${one}/attachments?$select=id`);
  for (const a of had.value ?? []) await api(at, `${one}/attachments/${encodeURIComponent(a.id)}`, { method: 'DELETE' });
  await api(at, one, { ...JSON_POST, method: 'PATCH', body: JSON.stringify({ body: { contentType: 'Text', content: text } }) });
}
/** Un borrador que sale enseguida: es la manera de adjuntar algo pesado y de saber en qué hilo quedó. `text`: todo lo que dice, sin lo que Outlook cita. Si algo falla, no queda guardado. */
async function msDraft(at: string, make: () => Promise<any>, files: OutFile[], text?: string): Promise<{ threadId: string | null }> {
  const d = await make(), one = `${msApi()}/me/messages/${encodeURIComponent(d.id)}`;
  try { if (text !== undefined) await msBare(at, one, text); for (const f of files) await msAttach(at, d.id, f); await api(at, `${one}/send`, { method: 'POST' }); }
  catch (e) { await api(at, one, { method: 'DELETE' }).catch(() => {}); throw e; }
  return { threadId: typeof d.conversationId === 'string' ? d.conversationId : null };
}

export const PROVIDERS: Record<MailProvider, Provider> = {
  google: {
    label: 'Gmail',
    configured: () => !!(config.google.clientId && config.google.clientSecret),
    authorize: (state, verifier) => `${base('MAIL_GOOGLE_AUTH', 'https://accounts.google.com/o/oauth2/v2/auth')}?${new URLSearchParams({
      client_id: config.google.clientId, redirect_uri: ssoRedirect('google'), response_type: 'code', scope: GOOGLE_MAIL_SCOPE,
      access_type: 'offline', prompt: 'select_account consent', include_granted_scopes: 'true', state, code_challenge: s256(verifier), code_challenge_method: 'S256',
    })}`,
    exchange: async (code, verifier) => toTokens(await form(base('MAIL_GOOGLE_TOKEN', 'https://oauth2.googleapis.com/token'), {
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: ssoRedirect('google'), client_id: config.google.clientId, client_secret: config.google.clientSecret,
    })),
    refresh: async (refresh) => toTokens(await form(base('MAIL_GOOGLE_TOKEN', 'https://oauth2.googleapis.com/token'), {
      grant_type: 'refresh_token', refresh_token: refresh, client_id: config.google.clientId, client_secret: config.google.clientSecret,
    }), refresh),
    async revoke(t) { await request(`${base('MAIL_GOOGLE_REVOKE', 'https://oauth2.googleapis.com/revoke')}?token=${encodeURIComponent(t)}`, { method: 'POST' }).catch(() => {}); },
    async list(at, q) {
      const p = new URLSearchParams({ maxResults: String(PAGE), q: gmailQuery(q) });
      if (q.page) p.set('pageToken', q.page);
      const j = await api(at, `${gApi()}/users/me/messages?${p}`);
      const ids: string[] = (j.messages ?? []).map((m: any) => m.id);
      const meta = `format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date&fields=${encodeURIComponent('id,threadId,labelIds,snippet,internalDate,payload(mimeType,headers,parts(filename))')}`;
      // Una sola petición HTTP para los 50 (lote de Gmail); si el lote falla, de a 10 en paralelo.
      const one = async (id: string) => gItem(await api(at, `${gApi()}/users/me/messages/${encodeURIComponent(id)}?${meta}`));
      let items: MailListItemDTO[];
      try { items = (await gmailBatch(at, ids.map((id) => `/gmail/v1/users/me/messages/${encodeURIComponent(id)}?${meta}`))).map((m, k) => (m ? gItem(m) : null)) as MailListItemDTO[]; }
      catch { items = await inBatches(ids, 10, one); }
      // Lo que el lote no trajo (p. ej. 429 en un item) se pide suelto.
      for (let k = 0; k < ids.length; k++) if (!items[k]) items[k] = await one(ids[k]!);
      return { items, nextPage: j.nextPageToken ?? null };
    },
    async get(at, id) {
      const m = await api(at, `${gApi()}/users/me/messages/${encodeURIComponent(id)}?format=full`);
      return gFull(m);
    },
    async threads(at, who, page) {
      const p = new URLSearchParams({ maxResults: String(THREAD_PAGE), q: gmailWho(who) });
      if (page) p.set('pageToken', page);
      const j = await api(at, `${gApi()}/users/me/threads?${p}`);
      return { threads: await gHeads(at, (j.threads ?? []).map((t: any) => t.id)), next: j.nextPageToken ?? null };
    },
    heads: (at, ids) => gHeads(at, ids),
    async thread(at, id) {
      const t = await api(at, `${gApi()}/users/me/threads/${encodeURIComponent(id)}?format=full`);
      const live = (t.messages ?? []).filter((m: any) => !(m.labelIds ?? []).some((l: string) => G_GONE.includes(l))), kin = byHeaders(live.map(gKin));
      return { mails: live.slice(-THREAD_MAX).map((m: any): Full => ({ ...gFull(m), ...kin.get(m.id) })), cut: live.length > THREAD_MAX };
    },
    async attachment(at, messageId, attachmentId) {
      const j = await api(at, `${gApi()}/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`);
      return { bytes: b64u(j.data ?? '') };
    },
    async unread(at) {
      const p = new URLSearchParams({ maxResults: String(UNREAD_CAP), q: 'in:inbox category:primary is:unread', fields: 'messages(id)' });
      return ((await api(at, `${gApi()}/users/me/messages?${p}`)).messages ?? []).length;
    },
    send: (at, out) => gSend(at, mime(out, {}), null),
    async reply(at, o, out) { await gSend(at, mime({ ...out, body: [out.body, o.quote].filter(Boolean).join('\n\n') }, { 'In-Reply-To': o.internetId, References: [o.references, o.internetId].filter(Boolean).join(' ') || null }), o.threadId); },
  },
  microsoft: {
    label: 'Outlook',
    configured: () => !!(config.microsoft.clientId && config.microsoft.clientSecret),
    authorize: (state, verifier) => `${base('MAIL_MS_AUTH', 'https://login.microsoftonline.com/organizations/oauth2/v2.0/authorize')}?${new URLSearchParams({
      client_id: config.microsoft.clientId, redirect_uri: ssoRedirect('microsoft'), response_type: 'code', scope: MS_MAIL_SCOPE, prompt: 'select_account',
      state, code_challenge: s256(verifier), code_challenge_method: 'S256',
    })}`,
    exchange: async (code, verifier) => toTokens(await form(base('MAIL_MS_TOKEN', 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token'), {
      grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: ssoRedirect('microsoft'), client_id: config.microsoft.clientId, client_secret: config.microsoft.clientSecret, scope: MS_MAIL_SCOPE,
    })),
    refresh: async (refresh) => toTokens(await form(base('MAIL_MS_TOKEN', 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token'), {
      grant_type: 'refresh_token', refresh_token: refresh, client_id: config.microsoft.clientId, client_secret: config.microsoft.clientSecret, scope: MS_MAIL_SCOPE,
    }), refresh),
    async list(at, q) {
      // La página siguiente es la URL que da Graph: solo se sigue si es de Graph (nada de URLs arbitrarias).
      let url = graphListUrl(q);
      if (q.page) {
        if (!q.page.startsWith(`${msApi()}/`)) throw badRequest('Página inválida');
        url = q.page;
      }
      const j = await api(at, url, { headers: { ConsistencyLevel: 'eventual' } });
      let items = (j.value ?? []).map((m: any) => msItem(m, q.box === 'sent' ? 'sent' : 'inbox'));
      // Con $search Graph no deja filtrar por leído: se filtra aquí.
      const searching = !!(q.q || q.from || q.to || q.label);
      if (truthy(q.unread) && searching) items = items.filter((i: MailListItemDTO) => i.unread);
      const ic = outlookClass(q);
      if (ic && searching) {
        const cls = new Map<string, string>((j.value ?? []).map((m: any) => [m.id, m.inferenceClassification ?? 'focused']));
        items = items.filter((i: MailListItemDTO) => cls.get(i.id) === ic);
      }
      return { items, nextPage: j['@odata.nextLink'] ?? null };
    },
    async unread(at) {
      const p = new URLSearchParams({ $filter: "isRead eq false and inferenceClassification eq 'focused'", $top: '1', $count: 'true', $select: 'id' });
      const j = await api(at, `${msApi()}/me/mailFolders/inbox/messages?${p}`, { headers: { ConsistencyLevel: 'eventual' } });
      return Math.min(UNREAD_CAP, Number(j['@odata.count'] ?? 0));
    },
    async get(at, id) {
      const sel = 'id,conversationId,subject,bodyPreview,body,from,toRecipients,ccRecipients,bccRecipients,receivedDateTime,sentDateTime,isRead,hasAttachments,internetMessageId';
      // Una sola petición: el correo y la lista de adjuntos (sin su contenido).
      const m = await api(at, `${msApi()}/me/messages/${encodeURIComponent(id)}?$select=${sel}&$expand=${encodeURIComponent('attachments($select=id,name,size,contentType,isInline)')}`, { headers: { prefer: 'outlook.body-content-type="text"' } });
      const files = m.hasAttachments
        ? msFiles((Array.isArray(m.attachments) ? m.attachments : (await api(at, `${msApi()}/me/messages/${encodeURIComponent(id)}/attachments?$select=id,name,size,contentType,isInline`)).value) ?? [])
        : [];
      // Aunque se pida texto, algunos buzones devuelven HTML: se limpia igual.
      return { ...msItem(m, 'inbox'), cc: msAddrs(m.ccRecipients), ...hidden(msAddrs(m.bccRecipients)), body: clip(msBody(m), MAX_BODY), attachments: files, internetId: m.internetMessageId ?? null, references: null };
    },
    async threads(at, who, page) {
      if (page && !page.startsWith(`${msApi()}/`)) throw badRequest('Página inválida');
      const p = new URLSearchParams({ $top: String(PAGE), $select: MS_ITEM, $search: `"${graphWho(who)}"` });
      const [j, trash] = await Promise.all([api(at, page ?? `${msApi()}/me/messages?${p}`, { headers: { ConsistencyLevel: 'eventual' } }), msTrash(at)]);
      const by = new Map<string, any[]>();
      for (const m of msLive(j.value ?? [], trash)) if (m.conversationId) by.set(m.conversationId, [...(by.get(m.conversationId) ?? []), m]);
      // Solo se ven los correos que coincidieron: cuántos tiene el hilo entero se sabe al abrirlo.
      return { threads: [...by].map(([id, list]) => msHead(id, list, null)), next: j['@odata.nextLink'] ?? null };
    },
    async heads(at, ids) {
      const trash = await msTrash(at);
      const all = await inBatches(ids, 4, async (id) => {
        const p = new URLSearchParams({ $top: String(THREAD_MAX), $select: MS_ITEM, $filter: byConversation(id) });
        const live = msLive((await api(at, `${msApi()}/me/messages?${p}`)).value ?? [], trash);
        return live.length ? msHead(id, live, live.length) : null;
      });
      return all.filter((x): x is ThreadHead => !!x);
    },
    async thread(at, id) {
      const p = new URLSearchParams({ $top: '50', $select: `${MS_ITEM},bccRecipients,body`, $filter: byConversation(id) });
      const trash = await msTrash(at);
      const all: any[] = [];
      // Graph no deja ordenar cuando se filtra por hilo: se trae todo (con tope) y se ordena aquí.
      let url: string | null = `${msApi()}/me/messages?${p}`;
      for (let n = 0; url && n < 6; n++) {
        const j: any = await api(at, url, { headers: { prefer: 'outlook.body-content-type="text"' } });
        all.push(...(j.value ?? []));
        url = j['@odata.nextLink']?.startsWith(`${msApi()}/`) ? j['@odata.nextLink'] : null;
      }
      const seen = new Set<string>();
      const live = msLive(all, trash).sort((a, b) => String(a.receivedDateTime).localeCompare(String(b.receivedDateTime)))
        // Un correo que me copié a mí está en Enviados y en Recibidos.
        .filter((m) => !m.internetMessageId || (!seen.has(m.internetMessageId) && !!seen.add(m.internetMessageId)));
      const kin = msKin(live), mails = await inBatches(live.slice(-THREAD_MAX), 4, async (m): Promise<Full> => ({
        ...msItem(m, 'inbox'), ...kin.get(m.id), cc: msAddrs(m.ccRecipients), ...hidden(msAddrs(m.bccRecipients)), body: clip(msBody(m), MAX_BODY), internetId: m.internetMessageId ?? null, references: null,
        attachments: m.hasAttachments ? msFiles((await api(at, `${msApi()}/me/messages/${encodeURIComponent(m.id)}/attachments?$select=id,name,size,contentType,isInline`)).value ?? []) : [],
      }));
      return { mails, cut: !!url || live.length > THREAD_MAX };
    },
    async html(at, id) {
      const m = await api(at, `${msApi()}/me/messages/${encodeURIComponent(id)}?$select=body`);
      return m.body?.contentType === 'html' && m.body.content ? String(m.body.content) : null;
    },
    async attachment(at, messageId, attachmentId) {
      const res = await request(`${msApi()}/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/$value`, { headers: { authorization: `Bearer ${at}` } }, 60_000);
      if (!res.ok) throw new ProviderError(res.status, 'attachment_failed', `Outlook respondió HTTP ${res.status}`);
      return { bytes: Buffer.from(await res.arrayBuffer()) };
    },
    send(at, out) {
      const inside = msSmall(out.files);
      return msDraft(at, () => api(at, `${msApi()}/me/messages`, { ...JSON_POST, body: JSON.stringify({ subject: out.subject, body: { contentType: 'Text', content: out.body }, ...msPeople(out), ...(inside && out.files.length ? { attachments: out.files.map(msFile) } : {}) }) }, UPLOAD_MS), inside ? [] : out.files);
    },
    async reply(at, o, out) {
      const inside = msSmall(out.files), one = `${msApi()}/me/messages/${encodeURIComponent(o.externalId)}`;
      const body = JSON.stringify({ message: { ...msPeople(out), ...(inside && !o.bare ? { attachments: out.files.map(msFile) } : {}) }, comment: escapeHtml(out.body).replace(/\n/g, '<br>') });
      if (o.bare) await msDraft(at, () => api(at, `${one}/createReply`, { ...JSON_POST, body }), out.files, [out.body, o.quote].filter(Boolean).join('\n\n'));
      else if (inside) await api(at, `${one}/reply`, { ...JSON_POST, body }, UPLOAD_MS);
      else await msDraft(at, () => api(at, `${one}/createReply`, { ...JSON_POST, body }), out.files);
    },
  },
};
export const isMailProvider = (p: string): p is MailProvider => p === 'google' || p === 'microsoft';
const missing = (p: MailProvider) => (!mailEnabled() ? OFF_REASON : PROVIDERS[p].configured() ? null : `Falta configurar ${PROVIDERS[p].label} en el servidor`);

// ---------- Conexiones ----------
export async function listConnections(userId: string): Promise<MailConnectionDTO[]> {
  const [{ rows }, may] = await Promise.all([pool.query('SELECT id, provider, account_email, status FROM mail_connections WHERE user_id = $1 ORDER BY created_at, id', [userId]), channelsOf(userId)]);
  // Si solo se le abrió uno de los dos, el otro ni se nombra.
  const open = (['google', 'microsoft'] as const).filter((p) => may[p]);
  return (open.length ? open : ['google', 'microsoft'] as const).map((p) => {
    const mine = rows.filter((x) => x.provider === p), r = mine.find((x) => x.status === 'active') ?? mine[0];
    const off = missing(p), closed = !off && !may[p];
    return { provider: p, label: PROVIDERS[p].label, available: !off && !closed, unavailableReason: off ?? (closed ? CLOSED : null), ...(closed ? { closed: true as const } : {}), status: r ? r.status : 'none', accountEmail: r?.account_email ?? null,
      accounts: mine.map((x) => ({ id: x.id, email: x.account_email, status: x.status })) };
  });
}

// ---------- Varias cuentas del mismo proveedor ----------
/**
 * Cuál cuenta: por su id, por su dirección (lo que quedó guardado al compartir) o, sin decir nada, la que se usa por defecto: la
 * activa más antigua.
 */
export interface Pick { id?: string | null; email?: string | null }
export interface Account { id: string; provider: MailProvider; email: string | null; status: 'active' | 'reconnect'; first: boolean }
const MAX_ACCOUNTS = 5;
export async function accountsOf(userId: string, provider?: MailProvider): Promise<Account[]> {
  const { rows } = await pool.query(
    `SELECT id, provider, account_email, status, row_number() OVER (PARTITION BY provider ORDER BY created_at, id) = 1 AS first
       FROM mail_connections WHERE user_id = $1 AND ($2::text IS NULL OR provider = $2) ORDER BY created_at, id`, [userId, provider ?? null]);
  return rows.map((r) => ({ id: r.id, provider: r.provider, email: r.account_email, status: r.status, first: r.first }));
}
async function pickAccount(userId: string, provider: MailProvider, pick: Pick = {}): Promise<Account> {
  const all = await accountsOf(userId, provider);
  const a = pick.id ? all.find((x) => x.id === pick.id) : pick.email ? all.find((x) => x.email?.toLowerCase() === pick.email!.toLowerCase()) : all.find((x) => x.status === 'active') ?? all[0];
  if (!a) throw new ApiError(409, 'not_connected', `Conecta tu ${PROVIDERS[provider].label} para ver tus correos`);
  return a;
}
/**
 * El id de un correo o de un hilo lleva adentro su cuenta cuando no es la primera de ese proveedor («<cuenta>~<id>»). Así todo lo que
 * ya guarda ids (pines, cuadrícula, apps publicadas) sirve con varias cuentas sin saberlo.
 */
export const wrapId = (a: Account, raw: string) => (a.first ? raw : `${a.id}~${raw}`);
export async function unwrapId(userId: string, provider: MailProvider, id: string): Promise<{ account: Account; raw: string }> {
  const m = /^([0-9a-f]{8}-[0-9a-f-]{27})~(.+)$/s.exec(id);
  if (m) return { account: await pickAccount(userId, provider, { id: m[1] }), raw: m[2]! };
  const all = await accountsOf(userId, provider);
  return { account: all.find((x) => x.first) ?? await pickAccount(userId, provider), raw: id };
}

export async function startConnect(userId: string, provider: MailProvider, opts: { platform: string; redirectScheme?: string | null; proofChallenge: string }) {
  const why = missing(provider);
  if (why) throw new ApiError(503, 'provider_unavailable', why);
  if (!(await canUse(userId, provider))) throw new ApiError(403, 'provider_closed', CLOSED);
  const state = `mail_${token(32)}`;
  const verifier = token(48);
  await pool.query(
    `INSERT INTO mail_flows (state_hash, user_id, provider, verifier, platform, native_scheme, proof_challenge, expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(mins => $8))`,
    [sha(state), userId, provider, verifier, opts.platform, opts.redirectScheme ?? null, opts.proofChallenge, FLOW_TTL_MIN],
  );
  return { url: PROVIDERS[provider].authorize(state, verifier) };
}
export const isMailState = (state: string | undefined) => !!state && state.startsWith('mail_');

function backTo(platform: string, scheme: string | null, params: Record<string, string>) {
  const q = new URLSearchParams({ mail: '1', ...params });
  if (platform === 'web') return `${config.publicOrigin}/correo?${q}`;
  // El escritorio da el permiso en el navegador y vuelve a su misma pantalla: ahí quedó la prueba de quien empezó.
  if (platform === 'desktop') return `chaggu://correo?${q}`;
  return `${scheme || 'chaggu'}://mail/connected?${q}`;
}

/** El callback nunca activa credenciales: entrega un recibo que solo canjea el cliente que tiene la prueba. */
export async function finishConnect(query: Record<string, string | undefined>, provider: MailProvider): Promise<string> {
  if (!mailEnabled()) return backTo('web', null, { error: 'disabled' });
  const { rows } = await pool.query('DELETE FROM mail_flows WHERE state_hash = $1 AND provider = $2 RETURNING *', [sha(query.state ?? ''), provider]);
  const flow = rows[0];
  if (!flow || new Date(flow.expires_at) < new Date()) return backTo('web', null, { error: 'expired' });
  const back = (p: Record<string, string>) => backTo(flow.platform, flow.native_scheme, { provider: flow.provider, ...p });
  if (query.error) return back({ error: connectError(query) });
  if (!query.code) return back({ error: 'no_code' });
  try {
    const tk = await PROVIDERS[provider].exchange(query.code, flow.verifier);
    if (!tk.access) return back({ error: 'failed' });
    if (unticked(provider, tk.scope)) return back({ error: 'missing_permission' });
    const receipt = token(32);
    await pool.query('DELETE FROM mail_confirmations WHERE expires_at < now()');
    await pool.query(
      `INSERT INTO mail_confirmations (receipt_hash, user_id, provider, proof_challenge, tokens_enc, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6))`,
      [sha(receipt), flow.user_id, provider, flow.proof_challenge, seal(JSON.stringify(tk)), CONFIRM_TTL_SECONDS],
    );
    return back({ receipt });
  } catch {
    // Los errores del proveedor pueden traer códigos o credenciales: nunca se registran.
    return back({ error: 'failed' });
  }
}

export async function confirmConnect(userId: string, input: { receipt: string; proofVerifier: string }) {
  if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  return tx(async (c) => {
    const { rows } = await c.query(
      `DELETE FROM mail_confirmations WHERE receipt_hash = $1 AND user_id = $2 AND proof_challenge = $3 AND expires_at > now() RETURNING *`,
      [sha(input.receipt), userId, s256(input.proofVerifier)],
    );
    const p = rows[0];
    if (!p) throw new ApiError(409, 'mail_confirmation_invalid', 'La conexión venció o no pertenece a esta sesión. Conecta el correo de nuevo.');
    const tk: Tokens = JSON.parse(open(p.tokens_enc)!);
    await c.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    const others = await c.query("SELECT count(*)::int AS n FROM mail_connections WHERE user_id = $1 AND provider = $2 AND lower(COALESCE(account_email, '')) <> lower(COALESCE($3, ''))", [userId, p.provider, tk.email]);
    if (others.rows[0].n >= MAX_ACCOUNTS) throw new ApiError(409, 'mail_accounts_limit', `Puedes conectar hasta ${MAX_ACCOUNTS} cuentas de ${PROVIDERS[p.provider as MailProvider].label}`);
    await c.query(
      `INSERT INTO mail_connections (user_id, provider, account_email, scopes, access_token_enc, refresh_token_enc, expires_at, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7), 'active', now())
       ON CONFLICT (user_id, provider, lower(COALESCE(account_email, ''))) DO UPDATE SET account_email = EXCLUDED.account_email, scopes = EXCLUDED.scopes,
         access_token_enc = EXCLUDED.access_token_enc, refresh_token_enc = EXCLUDED.refresh_token_enc, expires_at = EXCLUDED.expires_at,
         status = 'active', updated_at = now(), generation = gen_random_uuid()`,
      [userId, p.provider, tk.email, tk.scope, seal(tk.access), seal(tk.refresh), Math.max(60, tk.expiresIn - 60)],
    );
    await audit(c, userId, 'mail.connected', { type: 'user', id: userId }, { provider: p.provider });
    return { ok: true as const, provider: p.provider as MailProvider };
  });
}

/** Una cuenta (accountId) o, como lo piden las apps publicadas, todas las de ese proveedor. */
export async function disconnect(userId: string, provider: MailProvider, accountId?: string) {
  bumpUser(userId);
  await pool.query('DELETE FROM mail_flows WHERE user_id = $1 AND provider = $2', [userId, provider]);
  await pool.query('DELETE FROM mail_confirmations WHERE user_id = $1 AND provider = $2', [userId, provider]);
  const { rows } = await pool.query('DELETE FROM mail_connections WHERE user_id = $1 AND provider = $2 AND ($3::uuid IS NULL OR id = $3) RETURNING account_email, access_token_enc, refresh_token_enc', [userId, provider, accountId ?? null]);
  for (const r of rows) { const t = open(r.refresh_token_enc) ?? open(r.access_token_enc); if (t) await PROVIDERS[provider].revoke?.(t); }
  // Las respuestas programadas de esa cuenta ya no pueden salir.
  await pool.query(
    `UPDATE mail_replies r SET status = 'cancelled', error = 'Se desconectó el correo' FROM shared_emails e
      WHERE r.email_id = e.id AND r.status = 'queued' AND r.user_id = $1 AND e.provider = $2
        AND ($3::uuid IS NULL OR lower(e.account_email) = ANY($4::text[]))`, [userId, provider, accountId ?? null, rows.map((r) => (r.account_email ?? '').toLowerCase())]);
  return { ok: true };
}

/** Se elimina la cuenta: se van sus buzones con las credenciales, lo que tenía fijado y lo que iba a salir. Lo que se devuelve, después de confirmar: le avisa a Google. */
export async function forget(c: Tx, userId: string): Promise<() => Promise<unknown>> {
  for (const table of ['mail_flows', 'mail_confirmations', 'mail_pins']) await c.query(`DELETE FROM ${table} WHERE user_id = $1`, [userId]);
  await c.query("UPDATE mail_replies SET status = 'cancelled', error = 'Se eliminó la cuenta' WHERE user_id = $1 AND status = 'queued'", [userId]);
  const { rows } = await c.query('DELETE FROM mail_connections WHERE user_id = $1 RETURNING provider, access_token_enc, refresh_token_enc', [userId]);
  return async () => {
    bumpUser(userId);
    await Promise.all(rows.map(async (r) => { const t = open(r.refresh_token_enc) ?? open(r.access_token_enc); if (t) await PROVIDERS[r.provider as MailProvider].revoke?.(t); }));
  };
}

const reconnect = (p: MailProvider) => new ApiError(409, 'reconnect_required', `Vuelve a conectar ${PROVIDERS[p].label}: el permiso venció o se revocó`);
/** Token vigente; si venció se renueva con compare-and-swap. Si el proveedor lo rechaza, queda «reconectar». */
async function accessToken(userId: string, provider: MailProvider, account: Account): Promise<{ access: string; email: string | null }> {
  const r = (await pool.query('SELECT * FROM mail_connections WHERE id = $1 AND user_id = $2', [account.id, userId])).rows[0];
  if (!r) throw new ApiError(409, 'not_connected', `Conecta tu ${PROVIDERS[provider].label} para ver tus correos`);
  if (r.status === 'reconnect') throw reconnect(provider);
  if (r.expires_at && new Date(r.expires_at).getTime() > Date.now() + 30_000) return { access: open(r.access_token_enc)!, email: r.account_email };
  const refresh = open(r.refresh_token_enc);
  const mark = () => pool.query("UPDATE mail_connections SET status = 'reconnect', updated_at = now() WHERE id = $1 AND generation = $2", [r.id, r.generation]);
  if (!refresh) { await mark(); throw reconnect(provider); }
  try {
    const tk = await PROVIDERS[provider].refresh(refresh);
    await pool.query(
      `UPDATE mail_connections SET access_token_enc = $3, refresh_token_enc = COALESCE($4, refresh_token_enc), expires_at = now() + make_interval(secs => $5), updated_at = now()
       WHERE id = $1 AND generation = $2`,
      [r.id, r.generation, seal(tk.access), seal(tk.refresh), Math.max(60, tk.expiresIn - 60)],
    );
    return { access: tk.access, email: r.account_email ?? tk.email };
  } catch (e) {
    if (e instanceof ProviderError && e.status >= 400 && e.status < 500) { await mark(); throw reconnect(provider); }
    throw new ApiError(502, 'provider_unreachable', `${PROVIDERS[provider].label} no respondió; inténtalo de nuevo`);
  }
}
/** Llama al proveedor; un 401 marca la conexión para reconectar. */
export async function withProvider<T>(userId: string, provider: MailProvider, fn: (at: string, email: string | null) => Promise<T>, pick?: Account | Pick): Promise<T> {
  if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const account = pick && 'first' in pick ? pick : await pickAccount(userId, provider, pick);
  const { access, email } = await accessToken(userId, provider, account);
  try { return await fn(access, email); } catch (e) {
    if (e instanceof ApiError) throw e;
    if (e instanceof ProviderError) {
      if (e.status === 401) { await pool.query("UPDATE mail_connections SET status = 'reconnect' WHERE id = $1", [account.id]); throw reconnect(provider); }
      // Reconectar no lo arregla: falta prender la API en el proyecto de Google.
      if (e.code === 'SERVICE_DISABLED' || e.code === 'accessNotConfigured') throw new ApiError(503, 'mail_api_off', 'Gmail todavía no está prendido en chaggu: falta activar la Gmail API en Google Cloud. No tienes que volver a conectar.');
      if (e.status === 403) throw new ApiError(403, 'mail_forbidden', `${PROVIDERS[provider].label} no dio permiso para esto. Vuelve a conectar y acepta todos los permisos.`);
      if (e.status === 404) throw notFound('Correo');
      if (e.status === 429) throw new ApiError(429, 'provider_busy', `${PROVIDERS[provider].label} pidió esperar un momento. Inténtalo de nuevo.`);
      if (e.status === 400) throw badRequest(`${PROVIDERS[provider].label} no entendió la búsqueda. Prueba con menos filtros.`);
    }
    throw new ApiError(502, 'provider_unreachable', `${PROVIDERS[provider].label} no respondió; inténtalo de nuevo`);
  }
}

// ---------- Bandeja en vivo ----------
export async function listMail(userId: string, q: z.infer<typeof MailListQuery>, fresh = false): Promise<MailListDTO> {
  const key = `${userId}:${genOf(userId)}:${createHash('sha1').update(JSON.stringify(q)).digest('base64url')}`;
  const load = async () => {
    if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
    const account = await pickAccount(userId, q.provider, { id: q.account });
    return withProvider(userId, q.provider, async (at, email) => {
      const r = await PROVIDERS[q.provider].list(at, q);
      return { ...r, items: r.items.map((i) => ({ ...i, id: wrapId(account, i.id), threadId: i.threadId && wrapId(account, i.threadId) })), accountEmail: email };
    }, account);
  };
  if (fresh || !mailEnabled()) { const r = await load(); listCache.set(key, { body: Buffer.from(JSON.stringify(r)) }); return r; }
  return cached(listCache, key, load);
}
/**
 * Sin leer para el riel de la web: suma de Gmail y Outlook conectados (cada uno hasta UNREAD_CAP).
 * Un proveedor caído o por reconectar cuenta 0 y no rompe al otro. Se guarda 60 s en memoria; pasado eso
 * (hasta 15 min) se responde al instante con el último número y se pide el nuevo por detrás, para que el
 * riel no espere a Gmail/Outlook (~200 ms) en cada consulta. Una sola consulta al proveedor por persona a la vez.
 */
const unreadCache = new Map<string, { at: number; n: number }>();
const unreadLoading = new Map<string, Promise<number>>();
function loadUnread(userId: string): Promise<number> {
  const running = unreadLoading.get(userId);
  if (running) return running;
  const p = (async () => {
    const { rows } = await pool.query("SELECT id, provider FROM mail_connections WHERE user_id = $1 AND status = 'active'", [userId]);
    const each = await Promise.all(rows.map((r) => withProvider(userId, r.provider as MailProvider, (at) => PROVIDERS[r.provider as MailProvider].unread(at), { id: r.id }).catch(() => 0)));
    const n = each.reduce((a, b) => a + b, 0);
    if (unreadCache.size > 5000) unreadCache.clear();
    unreadCache.set(userId, { at: Date.now(), n });
    return n;
  })().finally(() => unreadLoading.delete(userId));
  unreadLoading.set(userId, p);
  return p;
}
export async function unreadCount(userId: string): Promise<{ unread: number }> {
  if (!mailEnabled()) return { unread: 0 };
  const hit = unreadCache.get(userId);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < 60_000) return { unread: hit.n };
  if (hit && age < 15 * 60_000) { loadUnread(userId).catch(() => {}); return { unread: hit.n }; }
  return { unread: await loadUnread(userId) };
}
/** El correo completo, en vivo; se guarda unos minutos en memoria (vista previa → compartir no pide dos veces). */
async function fullMail(userId: string, provider: MailProvider, id: string): Promise<Full> {
  if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const { account, raw } = await unwrapId(userId, provider, id);
  return fullFrom(userId, account, raw);
}
export const fullFrom = (userId: string, account: Account, raw: string) => cached(msgCache, `${userId}:${genOf(userId)}:${account.id}:${raw}`,
  () => withProvider(userId, account.provider, (at) => PROVIDERS[account.provider].get(at, raw), account));
/** El correo de una tarjeta: del buzón del que salió (account_email), no del que hoy se use por defecto. */
const fullShared = async (e: any) => fullFrom(e.shared_by, await pickAccount(e.shared_by, e.provider, { email: e.account_email }), e.external_id);
/** Un hilo completo, en vivo; unos minutos en memoria, como un correo abierto. */
export async function fullThread(userId: string, account: Account, raw: string, fresh = false): Promise<{ mails: Full[]; cut: boolean }> {
  const key = `${userId}:${genOf(userId)}:${account.id}:th:${raw}`;
  const load = () => withProvider(userId, account.provider, (at) => PROVIDERS[account.provider].thread(at, raw), account);
  if (!fresh) return cached(msgCache, key, load);
  const r = await load();
  msgCache.set(key, { body: Buffer.from(JSON.stringify(r)) });
  return r;
}
/** Lo que alguien cambió en su buzón desde chaggu: se olvida lo que estaba en memoria. */
export const forgetMail = bumpUser;
export async function getMail(userId: string, provider: MailProvider, id: string): Promise<MailMessageDTO> {
  if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const { account, raw } = await unwrapId(userId, provider, id), { internetId: _i, references: _r, html: _h, ...m } = await fullFrom(userId, account, raw);
  return { ...m, id, threadId: m.threadId && wrapId(account, m.threadId) };
}

/** El HTML limpio de un correo de tu propio buzón (vista previa antes de llevarlo al chat); null si solo trae texto. */
export async function liveHtml(userId: string, provider: MailProvider, id: string): Promise<{ html: string | null }> {
  if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const raw = provider === 'microsoft'
    ? await unwrapId(userId, provider, id).then(({ account, raw: rid }) => cached(msgCache, `${userId}:${genOf(userId)}:${account.id}:html:${rid}`, () => withProvider(userId, 'microsoft', (at) => PROVIDERS.microsoft.html!(at, rid), account)))
    : (await fullMail(userId, provider, id)).html ?? null;
  return { html: raw ? safeHtml(raw, imgProxyUrl) : null };
}

// ---------- Correo compartido ----------
/**
 * La tarjeta (resumen, sin cuerpo) o el correo completo (full). En vivo y en las tarjetas va sin cuerpo:
 * así los eventos del chat, que quedan guardados, no repiten el texto del correo en cada comentario.
 */
async function load(db: Db, id: string, viewerId?: string, full = false): Promise<SharedMailDTO> {
  const r = (await loadMany(db, [id], viewerId, full))[0];
  if (!r) throw notFound('Correo');
  return r;
}
async function loadMany(db: Db, ids: string[], viewerId?: string, full = false): Promise<SharedMailDTO[]> {
  const { rows } = await db.query(
    `SELECT e.id, e.conversation_id, e.shared_by, e.provider, e.account_email, e.external_id, e.direction, e.from_name, e.from_email, e.to_list, e.cc_list,
            e.subject, e.snippet, e.body_trimmed, ${full ? 'e.body_text,' : ''} e.sent_at, e.attachments, e.message_id, e.comment, e.status, e.replied_at, e.replied_by,
            e.issue_id, e.created_at, e.meta, e.chaggu_attachments,e.media_status, e.thread,
            (SELECT count(*) FROM shared_email_comments x WHERE x.email_id = e.id)::int AS comment_count,
            (SELECT json_agg(y ORDER BY y.created_at) FROM (SELECT * FROM shared_email_comments x WHERE x.email_id = e.id ORDER BY x.created_at DESC LIMIT 2) y) AS last_comments,
            (SELECT json_build_object('id', r.id, 'sendAt', r.send_at, 'userId', r.user_id) FROM mail_replies r WHERE r.email_id = e.id AND r.status = 'queued' LIMIT 1) AS queued
       FROM shared_emails e WHERE e.id = ANY($1::uuid[])`, [ids]);
  const withFiles=rows.filter(r=>r.chaggu_attachments?.length && r.message_id);
  const current=withFiles.length ? await db.query('SELECT * FROM attachments WHERE message_id=ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY position',[withFiles.map(r=>r.message_id)]) : {rows:[]};
  for(const row of withFiles) {const wanted=new Set(row.chaggu_attachments.map((a:any)=>a.id));row.chaggu_attachments=current.rows.filter((a:any)=>a.message_id===row.message_id && a.conversation_id===row.conversation_id && wanted.has(a.id)).map(attachmentDTO);}
  const byId = new Map(rows.map((r) => [r.id as string, r]));
  return ids.map((id) => byId.get(id)).filter(Boolean).map((r: any): SharedMailDTO => ({
    id: r.id, conversationId: r.conversation_id, sharedBy: r.shared_by, provider: r.provider, accountEmail: r.account_email, direction: r.direction,
    from: r.from_email || r.from_name ? { name: r.from_name, email: r.from_email ?? '' } : null, to: r.to_list, cc: r.cc_list, subject: r.subject, snippet: r.snippet, body: full ? r.body_text : '', full, trimmed: r.body_trimmed,
    sentAt: iso(r.sent_at), attachments: r.attachments, chagguAttachments:r.chaggu_attachments ?? [], mediaStatus:r.media_status ?? undefined, messageId: r.message_id, comment: r.comment, status: r.status, repliedAt: iso(r.replied_at), repliedBy: r.replied_by,
    scheduledReply: r.queued && (!viewerId || r.queued.userId === viewerId) ? { id: r.queued.id, sendAt: iso(r.queued.sendAt)! } : null,
    issueId: r.issue_id, commentCount: r.comment_count ?? 0,
    wa: r.provider === 'whatsapp' ? r.meta ?? null : null,
    webLink: viewerId && viewerId === r.shared_by && r.provider !== 'whatsapp' ? (r.provider === 'google'
      ? `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(r.account_email ?? '')}#all/${encodeURIComponent(r.external_id)}`
      : `https://outlook.office.com/mail/deeplink/read/${encodeURIComponent(r.external_id)}`) : null,
    lastComments: (r.last_comments ?? []).map(commentDTO), createdAt: iso(r.created_at)!,
    // En vivo (sin viewerId) va sin texto, como el cuerpo.
    thread: r.thread ? { mails: r.thread.mails, people: r.thread.people, count: r.thread.items.length, ...(full ? { items: r.thread.items } : viewerId ? { last: r.thread.items.slice(-2).map((i: SharedThreadItemDTO) => ({ ...i, text: clip(i.text, 800), ...(i.quoted ? { quoted: i.quoted.slice(-1).map((q) => ({ ...q, text: clip(q.text, 400) })) } : {}) })) } : {}) } : null,
  }));
}
const commentDTO = (r: any): SharedMailCommentDTO => ({ id: r.id, emailId: r.email_id, authorId: r.author_id, body: r.body, createdAt: iso(r.created_at)! });
/** En vivo va igual para todos: la respuesta programada solo la ve su dueño al pedir la tarjeta. */
const publish = async (c: Tx, id: string) => { const email = await load(c, id); await appendEvent(c, email.conversationId, { type: 'mail.updated', conversationId: email.conversationId, email: { ...email, scheduledReply: null, webLink: null } }); return email; };

/** Leer: miembro de la conversación que ya estaba cuando se compartió (historial visible). */
async function readable(db: Db, userId: string, id: string, need: 'read' | 'post' = 'read', lock = false) {
  const e = (await db.query(`SELECT e.*, m.seq FROM shared_emails e LEFT JOIN messages m ON m.id = e.message_id WHERE e.id = $1 ${lock ? 'FOR UPDATE OF e' : ''}`, [id])).rows[0];
  if (!e) throw notFound('Correo');
  const a = await conversationAccess(db, userId, e.conversation_id, need, lock);
  if (e.seq != null && e.seq <= a.historyFromSeq) throw notFound('Correo');
  return e;
}

// ---------- Hilos ----------
/** El dominio de mi empresa en esa cuenta. null: es un correo personal. */
export const homeOf = (account: Account): string | null => { const me = account.email?.toLowerCase(); return me && !isPersonalDomain(emailDomain(me)) ? mainDomain(emailDomain(me)) : null; };
/** El hilo como conversación, visto desde esa cuenta, y separado por quién vio cada correo (contracts/mail-tree.ts). */
export function threadItems(account: Account, mails: Full[], mineToo: ReadonlySet<string> = new Set()): { items: MailThreadItemDTO[]; tree: MailTree<RawMail<MailAttachmentInfoDTO>> } {
  const me = account.email?.toLowerCase() ?? '', home = homeOf(account), isMine = (e: string) => e === me || mineToo.has(e);
  const nobody = { name: null, email: '' };
  // El banner de una firma también viene pegado y sí es grande: se conoce porque se repite en varios correos del hilo.
  const key = (f: MailAttachmentInfoDTO) => `${f.name}:${f.size}`, times = new Map<string, number>();
  for (const m of mails) for (const k of new Set(m.attachments.filter((f) => f.inline).map(key))) times.set(k, (times.get(k) ?? 0) + 1);
  const filesOf = (m: Full) => m.attachments.map((f, n) => ({ ...f, n })).filter((f) => !f.inline || times.get(key(f)) === 1);
  const { items, tree } = readThread(mails.map((m) => ({ id: m.id, at: m.date ?? new Date(0).toISOString(), from: m.from ?? nobody, to: m.to, cc: m.cc, subject: m.subject, body: m.body, files: filesOf(m), parent: m.parent ?? null, ...(m.orphan ? { orphan: true } : {}) })), isMine);
  return { tree, items: items.map((b): MailThreadItemDTO => {
    const mine = isMine(b.from.email), bcc = mine && mails.find((m) => m.id === b.id)?.bcc;
    return { ...b, mine, ours: !mine && !!home && mainDomain(emailDomain(b.from.email)) === home, ...(bcc ? { bcc } : {}) };
  }) };
}
export const threadPeople = (mails: Full[]) => everyone(mails).filter((p) => !isMailer(p.email));
/** Lo que se guarda de un hilo entero, en total. Lo más viejo se queda afuera antes que cortar lo reciente. */
const MAX_THREAD_TEXT = 400_000;
interface StoredThread { mails: number; people: MailAddressDTO[]; items: SharedThreadItemDTO[] }
/** Lo de adentro de un correo que se guarda con su texto. */
const roomOf = (b: { text: string; quoted?: { text: string }[] }) => b.text.length + (b.quoted ?? []).reduce((n, q) => n + q.text.length, 0);
/**
 * El hilo hasta el último correo que la persona vio: lo que haya llegado mientras escogía el chat no se comparte sin que lo sepa. Tampoco lo
 * que en ese hilo va aparte: quien me escribió solo a mí no le escribió a ese chat. Un aparte se lleva solo si se escogió uno de sus correos.
 */
async function threadToShare(userId: string, account: Account, provider: MailProvider, threadId: string, lastId: string): Promise<{ full: Full; thread: StoredThread }> {
  const t = await unwrapId(userId, provider, threadId);
  if (t.account.id !== account.id) throw badRequest('Ese correo no es de ese hilo');
  const [{ mails }, accounts] = await Promise.all([fullThread(userId, account, t.raw), accountsOf(userId)]), mine = new Set(accounts.map((a) => a.email?.toLowerCase() ?? ''));
  const full = mails.find((m) => m.id === lastId);
  if (!full) throw notFound('Correo');
  const { place, asides } = threadItems(account, mails, mine).tree, all = mails.map((m) => ({ id: m.id, ...(place.get(m.id)!.aside ? { aside: place.get(m.id)!.aside! } : {}) }));
  const path = new Set(pathTo(all, new Map(asides.map((c) => [c.id!, c.of])), lastId)), seen = mails.filter((m) => path.has(m.id));
  let room = MAX_THREAD_TEXT;
  const items = threadItems(account, seen, mine).items.reverse().map((b): SharedThreadItemDTO => { const { mine: me, ours, bcc: _secret, aside: _a, re: _r, ...i } = b; return { ...i, text: clip(b.text, MAX_STORED), trimmed: b.trimmed || b.text.length > MAX_STORED, out: me || ours }; })
    .filter((b) => (room -= roomOf(b)) >= 0).reverse();
  return { full, thread: { mails: seen.length, people: threadPeople(seen), items } };
}

/** Llevar un correo (o su hilo entero) a uno o varios chats (hasta 10). Se pide al proveedor una sola vez; cada chat tiene su tarjeta e hilo. */
export async function shareMail(userId: string, input: z.infer<typeof ShareMailInput>) {
  const targets = [...new Set(input.conversationIds ?? (input.conversationId ? [input.conversationId] : []))];
  for (const cid of targets) {
    const a = await conversationAccess(pool, userId, cid, 'post');
    if (a.workspaceRole === 'guest') throw forbidden('Las personas invitadas de fuera no pueden traer correos a este chat');
  }
  const { account, raw } = await unwrapId(userId, input.provider, input.messageId);
  const { full, thread } = input.threadId ? await threadToShare(userId, account, input.provider, input.threadId, raw) : { full: await fullFrom(userId, account, raw), thread: null };
  const clean = cleanBody(full.body);
  const mine = account.email?.toLowerCase() ?? null;
  const direction = full.box === 'sent' || (!!mine && full.from?.email === mine) ? 'out' : 'in';
  const emails: SharedMailDTO[] = [];
  for (const cid of targets) {
    emails.push(await tx(async (c) => {
      const a = await conversationAccess(c, userId, cid, 'post', true);
      // El tema solo aplica al chat desde el que se compartió.
      const topicId = input.topicId && cid === (input.conversationId ?? targets[0]) ? input.topicId : null;
      if (topicId) {
        const { rowCount } = await c.query('SELECT 1 FROM conversation_topics WHERE id = $1 AND conversation_id = $2 AND archived_at IS NULL', [topicId, cid]);
        if (!rowCount) throw badRequest('Ese tema no está activo en esta conversación');
      }
      const ins = await c.query(
        `INSERT INTO shared_emails (conversation_id, shared_by, provider, account_email, external_id, thread_id, internet_id, direction, from_name, from_email,
           to_list, cc_list, subject, snippet, body_text, body_trimmed, sent_at, attachments, comment, thread)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$19,$16,$17,$18,$20) RETURNING id`,
        [cid, userId, input.provider, mine, full.id, full.threadId, [full.internetId, full.references].filter(Boolean).length ? JSON.stringify({ id: full.internetId, refs: full.references }) : null,
          direction, full.from?.name ?? null, full.from?.email ?? null, JSON.stringify(full.to), JSON.stringify(full.cc), clip(full.subject, 500),
          clip(flat(clean.text || full.snippet), 300), clean.text, full.date, JSON.stringify(full.attachments), input.comment || null, clean.trimmed, thread ? JSON.stringify(thread) : null],
      );
      const id: string = ins.rows[0].id;
      const m = await appendMessage(c, {
        conversationId: cid, authorId: userId, kind: 'system', topicId,
        body: sys('mail.shared', { emailId: id, provider: input.provider, subject: clip(full.subject, 200), from: full.from?.name ?? full.from?.email ?? null, ...(thread ? { mails: thread.mails } : {}), ...(input.comment ? { comment: clip(input.comment, 4000) } : {}) }),
      });
      await c.query('UPDATE shared_emails SET message_id = $2 WHERE id = $1', [id, m.id]);
      await audit(c, userId, 'mail.shared', { type: 'conversation', id: cid, workspaceId: a.workspaceId }, { provider: input.provider, attachments: full.attachments.length, chats: targets.length });
      return publish(c, id);
    }));
  }
  // Un solo chat (clientes anteriores): la tarjeta; varios: la lista.
  return input.conversationIds ? { emails } : emails[0]!;
}

export async function getShared(userId: string, id: string, full = false) {
  await readable(pool, userId, id);
  return load(pool, id, userId, full);
}
/** Tarjetas de un chat en una sola petición (resumen, sin cuerpo). Las que no puedes ver no vuelven. */
export async function getSharedMany(userId: string, ids: string[]) {
  const { rows } = await pool.query(
    `SELECT e.id FROM shared_emails e
       JOIN conversation_memberships cm ON cm.conversation_id = e.conversation_id AND cm.user_id = $2 AND cm.removed_at IS NULL
       LEFT JOIN messages m ON m.id = e.message_id
      WHERE e.id = ANY($1::uuid[]) AND (m.seq IS NULL OR m.seq > cm.history_from_seq)`, [ids, userId]);
  const ok = new Set(rows.map((r) => r.id as string));
  return { emails: await loadMany(pool, ids.filter((id) => ok.has(id)), userId) };
}
/** El correo tal como está en el buzón (con historial citado y firma), en vivo y sin guardarlo. */
export async function original(userId: string, id: string) {
  const e = await readable(pool, userId, id);
  if (e.provider === 'whatsapp') return { body: e.body_text as string };
  try {
    const m = await fullShared(e);
    return { body: m.body };
  } catch (err: any) {
    if (e.shared_by !== userId && ['not_connected', 'reconnect_required', 'mail_forbidden'].includes(err?.code)) {
      throw new ApiError(409, 'original_unavailable', 'El correo completo no está disponible: quien lo compartió desconectó su correo.');
    }
    throw err;
  }
}

/**
 * El HTML del correo para verlo con su diseño, en vivo como el original. Se quitan scripts, formularios, marcos,
 * atributos on* y enlaces javascript:; además la web lo pinta en un iframe con sandbox sin scripts.
 */
export async function html(userId: string, id: string) {
  const e = await readable(pool, userId, id);
  if (e.provider === 'whatsapp') return { html: null };
  try {
    const raw = e.provider === 'microsoft'
      ? await pickAccount(e.shared_by, 'microsoft', { email: e.account_email }).then((a) => cached(msgCache, `${e.shared_by}:${genOf(e.shared_by)}:${a.id}:html:${e.external_id}`, () => withProvider(e.shared_by, 'microsoft', (at) => PROVIDERS.microsoft.html!(at, e.external_id), a)))
      : (await fullShared(e)).html ?? null;
    return { html: raw ? safeHtml(raw, imgProxyUrl) : null };
  } catch (err: any) {
    if (e.shared_by !== userId && ['not_connected', 'reconnect_required', 'mail_forbidden'].includes(err?.code)) {
      throw new ApiError(409, 'original_unavailable', 'El correo completo no está disponible: quien lo compartió desconectó su correo.');
    }
    throw err;
  }
}
// ---------- Proxy de imágenes del correo ----------
// URL firmada (sin sesión: un <img> no manda el token): /api/v1/mail/img/<url en base64url>.<firma>.
const imgSig = (url: string) => createHmac('sha256', config.jwtSecret).update(`mail-img:${url}`).digest('base64url').slice(0, 22);
export const imgProxyUrl = (url: string) => `/api/v1/mail/img/${Buffer.from(url).toString('base64url')}.${imgSig(url)}`;
const MAX_IMG = 3 * 1024 * 1024;
export async function proxyImage(token: string): Promise<{ body: Buffer; contentType: string } | null> {
  const [b, sig] = token.split('.');
  if (!b || !sig) return null;
  const url = Buffer.from(b, 'base64url').toString('utf8');
  const want = imgSig(url);
  if (sig.length !== want.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return null;
  const got = await safeGet(url, 'image/*', MAX_IMG).catch(() => null);
  if (!got || got.status !== 200 || got.body.length >= MAX_IMG) return null;
  const kind = sniffImage(got.body);
  return kind ? { body: got.body, contentType: kind.type } : null;
}

export async function listComments(userId: string, id: string) {
  await readable(pool, userId, id);
  const { rows } = await pool.query('SELECT * FROM shared_email_comments WHERE email_id = $1 ORDER BY created_at LIMIT 500', [id]);
  return { comments: rows.map(commentDTO) };
}

/** Comentar al equipo: quien puede escribir en el chat. Jorge (el remitente) nunca ve esto. */
export async function comment(userId: string, id: string, body: string) {
  return tx(async (c) => {
    const e = await readable(c, userId, id, 'post', true);
    const ins = await c.query('INSERT INTO shared_email_comments (email_id, author_id, body) VALUES ($1,$2,$3) RETURNING *', [id, userId, body]);
    await c.query('UPDATE shared_emails SET updated_at = now() WHERE id = $1', [id]);
    const actorName = (await c.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0]?.name ?? '';
    await bumpCommentNotice(c, { kind: 'mail', conversationId: e.conversation_id, itemId: id, title: e.subject || '(sin asunto)', actorId: userId, actorName, body, extra: { provider: e.provider } });
    const email = await publish(c, id);
    return { comment: commentDTO(ins.rows[0]), email };
  });
}

/** Adjunto bajo demanda: se baja del buzón de quien compartió el correo y se entrega sin guardarlo. */
export async function fetchAttachment(userId: string, id: string, attachmentId: string) {
  const e = await readable(pool, userId, id);
  if (e.provider === 'whatsapp') throw notFound('Adjunto');
  // En un hilo, el archivo puede venir en cualquiera de sus correos.
  const from = (e.thread?.items as SharedThreadItemDTO[] | undefined)?.find((i) => i.files.some((x) => x.id === attachmentId));
  const info = from?.files.find((x) => x.id === attachmentId) ?? (e.attachments as MailAttachmentInfoDTO[]).find((x) => x.id === attachmentId);
  if (!info) throw notFound('Adjunto');
  if (info.size > MAX_ATTACHMENT) throw new ApiError(413, 'attachment_too_large', 'Este adjunto pesa más de 25 MB. Ábrelo desde el correo.');
  try {
    const { bytes } = await withProvider(e.shared_by, e.provider, (at) => PROVIDERS[e.provider as MailProvider].attachment(at, from?.id ?? e.external_id, attachmentId), { email: e.account_email });
    return { bytes, name: info.name, contentType: info.contentType || 'application/octet-stream' };
  } catch (err: any) {
    if (e.shared_by !== userId && ['not_connected', 'reconnect_required', 'mail_forbidden'].includes(err?.code)) {
      const name = (await pool.query('SELECT name FROM users WHERE id = $1', [e.shared_by])).rows[0]?.name?.split(' ')[0] ?? '';
      throw new ApiError(409, 'attachment_unavailable', `El adjunto no está disponible: ${name} desconectó su correo. Pídeselo a ${name}.`);
    }
    throw err;
  }
}

// ---------- Responder (ya o programado) ----------
function recipients(e: any, mine: string | null, cc?: string[]) {
  const from: MailAddressDTO | null = e.from_email ? { name: e.from_name, email: e.from_email } : null;
  const toList: MailAddressDTO[] = e.to_list ?? [];
  // Respondo a un correo que yo mandé: sigo con los mismos destinatarios.
  const to = e.direction === 'out' || (mine && from?.email === mine) ? toList : from ? [from] : toList;
  const skip = new Set([mine, ...to.map((x) => x.email)].filter(Boolean));
  const others = cc === undefined
    ? [...toList, ...(e.cc_list ?? [])].filter((x: MailAddressDTO) => !skip.has(x.email))
    : cc.map((x) => ({ name: null, email: x.toLowerCase() })).filter((x) => !skip.has(x.email));
  const seen = new Set<string>();
  return { to, cc: others.filter((x: MailAddressDTO) => (seen.has(x.email) ? false : (seen.add(x.email), true))) };
}

export async function reply(userId: string, id: string, input: z.infer<typeof MailReplyInput>) {
  const when = input.sendAt ? new Date(input.sendAt) : null;
  if (when && when.getTime() < Date.now() - 60_000) throw badRequest('La hora de envío ya pasó');
  if (when && when.getTime() > Date.now() + 90 * 86_400_000) throw badRequest('Se puede programar hasta 90 días');
  const row = await tx(async (c) => {
    const e = await readable(c, userId, id, 'post', true);
    if (e.provider === 'whatsapp') throw badRequest('Los mensajes de WhatsApp se responden en WhatsApp');
    if (e.shared_by !== userId) throw forbidden('Solo quien trajo el correo puede responderlo: sale de su buzón');
    for (const aid of input.attachmentIds ?? []) {
      const ok = await c.query('SELECT 1 FROM attachments WHERE id = $1 AND conversation_id = $2 AND message_id IS NOT NULL', [aid, e.conversation_id]);
      if (!ok.rowCount) throw badRequest('Solo se pueden adjuntar archivos de este chat');
    }
    const ins = await c.query(
      `INSERT INTO mail_replies (email_id, user_id, body, cc, attachment_ids, notify_chat, send_at)
       VALUES ($1,$2,$3,$4,$5,$6, COALESCE($7, now())) ON CONFLICT DO NOTHING RETURNING *`,
      [id, userId, input.body, input.cc === undefined ? null : JSON.stringify(input.cc), JSON.stringify(input.attachmentIds ?? []), input.notifyChat, when],
    );
    if (!ins.rows[0]) throw new ApiError(409, 'reply_pending', 'Ya hay una respuesta en camino o programada para este correo. Cancélala para escribir otra.');
    if (when) { await c.query("UPDATE shared_emails SET status = 'scheduled', updated_at = now() WHERE id = $1", [id]); await publish(c, id); }
    return ins.rows[0];
  });
  if (!when) await sendReply(row.id);
  bumpUser(userId); // la carpeta Enviados cambió
  return load(pool, id, userId);
}

/**
 * Responder un correo de tu buzón en vivo, sin traerlo antes a un chat. Sale ya, desde tu cuenta (Gmail u Outlook), en el mismo hilo y con
 * «Re:». Lo usan el conector (MCP) y las apps sin actualizar, y las dos dicen solo a quién se le contesta: si no piden copias no se manda
 * ninguna, y en `cc` se devuelve a quiénes sí. La caja de la app contesta por el hilo (mail-threads.ts › replyThread).
 */
export async function replyLive(userId: string, provider: MailProvider, id: string, input: { body: string; cc?: string[] }) {
  const { account, raw } = await unwrapId(userId, provider, id);
  const f = await fullFrom(userId, account, raw);
  let sent: { to: MailAddressDTO[]; cc: MailAddressDTO[] } = { to: [], cc: [] };
  await withProvider(userId, provider, async (at, mine) => {
    const r = recipients({ from_email: f.from?.email ?? null, from_name: f.from?.name ?? null, to_list: f.to, cc_list: f.cc, direction: f.box === 'sent' ? 'out' : 'in' }, mine?.toLowerCase() ?? null, input.cc ?? []);
    if (!r.to.length) throw new ApiError(400, 'no_recipient', 'Este correo no tiene a quién responder');
    sent = r;
    await PROVIDERS[provider].reply(at, { externalId: f.id, threadId: f.threadId, internetId: f.internetId, references: f.references },
      { to: r.to, cc: r.cc, subject: reSubject(f.subject || ''), body: input.body, files: [] });
  }, account);
  bumpUser(userId); // la carpeta Enviados cambió
  return { ok: true as const, ...sent };
}

/** Lo que falla al enviar se explica distinto a lo que falla al buscar. Si no alcanzó a contestar, pudo haber salido: no se dice «inténtalo de nuevo». */
export async function sendWith<T>(userId: string, provider: MailProvider, account: Account, fn: (at: string) => Promise<T>): Promise<T> {
  const label = PROVIDERS[provider].label;
  return withProvider(userId, provider, async (at) => {
    try { return await fn(at); } catch (e: any) {
      if (e instanceof ProviderError && e.status === 413) throw new ApiError(413, 'attachments_too_large', `${label} no recibe un correo tan pesado. Comparte el archivo más grande como enlace.`);
      if (e instanceof ProviderError && (e.status === 400 || e.status === 422)) throw new ApiError(400, 'mail_rejected', `${label} no aceptó este correo. Revisa que las direcciones estén bien escritas.`);
      if (e?.name === 'TimeoutError') throw new ApiError(504, 'mail_unknown', `${label} no contestó a tiempo. Mira en tus enviados si salió, antes de mandarlo otra vez.`);
      throw e;
    }
  }, account);
}
/** Los adjuntos de un correo que sale: entre todos, lo que recibe casi cualquier buzón. Un correo sin texto y sin nada no sale. */
export function checkFiles(body: string, files: OutFile[] = []): OutFile[] {
  if (!body.trim() && !files.length) throw badRequest('Escribe algo o adjunta un archivo');
  if (files.length > MAX_MAIL_FILES) throw badRequest(`Se pueden adjuntar hasta ${MAX_MAIL_FILES} archivos`);
  if (files.reduce((n, f) => n + f.bytes.length, 0) > MAX_ATTACHMENT) throw new ApiError(413, 'attachments_too_large', 'Los adjuntos pesan más de 25 MB entre todos. Comparte el más pesado como enlace.');
  return files.map((f) => ({ bytes: f.bytes, name: clip(f.name.replace(/[\x00-\x1f\x7f/\\]+/g, ' ').trim() || 'archivo', 180), contentType: /^[\w.+-]{1,80}\/[\w.+-]{1,80}$/.test(f.contentType) ? f.contentType : 'application/octet-stream' }));
}
/** A quién va, sin repetir a nadie: quien ya está en «Para» no va otra vez en copia. Con su nombre, si se sabe. */
export function addressed(x: { to: readonly string[]; cc: readonly string[]; bcc: readonly string[] }, names: ReadonlyMap<string, string | null> = new Map()) {
  const had = new Set<string>(), list = (l: readonly string[]): MailAddressDTO[] => l.map((e) => e.toLowerCase()).filter((e) => !had.has(e) && !!had.add(e)).map((email) => ({ name: names.get(email) ?? null, email }));
  return { to: list(x.to), cc: list(x.cc), bcc: list(x.bcc) };
}
/** Los nombres que conozco y, encima, los que se mostraron antes de enviar: lo que llega es lo que se vio. */
export const withNames = (known: Iterable<readonly [string, string | null]>, shown: Record<string, string>) => new Map([...known, ...Object.entries(shown).flatMap(([e, n]) => (n ? [[e.toLowerCase(), n] as const] : []))]);
/** Lo que llega para enviar: JSON o, si trae archivos, un formulario con `mail` (el mismo JSON) y cada `file`. Los archivos no se guardan. */
export async function letterOf(body: unknown, type: string | undefined): Promise<{ mail: unknown; files: OutFile[] }> {
  if (!Buffer.isBuffer(body)) return { mail: body, files: [] };
  try {
    const form = await new Response(new Uint8Array(body), { headers: { 'content-type': type ?? '' } }).formData();
    const files = await Promise.all(form.getAll('file').flatMap((f) => (typeof f === 'string' ? [] : [f.arrayBuffer().then((b): OutFile => ({ name: f.name, contentType: f.type, bytes: Buffer.from(b) }))])));
    return { mail: JSON.parse(String(form.get('mail') ?? '')), files };
  } catch { throw badRequest('No se pudo leer el correo'); }
}
/** Correo nuevo desde el buzón conectado de la persona (gg-actions.ts › mailSend, y desde la ficha de alguien), siempre con su confirmación. */
export async function sendNew(userId: string, provider: MailProvider, out: { to: MailAddressDTO[]; cc: MailAddressDTO[]; bcc?: MailAddressDTO[]; subject: string; body: string; files?: OutFile[] }, pick?: Pick): Promise<{ threadId: string | null }> {
  if (!mailEnabled()) throw new ApiError(503, 'provider_unavailable', OFF_REASON);
  const files = checkFiles(out.body, out.files);
  const account = await pickAccount(userId, provider, pick), { threadId } = await sendWith(userId, provider, account, (at) => PROVIDERS[provider].send(at, { ...out, files }));
  bumpUser(userId); // la carpeta Enviados cambió
  return { threadId: threadId && wrapId(account, threadId) };
}
/** El buzón conectado (Gmail primero), o null si no hay. */
export async function activeMailbox(userId: string): Promise<{ provider: MailProvider; email: string | null } | null> {
  if (!mailEnabled()) return null;
  const { rows } = await pool.query("SELECT provider, account_email FROM mail_connections WHERE user_id = $1 AND status = 'active' ORDER BY provider = 'google' DESC, created_at, id LIMIT 1", [userId]);
  return rows[0] ? { provider: rows[0].provider, email: rows[0].account_email ?? null } : null;
}

export async function cancelReply(userId: string, id: string) {
  return tx(async (c) => {
    await readable(c, userId, id, 'read', true);
    const r = await c.query("UPDATE mail_replies SET status = 'cancelled' WHERE email_id = $1 AND user_id = $2 AND status = 'queued' RETURNING id", [id, userId]);
    if (!r.rowCount) throw notFound('Respuesta programada');
    await c.query("UPDATE shared_emails SET status = CASE WHEN replied_at IS NULL THEN 'pending' ELSE 'replied' END, updated_at = now() WHERE id = $1", [id]);
    await publish(c, id);
    return load(c, id, userId);
  });
}

/** Envía una respuesta (ya o programada). Toma la fila con queued → sending para no mandar dos veces. */
async function sendReply(replyId: string) {
  const claimed = (await pool.query("UPDATE mail_replies SET status = 'sending', attempts = attempts + 1 WHERE id = $1 AND status = 'queued' RETURNING *", [replyId])).rows[0];
  if (!claimed) return;
  const e = (await pool.query('SELECT * FROM shared_emails WHERE id = $1', [claimed.email_id])).rows[0];
  const fail = async (msg: string, retry: boolean) => {
    await pool.query(`UPDATE mail_replies SET status = $2, error = $3, send_at = CASE WHEN $2 = 'queued' THEN now() + interval '2 minutes' ELSE send_at END WHERE id = $1`,
      [replyId, retry ? 'queued' : 'failed', msg]);
    if (!retry && e) await tx(async (c) => {
      await c.query("UPDATE shared_emails SET status = CASE WHEN replied_at IS NULL THEN 'pending' ELSE 'replied' END WHERE id = $1", [e.id]);
      await appendMessage(c, { conversationId: e.conversation_id, authorId: claimed.user_id, kind: 'system', body: sys('mail.reply_failed', { emailId: e.id, subject: e.subject, error: clip(msg, 200) }) });
      await publish(c, e.id);
    });
  };
  if (!e) return fail('El correo ya no está', false);
  // Lo programado se revisa al salir, como los mensajes programados: no sale nada de quien ya no está en el chat.
  if (!(await ifAllowed(conversationAccess(pool, claimed.user_id, e.conversation_id, 'post')))) return fail('Quien la programó ya no está en este chat', false);
  try {
    const files: ReplyOut['files'] = [];
    for (const aid of claimed.attachment_ids as string[]) {
      const f = (await pool.query('SELECT name, content_type, s3_key FROM attachments WHERE id = $1 AND conversation_id = $2', [aid, e.conversation_id])).rows[0];
      if (!f) continue;
      files.push({ name: f.name, contentType: f.content_type, bytes: (await getObject(f.s3_key)).body });
    }
    if (files.reduce((n, f) => n + f.bytes.length, 0) > MAX_ATTACHMENT) throw new ApiError(413, 'attachments_too_large', 'Los adjuntos pesan más de 25 MB');
    const refs = e.internet_id ? JSON.parse(e.internet_id) : {};
    await withProvider(claimed.user_id, e.provider, async (at, mine) => {
      const { to, cc } = recipients(e, mine?.toLowerCase() ?? e.account_email, claimed.cc ?? undefined);
      if (!to.length) throw new ApiError(400, 'no_recipient', 'Este correo no tiene a quién responder');
      await PROVIDERS[e.provider as MailProvider].reply(at, { externalId: e.external_id, threadId: e.thread_id, internetId: refs.id ?? null, references: refs.refs ?? null },
        { to, cc, subject: reSubject(e.subject || ''), body: claimed.body, files });
    }, { email: e.account_email });
  } catch (err: any) {
    const retry = err?.code === 'provider_unreachable' || err?.code === 'provider_busy';
    return fail(err?.message ?? 'No se pudo enviar', retry && claimed.attempts < 5);
  }
  // Enviado: el texto se borra (queda en los Enviados de la persona).
  await tx(async (c) => {
    await c.query("UPDATE mail_replies SET status = 'sent', sent_at = now(), body = '', error = NULL WHERE id = $1", [replyId]);
    await c.query("UPDATE shared_emails SET status = 'replied', replied_at = now(), replied_by = $2, updated_at = now() WHERE id = $1", [e.id, claimed.user_id]);
    if (claimed.notify_chat) {
      const name = (await c.query('SELECT name FROM users WHERE id = $1', [claimed.user_id])).rows[0]?.name ?? '';
      await appendMessage(c, { conversationId: e.conversation_id, authorId: claimed.user_id, kind: 'system', body: sys('mail.replied', { emailId: e.id, subject: e.subject, byName: name }) });
    }
    await publish(c, e.id);
  });
  if (e.issue_id && e.close_issue_on_reply) {
    await updateIssue(claimed.user_id, e.issue_id, { status: 'done' }).catch(() => {});
  }
}

let lastPurge = 0;
/** Limpieza (cada hora, desde el worker): respuestas ya resueltas de hace más de 30 días y vuelos OAuth vencidos. */
async function purge() {
  if (Date.now() - lastPurge < 3600_000) return;
  lastPurge = Date.now();
  await pool.query("DELETE FROM mail_replies WHERE status IN ('sent','cancelled','failed') AND created_at < now() - interval '30 days'");
  await pool.query('DELETE FROM mail_flows WHERE expires_at < now()');
  await pool.query('DELETE FROM mail_confirmations WHERE expires_at < now()');
}
/** Lo llama el worker cada 15 s: respuestas programadas que ya tocan. */
export async function fireDueMailReplies(): Promise<number> {
  if (!mailEnabled()) return 0;
  await purge().catch((e) => console.error('[mail] limpieza', e?.message));
  const { rows } = await pool.query("SELECT id FROM mail_replies WHERE status = 'queued' AND send_at <= now() ORDER BY send_at LIMIT 20");
  for (const r of rows) await sendReply(r.id).catch((e) => console.error('[mail] respuesta programada', e?.message));
  // Un proceso que murió mientras enviaba: se da por fallido (no se reintenta a ciegas: pudo haber salido).
  await pool.query("UPDATE mail_replies SET status = 'failed', error = 'Se interrumpió el envío. Revisa tus Enviados antes de reintentar.' WHERE status = 'sending' AND send_at < now() - interval '10 minutes'");
  return rows.length;
}

// ---------- gg redacta ----------
export async function draftReply(userId: string, id: string, lang: 'es' | 'en' = 'es') {
  const e = await readable(pool, userId, id);
  if (e.provider === 'whatsapp') throw badRequest('Los mensajes de WhatsApp se responden en WhatsApp');
  if (e.shared_by !== userId) throw forbidden('Solo quien trajo el correo puede responderlo');
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new ApiError(503, 'assistant_unavailable', 'gg no está disponible en este momento');
  await requireConsent(userId); // el texto del correo sale hacia DeepSeek: lo autoriza la persona, como en el resto de gg
  const { rows: cs } = await pool.query(
    `SELECT u.name, x.body FROM shared_email_comments x JOIN users u ON u.id = x.author_id WHERE x.email_id = $1 ORDER BY x.created_at LIMIT 60`, [id]);
  const me = (await pool.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0]?.name ?? '';
  const url = (process.env.DEEPSEEK_URL || 'https://api.deepseek.com').replace(/\/$/, '');
  const prompt = [
    `Correo de ${e.from_name ?? e.from_email ?? ''} <${e.from_email ?? ''}>. Asunto: ${e.subject}`,
    clip(e.body_text, 8000),
    e.comment ? `Lo que escribió ${me} al compartirlo con su equipo: ${e.comment}` : '',
    cs.length ? `Lo que dijo el equipo:\n${cs.map((c) => `- ${c.name}: ${c.body}`).join('\n')}` : 'El equipo no ha comentado.',
  ].filter(Boolean).join('\n\n');
  const res = await request(`${url}/chat/completions`, {
    method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat', temperature: 0.4,
      messages: [
        { role: 'system', content: `Eres gg, el asistente de chaggu. Redacta la respuesta de ${me} a este correo, en ${lang === 'en' ? 'inglés' : 'el idioma del correo'}, usando lo que decidió el equipo. Tono profesional y cercano, breve. Sin asunto, sin firma de empresa inventada, sin datos que no estén en el hilo. Termina con «Saludos, ${me.split(' ')[0]}». Devuelve solo el texto del correo.` },
        { role: 'user', content: prompt },
      ],
    }),
  }, 45_000);
  const j: any = await res.json().catch(() => ({}));
  const body = j?.choices?.[0]?.message?.content?.trim();
  if (!res.ok || !body) throw new ApiError(502, 'assistant_failed', 'gg no pudo redactar ahora. Escríbelo tú o inténtalo de nuevo.');
  return { body: clip(body, 20000) };
}

// ---------- Tarea desde el correo ----------
export async function createTask(userId: string, id: string, input: z.infer<typeof MailTaskInput>) {
  return tx(async (c) => {
    const e = await readable(c, userId, id, 'post', true);
    if (e.issue_id) throw new ApiError(409, 'task_exists', 'Este correo ya tiene una tarea');
    const issue = await createIssue(userId, e.conversation_id, { title: input.title, ownerId: input.ownerId, dueDate: input.dueDate, originMessageId: e.message_id ?? undefined }, c);
    await c.query('UPDATE shared_emails SET issue_id = $2, close_issue_on_reply = $3, updated_at = now() WHERE id = $1', [id, issue.id, input.closeOnReply]);
    await publish(c, id);
    return { issue, email: await load(c, id, userId) };
  });
}

// ---------- WhatsApp: «Comentar en chaggu» ----------
/**
 * Llevar mensajes de WhatsApp a uno o varios chats (hasta 10). Con uno, la tarjeta de siempre; con varios (hasta 50,
 * del mismo chat), una sola tarjeta con wa.items en orden de envío y sus archivos (hasta 10) en el mismo mensaje.
 */
export async function shareWhatsApp(userId: string, input: z.infer<typeof ShareWaInput>) {
  const acc = (await pool.query('SELECT id, kind, label FROM wa_accounts WHERE id = $1 AND user_id = $2 AND removed_at IS NULL', [input.accountId, userId])).rows[0];
  if (!acc) throw notFound('Cuenta de WhatsApp');
  await requireWaVisible(pool,input.accountId,input.jid);
  const wanted = [...new Set(input.messageIds?.length ? input.messageIds : [input.messageId!])];
  const rows = (await pool.query('SELECT * FROM wa_messages WHERE account_id = $1 AND chat_jid = $2 AND id = ANY($3::text[]) ORDER BY sent_at, id', [input.accountId, input.jid, wanted])).rows;
  if (rows.length !== wanted.length) throw notFound('Mensaje de WhatsApp');
  const bundle = rows.length > 1;
  if (bundle && rows.filter((r) => r.media_state === 'ready' && r.media_info).length > WA_SHARE_MAX_FILES) throw badRequest(`Máximo ${WA_SHARE_MAX_FILES} fotos o archivos por envío`);
  const m = rows[0];
  const chat = await ownChat(userId,input.accountId,input.jid);
  const me = (await pool.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0]?.name ?? null;
  const targets = [...new Set(input.conversationIds ?? (input.conversationId ? [input.conversationId] : []))];
  for (const cid of targets) await conversationAccess(pool, userId, cid, 'post');
  const authorOf = (r: any): string | null => r.from_me ? me : r.author_name ?? null;
  const textOf = (r: any) => clip(String(r.body ?? ''), 2000);
  // Varios: «Autor: texto» por línea para búsquedas, vistas previas y clientes que no conocen wa.items.
  const transcript = rows.map((r) => `${authorOf(r) ?? 'WhatsApp'}: ${flat(textOf(r)) || '📎'}`).join('\n');
  const author = bundle ? clip([...new Set(rows.map(authorOf).filter(Boolean))].join(', '), 120) || null : authorOf(m);
  const text = bundle ? clip(transcript, 20000) : textOf(m);
  const fromMe = rows.every((r) => r.from_me);
  const ids = rows.map((r) => r.id as string);
  const meta = { chatName: chat?.name ?? null, isGroup: !!chat?.is_group, accountKind: acc.kind, accountId: acc.id, jid: input.jid };
  const matchesShare=(p:any)=>p.external_id===m.id && p.meta?.accountId===input.accountId && p.meta?.jid===input.jid && (p.comment ?? '')===(input.comment ?? '')
    && (bundle ? (p.meta?.items ?? []).map((x:any)=>x.waMessageId).join('\n')===ids.join('\n') : !p.meta?.items);
  const messages: MessageDTO[] = [];
  const emails: SharedMailDTO[] = [];
  for (const cid of targets) {
    const prior=input.clientMessageId ? (await pool.query('SELECT id,external_id,message_id,meta,comment FROM shared_emails WHERE shared_by=$1 AND conversation_id=$2 AND share_client_id=$3',[userId,cid,input.clientMessageId])).rows[0] : null;
    if(prior) { if(!matchesShare(prior)) throw badRequest('La clave de compartir ya corresponde a otro mensaje'); const old=await pool.query('SELECT * FROM messages WHERE id=$1',[prior.message_id]);messages.push(toMessageDTO(old.rows[0]));emails.push(await getShared(userId,prior.id));continue; }
    const copies: Awaited<ReturnType<typeof prepareWaCopy>>[] = [];let retained=false;
    try { for (const r of rows) copies.push(await prepareWaCopy(r));
      await tx(async (c) => {
      await c.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[userId]);
      if(!(await c.query('SELECT id FROM wa_accounts WHERE id=$1 AND user_id=$2 AND removed_at IS NULL FOR SHARE',[input.accountId,userId])).rowCount) throw notFound('Cuenta de WhatsApp');
      await requireWaVisible(c,input.accountId,input.jid);
      const a = await conversationAccess(c, userId, cid, 'post', true);
      if(input.clientMessageId) { const again=(await c.query('SELECT id,external_id,message_id,meta,comment FROM shared_emails WHERE shared_by=$1 AND conversation_id=$2 AND share_client_id=$3',[userId,cid,input.clientMessageId])).rows[0]; if(again) { if(!matchesShare(again)) throw badRequest('La clave de compartir ya corresponde a otro mensaje');messages.push(toMessageDTO((await c.query('SELECT * FROM messages WHERE id=$1',[again.message_id])).rows[0]));emails.push(await load(c,again.id,userId,true));return; } }
      const attachments: AttachmentDTO[] = [];
      const items: WaSharedItemDTO[] = [];
      for (let i = 0; i < rows.length; i++) {
        const got = await insertWaCopy(c,userId,cid,copies[i]!);
        attachments.push(...got);
        items.push({ waMessageId: rows[i].id, author: authorOf(rows[i]), fromMe: !!rows[i].from_me, text: textOf(rows[i]), sentAt: iso(rows[i].sent_at), attachmentId: got[0]?.id ?? null });
      }
      const missingMedia = rows.some((r) => ['image','audio','video','document','sticker'].includes(r.kind) && !(r.media_state === 'ready' && r.media_info));
      // Mismo registro que un correo compartido: hilo de comentarios y tarea. Solo guarda estos mensajes.
      const ins = await c.query(
        `INSERT INTO shared_emails (conversation_id, shared_by, provider, account_email, external_id, thread_id, direction, from_name, subject, snippet, body_text, sent_at, comment, meta,chaggu_attachments,media_status,share_client_id)
         VALUES ($1,$2,'whatsapp',NULL,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [cid, userId, m.id, input.jid, fromMe ? 'out' : 'in', author, clip(chat?.name ?? 'WhatsApp', 500), clip(flat(text), 300), text, m.sent_at, input.comment || null,
          JSON.stringify(bundle ? { ...meta, items } : meta),JSON.stringify(attachments),attachments.length ? 'ready' : missingMedia ? 'unavailable' : null,input.clientMessageId ?? null],
      );
      const id: string = ins.rows[0].id;
      const msg = await appendMessage(c, {
        conversationId: cid, authorId: userId, kind: 'system', attachments,
        body: sys('wa.shared', {
          emailId: id, accountId: acc.id, jid: input.jid, waMessageId: m.id, accountKind: acc.kind, chatName: chat?.name ?? null, isGroup: !!chat?.is_group,
          author, fromMe, text: bundle ? clip(transcript, 4000) : text, sentAt: iso(m.sent_at), ...(bundle ? { count: rows.length } : {}), ...(input.comment ? { comment: clip(input.comment, 4000) } : {}),
        }),
      });
      if(attachments.length) await linkToMessage(c,msg.id,attachments.map((a)=>a.id));
      await c.query('UPDATE shared_emails SET message_id = $2 WHERE id = $1', [id, msg.id]);
      await audit(c, userId, 'wa.shared', { type: 'conversation', id: cid, workspaceId: a.workspaceId }, { chats: targets.length, messages: rows.length });
      messages.push(msg);
      emails.push(await publish(c, id));
      retained=true;
    }); } finally { if(!retained) for (const copy of copies) await discardWaCopy(copy); }
  }
  return { message: messages[0]!, messages, emails };
}


// ---------- Reenviar una tarjeta ----------
/**
 * Reenviar un correo o WhatsApp ya compartido a otros chats (sin volver a pedirlo al buzón). La copia conserva el
 * dueño del buzón (shared_by: de ahí salen los adjuntos y solo él responde el correo); la tarjeta la publica quien reenvía.
 */
export async function forwardShared(userId: string, id: string, input: z.infer<typeof ForwardSharedInput>) {
  const e = await readable(pool, userId, id);
  const targets = [...new Set(input.conversationIds)].filter((cid) => cid !== e.conversation_id);
  if (!targets.length) throw badRequest('Elige otro chat');
  for (const cid of targets) await conversationAccess(pool, userId, cid, 'post');
  const src = (await pool.query('SELECT body FROM messages WHERE id = $1', [e.message_id])).rows[0];
  let payload: any = {};
  try { payload = JSON.parse(src?.body ?? '{}'); } catch {}
  const emails: SharedMailDTO[] = [];
  for (const cid of targets) {
    emails.push(await tx(async (c) => {
      const a = await conversationAccess(c, userId, cid, 'post', true);
      const claimed=e.chaggu_attachments?.length ? await claimForMessage(c,userId,cid,[],e.chaggu_attachments.map((x:any)=>x.id)) : [];
      const copied=claimed.map((x)=>x.dto);
      const ins = await c.query(
        `INSERT INTO shared_emails (conversation_id, shared_by, provider, account_email, external_id, thread_id, internet_id, direction, from_name, from_email,
           to_list, cc_list, subject, snippet, body_text, body_trimmed, sent_at, attachments, comment, meta, status, replied_at, replied_by, thread)
         SELECT $2, shared_by, provider, account_email, external_id, thread_id, internet_id, direction, from_name, from_email,
           to_list, cc_list, subject, snippet, body_text, body_trimmed, sent_at, attachments, $3, meta,
           CASE WHEN status = 'replied' THEN 'replied' ELSE 'pending' END, replied_at, replied_by, thread
           FROM shared_emails WHERE id = $1 RETURNING id`,
        [id, cid, input.comment || null],
      );
      const nid: string = ins.rows[0].id;
      const { comment: _old, ...rest } = payload;
      const k = e.provider === 'whatsapp' ? 'wa.shared' : 'mail.shared';
      const m = await appendMessage(c, {
        conversationId: cid, authorId: userId, kind: 'system', attachments:copied,
        body: sys(k, { ...rest, emailId: nid, forwardedFrom: e.conversation_id, ...(input.comment ? { comment: clip(input.comment, 4000) } : {}) }),
      });
      if(claimed.length) await linkToMessage(c,m.id,claimed.map((x)=>x.id));
      await c.query('UPDATE shared_emails SET message_id=$2,chaggu_attachments=$3,media_status=$4 WHERE id=$1',[nid,m.id,JSON.stringify(copied),e.media_status ?? null]);
      await audit(c, userId, 'mail.forwarded', { type: 'conversation', id: cid, workspaceId: a.workspaceId }, { provider: e.provider });
      return publish(c, nid);
    }));
  }
  return { emails };
}
