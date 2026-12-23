/**
 * Editar documentos del chat con Collabora Online (docs/EDITAR-OFFICE.md).
 * El API es el «host WOPI»: el editor lee y guarda aquí, por la red interna, con un token propio.
 * El adjunto original nunca se sobrescribe: hay una copia de trabajo compartida por archivo (office_docs),
 * y «Enviar al chat» publica esa copia como un adjunto nuevo.
 * Cada llamada vuelve a comprobar la sesión y que la persona todavía pueda leer el archivo.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { MAX_ATTACHMENT_BYTES } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { config } from '../config.ts';
import { pool, tx } from '../db.ts';
import { ApiError, badRequest, forbidden, notFound } from '../errors.ts';
import { getObject, objectKey, putObject } from '../storage.ts';
import { persistFileUpload, prepareFileUpload, readable } from './attachments.ts';
import { sendMessage } from './messages.ts';

const TYPES: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
};
const TOKEN_SECONDS = 10 * 3600;
const DISCOVERY_MS = 10 * 60_000;

const env = (name: string) => (process.env[name] ?? '').replace(/\/+$/, '');
/** Origen público del editor (el que carga el navegador). Sin él, editar queda apagado. */
export const editorOrigin = () => env('OFFICE_EDITOR_URL');
/** Cómo llega el API al editor (red interna). */
const editorInternal = () => env('OFFICE_EDITOR_INTERNAL_URL') || editorOrigin();
/** Cómo llega el editor al API (red interna). Las rutas /wopi no se publican en nginx. */
const wopiBase = () => env('OFFICE_WOPI_URL');
export const editEnabled = () => !!editorOrigin() && !!wopiBase();

export const extensionOf = (name: string) => /\.([a-z0-9]{3,4})$/i.exec(name)?.[1]?.toLowerCase() ?? '';

// ---------- Token ----------
interface Claims { d: string; a: string; u: string; s: string; e: number; o?: string }
const tokenKey = () => createHmac('sha256', config.jwtSecret).update('office-wopi-v1').digest();
const mac = (body: string) => createHmac('sha256', tokenKey()).update(body).digest('base64url');

export function signToken(claims: Claims) {
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${body}.${mac(body)}`;
}
export function readToken(token: string): Claims {
  const [body, sig] = String(token ?? '').split('.');
  const good = body ? Buffer.from(mac(body)) : null;
  const got = Buffer.from(sig ?? '');
  if (!good || got.length !== good.length || !timingSafeEqual(got, good)) throw forbidden('Sesión de edición inválida');
  const claims = JSON.parse(Buffer.from(body!, 'base64url').toString()) as Claims;
  if (claims.e < Date.now()) throw forbidden('La sesión de edición venció. Vuelve a abrir el documento.');
  return claims;
}

/** Comprueba el token contra el estado actual: sesión viva, archivo aún visible y si puede escribir. */
async function authorize(token: string, docId?: string) {
  const c = readToken(token);
  if (docId && c.d !== docId) throw forbidden('El token es de otro documento');
  const session = await pool.query(
    `SELECT u.name FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND u.disabled_at IS NULL`,
    [c.s, c.u],
  );
  if (!session.rowCount) throw forbidden('La sesión terminó');
  const attachment = await readable(c.u, c.a);
  const { rows } = await pool.query(
    'SELECT d.* FROM office_docs d JOIN office_doc_files f ON f.doc_id = d.id WHERE d.id = $1 AND f.attachment_id = $2',
    [c.d, c.a],
  );
  const doc = rows[0];
  if (!doc) throw notFound('Documento');
  return { claims: c, attachment, doc, userName: session.rows[0].name as string, canWrite: await canWrite(c.u, doc.conversation_id) };
}

const canWrite = (userId: string, conversationId: string) =>
  conversationAccess(pool, userId, conversationId, 'post').then(() => true, () => false);

// ---------- Descubrimiento del editor ----------
let discovery: { at: number; actions: Map<string, string> } | null = null;

/** Ruta del editor para cada extensión, según /hosting/discovery de Collabora. */
export function parseDiscovery(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of xml.matchAll(/<action\b([^>]*?)\/?>/g)) {
    const attr = (n: string) => new RegExp(`\\b${n}="([^"]*)"`).exec(m[1]!)?.[1]?.replace(/&amp;/g, '&');
    const ext = attr('ext'), url = attr('urlsrc'), name = attr('name');
    if (!ext || !url) continue;
    if (name === 'edit' || !out.has(ext)) out.set(ext, url);
  }
  return out;
}

async function actionUrl(ext: string, docId: string, lang: 'es' | 'en') {
  if (!discovery || Date.now() - discovery.at > DISCOVERY_MS) {
    const res = await fetch(`${editorInternal()}/hosting/discovery`, { signal: AbortSignal.timeout(8000) }).catch(() => null);
    const actions = res?.ok ? parseDiscovery(await res.text()) : null;
    if (!actions?.size) throw new ApiError(503, 'editor_unavailable', 'El editor de documentos no está disponible. Intenta en un momento.');
    discovery = { at: Date.now(), actions };
  }
  const src = discovery.actions.get(ext);
  if (!src) throw badRequest('Este tipo de archivo no se puede editar');
  // La ruta la da el editor; el origen, nuestra configuración (detrás de un proxy él puede ver otro host).
  const url = new URL(src);
  const base = new URL(editorOrigin());
  url.protocol = base.protocol;
  url.host = base.host;
  url.searchParams.set('WOPISrc', `${wopiBase()}/wopi/files/${docId}`);
  url.searchParams.set('lang', lang);
  url.searchParams.set('closebutton', '0');
  return url.toString();
}

// ---------- Abrir ----------
export async function openSession(userId: string, sessionId: string, attachmentId: string, lang: 'es' | 'en') {
  if (!editEnabled()) throw new ApiError(503, 'editor_unavailable', 'La edición de documentos no está disponible');
  const a = await readable(userId, attachmentId);
  if (a.kind === 'voice' || !a.message_id || a.issue_id) throw badRequest('Solo se editan documentos enviados en un chat');
  if (!TYPES[extensionOf(a.name)]) throw badRequest('Este tipo de archivo no se puede editar');
  if (Number(a.size_bytes) > MAX_ATTACHMENT_BYTES) throw new ApiError(413, 'too_large', 'Puedes editar archivos de hasta 25 MB');
  const doc = await tx(async (db) => {
    // Dos personas pueden abrir a la vez: la fila del adjunto serializa la creación de la copia.
    await db.query('SELECT 1 FROM attachments WHERE id = $1 FOR UPDATE', [attachmentId]);
    const found = await db.query('SELECT d.* FROM office_docs d JOIN office_doc_files f ON f.doc_id = d.id WHERE f.attachment_id = $1', [attachmentId]);
    if (found.rows[0]) return found.rows[0];
    const made = await db.query(
      `INSERT INTO office_docs (conversation_id, name, s3_key, size_bytes) VALUES ($1,$2,$3,$4) RETURNING *`,
      [a.conversation_id, a.name, a.s3_key, a.size_bytes],
    );
    await db.query('INSERT INTO office_doc_files (attachment_id, doc_id) VALUES ($1,$2)', [attachmentId, made.rows[0].id]);
    return made.rows[0];
  });
  const token = signToken({ d: doc.id, a: attachmentId, u: userId, s: sessionId, e: Date.now() + TOKEN_SECONDS * 1000 });
  return {
    docId: doc.id as string,
    name: doc.name as string,
    canWrite: await canWrite(userId, doc.conversation_id),
    // La misma página para web, escritorio y móvil. El token va en el fragmento: no llega a ningún log.
    path: `/api/v1/office-editor#t=${token}&lang=${lang}`,
  };
}

/** Lo que necesita la página del editor para abrir Collabora. */
export async function editorInfo(token: string, lang: 'es' | 'en', origin?: string) {
  const { claims, doc, canWrite: write } = await authorize(token);
  // El editor solo le habla (postMessage) a un origen: el de la página que lo abre, que cambia según el cliente.
  const page = origin && /^https?:\/\/[\w.:-]+$/.test(origin) ? origin : undefined;
  return {
    name: doc.name as string, canWrite: write, version: doc.version as number,
    token: signToken({ ...claims, o: page }), tokenTtl: claims.e, actionUrl: await actionUrl(extensionOf(doc.name), doc.id, lang),
  };
}

// ---------- WOPI ----------
export async function checkFileInfo(token: string, docId: string) {
  const { claims, doc, userName, canWrite: write } = await authorize(token, docId);
  return {
    BaseFileName: doc.name,
    Size: Number(doc.size_bytes),
    Version: String(doc.version),
    LastModifiedTime: new Date(doc.updated_at).toISOString(),
    OwnerId: doc.conversation_id,
    UserId: claims.u,
    UserFriendlyName: userName,
    UserCanWrite: write,
    UserCanNotWriteRelative: true,
    SupportsUpdate: true,
    // Sin candados WOPI: hay un solo servidor de edición y un candado huérfano (reinicio) dejaría el archivo en solo lectura.
    SupportsLocks: false,
    PostMessageOrigin: claims.o ?? new URL(config.publicOrigin).origin,
    EnableInsertRemoteImage: false,
    DisablePrint: false,
  };
}

export async function getFile(token: string, docId: string) {
  const { doc } = await authorize(token, docId);
  const { body } = await getObject(doc.s3_key);
  return body;
}

export async function putFile(token: string, docId: string, body: Buffer) {
  const { claims, doc, canWrite: write } = await authorize(token, docId);
  if (!write) throw forbidden('Ya no puedes editar este documento');
  if (!body?.length) throw badRequest('Documento vacío');
  if (body.length > MAX_ATTACHMENT_BYTES) throw new ApiError(413, 'too_large', 'El documento supera los 25 MB');
  // Objeto propio de la copia: el adjunto original queda como se envió.
  const key = objectKey(`attachments/${doc.conversation_id}/office/${doc.id}`);
  await putObject(key, body, TYPES[extensionOf(doc.name)]!);
  const { rows } = await pool.query(
    `UPDATE office_docs SET s3_key = $2, size_bytes = $3, version = version + 1, updated_by = $4, updated_at = date_trunc('milliseconds', now())
      WHERE id = $1 RETURNING version, updated_at`,
    [doc.id, key, body.length, claims.u],
  );
  return { version: rows[0].version as number, modified: new Date(rows[0].updated_at).toISOString() };
}

// ---------- Estado y publicar ----------
export async function status(token: string) {
  const { doc, canWrite: write } = await authorize(token);
  return { version: doc.version as number, canWrite: write };
}

/** «Enviar al chat»: la copia actual sale como un adjunto nuevo, respondiendo al mensaje de donde vino. */
export async function publish(token: string, requestId: string) {
  const { claims, attachment, doc, canWrite: write } = await authorize(token);
  if (!write) throw forbidden('No puedes publicar en esta conversación');
  // Mismo intento (doble toque, reintento de red) → mismo adjunto y mismo mensaje.
  const hex = createHash('sha256').update(`${claims.u}/${doc.id}/${requestId}`).digest('hex');
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  const before = await pool.query('SELECT message_id FROM attachments WHERE id = $1', [id]);
  if (before.rows[0]?.message_id) return { messageId: before.rows[0].message_id as string };
  if (!before.rows[0]) {
    const { body } = await getObject(doc.s3_key);
    const prepared = await prepareFileUpload(claims.u, { conversationId: doc.conversation_id },
      { body, name: encodeURIComponent(doc.name), type: TYPES[extensionOf(doc.name)] }, id);
    await persistFileUpload(pool, prepared);
  }
  const sent = await sendMessage(claims.u, doc.conversation_id, {
    clientMessageId: `office-${requestId}`.slice(0, 64), body: '', attachmentIds: [id],
    ...(attachment.conversation_id === doc.conversation_id && attachment.message_id ? { replyTo: attachment.message_id } : {}),
  });
  await pool.query('INSERT INTO office_doc_files (attachment_id, doc_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, doc.id]);
  return { messageId: sent.message.id };
}
