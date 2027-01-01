/**
 * Adjuntos de mensajes: subir (quedan pendientes), usarlos en un mensaje, servirlos
 * a quien puede leer ese mensaje y limpiar los pendientes viejos.
 * Reenviar crea filas nuevas que apuntan al mismo objeto S3: el archivo no se copia,
 * y un objeto solo se borra cuando ninguna fila lo usa (S3_ALLOW_DELETE).
 */
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { AttachmentDTO, AttachmentSummaryDTO, VideoPlayDTO } from '@tiecoms/contracts';
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, MAX_LARGE_FILE_BYTES, MAX_VIDEO_BYTES, MAX_VOICE_MS, type VoiceTranscriptDTO } from '@tiecoms/contracts';
import { transcriptionEnabled } from './voice-providers.ts';
import { conversationAccess } from '../access.ts';
import { loadVisible } from './issues.ts';
import { pool, type Db, type Tx } from '../db.ts';
import { consumeHistoricalRecord, importHistoricalAttachment, importHistoricalSideAttachment, type HistoricalRecordContext } from './recovery-record-context.ts';
import { ApiError, badRequest, forbidden, notFoundBecause, notFound, viewOnceConflict } from '../errors.ts';
import { deleteObject, getObject, objectKey, presignDownload, putObject, putObjectStream } from '../storage.ts';

export const MAX_THUMB_BYTES = 512 * 1024;
export const MAX_UPLOAD_BYTES = MAX_ATTACHMENT_BYTES;
export { MAX_VIDEO_BYTES, MAX_LARGE_FILE_BYTES };
/** Validez de la URL prefirmada para reproducir o descargar un video (el reproductor la pide de nuevo si vence). */
export const PLAY_URL_SECONDS = 3600;
/** Por encima de esto, GET /attachments/:id sirve por stream desde S3 en vez de cargar el archivo en memoria. */
export const STREAM_OVER_BYTES = 8 * 1024 * 1024;
const PENDING_HOURS = 24;

/** Tipos que se sirven con su propio Content-Type (y en línea); todo lo demás va como descarga octet-stream. */
export const INLINE_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/heic', 'image/heif',
  'video/mp4', 'video/quicktime', 'video/webm', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/wav', 'application/pdf',
]);

export const toDTO = (r: any): AttachmentDTO => ({
  id: r.id, name: r.name,
  // Si hay variante reproducible (AAC), url la sirve y contentType la describe; ?original=1 da el archivo subido.
  contentType: r.play_type ?? r.content_type, sizeBytes: Number(r.size_bytes), width: r.width ?? null, height: r.height ?? null,
  url: `/api/v1/attachments/${r.id}`, thumbUrl: r.thumb_key ? `/api/v1/attachments/${r.id}/thumb` : null,
  ...(r.provenance ? { provenance: r.provenance } : {}),
  ...(r.signing ? { signing: r.signing } : {}),
  // Videos: kind queda 'file' (las apps viejas solo conocen 'file' | 'voice'); durationMs y playUrl son aditivos.
  ...(r.kind !== 'voice' && String(r.content_type).startsWith('video/') ? { durationMs: r.duration_ms ?? null, playUrl: `/api/v1/attachments/${r.id}/play` } : {}),
  ...(r.kind === 'voice' ? {
    kind: 'voice' as const, durationMs: r.duration_ms ?? null, waveform: r.waveform ?? null,
    transcript: r.transcript && r.transcript.status !== 'new' ? publicTranscript(r.transcript) : null,
  } : {}),
});

function publicTranscript(t: any): VoiceTranscriptDTO {
  return { status: t.status, text: t.text ?? null, language: t.language ?? null, summary: t.summary ?? null, suggestedIssue: t.suggestedIssue ?? null };
}

/** Audio por los primeros bytes. */
export function sniffAudio(b: Buffer): string | null {
  if (b.length > 12 && b.toString('ascii', 4, 8) === 'ftyp' && /^(M4A |M4B |mp42|isom|iso[2-6]|dash|3gp[4-6])/.test(b.toString('ascii', 8, 12))) return 'audio/mp4';
  if (b.length > 4 && b.readUInt32BE(0) === 0x1a45dfa3) return 'audio/webm';
  if (b.length > 4 && b.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  if (b.length > 4 && b.toString('ascii', 0, 4) === 'fLaC') return 'audio/flac';
  if (b.length > 3 && (b.toString('ascii', 0, 3) === 'ID3' || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0))) return 'audio/mpeg';
  return null;
}

function parseWaveform(raw: string | undefined): number[] | null {
  if (!raw) return null;
  const v = String(raw).split(',').slice(0, 64).map((x) => Number(x)).filter((x) => Number.isFinite(x)).map((x) => Math.round(Math.max(0, Math.min(1, x)) * 100) / 100);
  return v.length ? v : null;
}

// ---------- Dimensiones sin librerías ----------
/** Tipo real por los primeros bytes (solo imágenes conocidas). */
export function sniffImage(b: Buffer): string | null {
  if (b.length > 8 && b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (b.length > 6 && (b.toString('ascii', 0, 6) === 'GIF87a' || b.toString('ascii', 0, 6) === 'GIF89a')) return 'image/gif';
  if (b.length > 12 && b.toString('ascii', 4, 8) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|heif)$/.test(b.toString('ascii', 8, 12))) return 'image/heic';
  return null;
}

/** Ancho y alto de PNG, JPEG, GIF, WebP y HEIC (caja ispe). null si no se puede leer. */
export function imageSize(b: Buffer): { width: number; height: number } | null {
  try {
    const type = sniffImage(b);
    if (type === 'image/png') return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    if (type === 'image/gif') return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    if (type === 'image/webp') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') { const bits = b.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
      if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
      return null;
    }
    if (type === 'image/jpeg') {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const marker = b[i + 1]!;
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
        const len = b.readUInt16BE(i + 2);
        // SOF0..SOF15 salvo DHT (C4), JPG (C8) y DAC (CC).
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          const height = b.readUInt16BE(i + 5), width = b.readUInt16BE(i + 7);
          return exifRotated(b) ? { width: height, height: width } : { width, height };
        }
        i += 2 + len;
      }
      return null;
    }
    if (type === 'image/heic') {
      const at = b.indexOf('ispe', 0, 'ascii');
      if (at > 0 && at + 16 <= b.length) return { width: b.readUInt32BE(at + 8), height: b.readUInt32BE(at + 12) };
    }
  } catch { /* archivo truncado */ }
  return null;
}

/** Orientación EXIF 5–8 (girada 90°): ancho y alto se invierten al mostrarla. */
function exifRotated(b: Buffer): boolean {
  const app1 = b.indexOf(Buffer.from('Exif\0\0', 'ascii'));
  if (app1 < 0 || app1 > 65536) return false;
  const t = app1 + 6;
  const le = b.toString('ascii', t, t + 2) === 'II';
  const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
  const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
  const ifd = t + u32(t + 4);
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (u16(e) === 0x0112) return u16(e + 8) >= 5 && u16(e + 8) <= 8;
  }
  return false;
}

export function cleanName(raw: string | undefined): string {
  let name = '';
  try { name = decodeURIComponent(String(raw ?? '')); } catch { name = String(raw ?? ''); }
  name = name.replace(/[\u0000-\u001f\u007f/\\]/g, '_').replace(/^\.+/, '').trim().slice(0, 200);
  return name || 'archivo';
}

// ---------- Subir ----------
export async function upload(userId: string, conversationId: string, input: {
  body: Buffer; name?: string; type?: string; voice?: boolean; durationMs?: string; waveform?: string; lang?: 'es' | 'en'; aiConsent?: boolean;
}, historical?: { tx: Tx; context: HistoricalRecordContext; issueId: string }) {
  if (historical) {
    const r = await historical.tx.query('SELECT parent_conversation_id FROM conversations WHERE id=$1 AND side_issue_id=$2', [conversationId, historical.issueId]);
    if (!r.rowCount) throw notFoundBecause('Conversación no encontrada');
    const signed = consumeHistoricalRecord(historical.context, historical.tx, userId, 'side_attachment', r.rows[0].parent_conversation_id, historical.issueId);
    if (input.body.length || Object.keys(input).some(k => k !== 'body') || signed.m.record.conversation_id !== conversationId) throw new Error('historical_context_mismatch');
    await importHistoricalSideAttachment(historical.tx, signed);
    const attachment = await historical.tx.query('SELECT * FROM attachments WHERE id=$1', [signed.m.record.id]);
    if (!attachment.rowCount) throw new Error('historical_attachment_not_found');
    return toDTO(attachment.rows[0]);
  }
  if (!Buffer.isBuffer(input.body) || !input.body.length) throw badRequest('Falta el archivo');
  if (input.body.length > MAX_ATTACHMENT_BYTES) throw new ApiError(413, 'too_large', 'El archivo pesa más de 25 MB');
  await conversationAccess(pool, userId, conversationId, 'post');
  if (input.voice) return uploadVoice(userId, conversationId, input);
  const prepared = await prepareFileUpload(userId, { conversationId }, input);
  return persistFileUpload(pool, prepared);
}

/** Archivo pendiente de una tarea, también personal. PATCH /issues/:id lo vincula y publica. */
export async function uploadForIssue(userId: string, issueId: string, input: { body: Buffer; name?: string; type?: string }, historical?: { tx: Tx; context: HistoricalRecordContext }) {
  if (historical) {
    const r = await historical.tx.query('SELECT conversation_id FROM issues WHERE id=$1', [issueId]);
    if (!r.rowCount) throw notFoundBecause('Tarea no encontrada');
    const signed = consumeHistoricalRecord(historical.context, historical.tx, userId, 'attachment', r.rows[0].conversation_id, issueId);
    if (input.body.length || input.name !== undefined || input.type !== undefined) throw new Error('historical_context_mismatch');
    await importHistoricalAttachment(historical.tx, signed);
    const attachment = await historical.tx.query('SELECT * FROM attachments WHERE id=$1', [signed.m.record.id]);
    if (!attachment.rowCount) throw new Error('historical_attachment_not_found');
    return toDTO(attachment.rows[0]);
  }
  const issue = await loadVisible(pool, userId, issueId);
  if (issue.visibility === 'all' && issue.conversationId) await conversationAccess(pool, userId, issue.conversationId, 'post', true);
  const prepared = await prepareFileUpload(userId, { conversationId: issue.conversationId, issueId }, input);
  return persistFileUpload(pool, prepared);
}

/** Shared product upload preparation. Caller must authorize the target first. No SQL/transaction here. */
export async function prepareFileUpload(userId: string, target: { conversationId: string | null; issueId?: string },
  input: { body: Buffer; name?: string; type?: string }, id: string = randomUUID()) {
  if (!Buffer.isBuffer(input.body) || !input.body.length) throw badRequest('Falta el archivo');
  if (input.body.length > MAX_ATTACHMENT_BYTES) throw new ApiError(413, 'too_large', 'El archivo pesa más de 25 MB');
  const sniffed = sniffImage(input.body);
  const declared = String(input.type ?? '').toLowerCase().split(';')[0]!.trim();
  // Imágenes: manda el tipo real. Lo declarado como imagen que no lo es se guarda como archivo genérico.
  const contentType = sniffed ?? (declared.startsWith('image/') || !/^[a-z]+\/[\w.+-]+$/.test(declared) ? 'application/octet-stream' : declared);
  const size = sniffed ? imageSize(input.body) : null;
  const key = objectKey(target.issueId ? `task-attachments/${target.issueId}/${id}` : `attachments/${target.conversationId}/${id}`);
  await putObject(key, input.body, contentType);
  return { id, conversationId: target.conversationId, userId, name: cleanName(input.name), contentType,
    sizeBytes: input.body.length, width: size?.width ?? null, height: size?.height ?? null, key };
}

/** Persist a prepared upload inside the caller's transaction; S3 has already completed. */
export async function persistFileUpload(db: Db, p: Awaited<ReturnType<typeof prepareFileUpload>>) {
  const { rows } = await db.query(
    `INSERT INTO attachments (id, conversation_id, owner_id, name, content_type, size_bytes, width, height, s3_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING RETURNING *`,
    [p.id, p.conversationId, p.userId, p.name, p.contentType, p.sizeBytes, p.width, p.height, p.key],
  );
  const row = rows[0] ?? (await db.query('SELECT * FROM attachments WHERE id = $1', [p.id])).rows[0];
  // Deterministic IDs are used only by MCP retries. Never resurrect a deleted file.
  if (!row || row.deleted_at || row.owner_id !== p.userId || row.conversation_id !== p.conversationId || row.s3_key !== p.key
    || row.content_type !== p.contentType || Number(row.size_bytes) !== p.sizeBytes || row.name !== p.name) throw badRequest('El adjunto ya no está disponible');
  await readable(p.userId, p.id, db);
  return toDTO(row);
}

// ---------- Videos ----------
export { sniffVideo } from './video-sniff.ts';
import { sniffVideo } from './video-sniff.ts';

function intHeader(raw: string | undefined, name: string, max: number): number | null {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > max) throw badRequest(`${name} inválido`);
  return n;
}

/**
 * Video por stream (docs/VIDEO.md): el cuerpo pasa a S3 en partes de 5 MB sin quedar entero en memoria ni en disco.
 * Límite MAX_VIDEO_BYTES; el tipo se decide por los primeros bytes. Duración, ancho y alto los manda el cliente
 * (x-duration-ms, x-width, x-height), que ya leyó el archivo al comprimirlo. Queda pendiente como cualquier adjunto.
 */
export async function uploadVideo(userId: string, conversationId: string, input: {
  stream: Readable; length?: number | null; name?: string; durationMs?: string; width?: string; height?: string;
}) {
  if (input.length != null && input.length > MAX_VIDEO_BYTES) throw tooBigVideo();
  const durationMs = intHeader(input.durationMs, 'x-duration-ms', 6 * 3600_000);
  const width = intHeader(input.width, 'x-width', 16384), height = intHeader(input.height, 'x-height', 16384);
  try { await conversationAccess(pool, userId, conversationId, 'post'); } catch (e) { await discard(input.stream); throw e; }
  const it = input.stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  // Primeros bytes para reconocer el formato antes de abrir el multipart.
  const head: Buffer[] = [];
  let got = 0;
  while (got < 64) {
    const n = await it.next();
    if (n.done) break;
    head.push(n.value); got += n.value.length;
  }
  const first = Buffer.concat(head);
  if (!first.length) throw badRequest('Falta el video');
  const contentType = sniffVideo(first);
  if (!contentType) { await discard(input.stream, it); throw new ApiError(415, 'not_video', 'El archivo no es un video MP4, MOV o WebM'); }
  let total = 0, overflow = false;
  async function* body() {
    for (const c of head) { total += c.length; yield c; }
    for (;;) {
      const n = await it.next();
      if (n.done) return;
      total += n.value.length;
      if (total > MAX_VIDEO_BYTES) { overflow = true; throw tooBigVideo(); }
      yield n.value;
    }
  }
  if (total > MAX_VIDEO_BYTES) throw tooBigVideo();
  const id = randomUUID();
  const key = objectKey(`attachments/${conversationId}/${id}`);
  try {
    await putObjectStream(key, Readable.from(body(), { objectMode: false }), contentType);
  } catch (e) {
    // Sin destruir el stream: Fastify responde 413 (con Connection: close) y Node cierra al terminar.
    if (overflow) throw tooBigVideo();
    throw e;
  }
  const { rows } = await pool.query(
    `INSERT INTO attachments (id, conversation_id, owner_id, name, content_type, size_bytes, width, height, s3_key, duration_ms)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [id, conversationId, userId, cleanName(input.name || 'video.mp4'), contentType, total, width, height, key, durationMs],
  );
  return toDTO(rows[0]);
}
/**
 * Antes de responder un error, lee y descarta hasta 2 MB del cuerpo para que el cliente reciba la respuesta
 * (si el servidor cierra con el cuerpo a medio enviar, el navegador ve un error de red en vez del 4xx). Más, se corta.
 */
async function discard(stream: Readable, it?: AsyncIterator<Buffer>, max = 2 * 1024 * 1024) {
  const iter = it ?? (stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>);
  let n = 0;
  try {
    for (;;) {
      const r = await iter.next();
      if (r.done) return;
      n += r.value.length;
      if (n > max) { stream.destroy(); return; }
    }
  } catch { /* el cliente cortó */ }
}
const tooBigVideo = () => new ApiError(413, 'too_large', 'El video pesa más de 150 MB');
const tooBigFile = () => new ApiError(413, 'too_large', 'El archivo pesa más de 150 MB');

/**
 * Archivo grande por stream (MAX_LARGE_FILE_BYTES) a un chat o a una tarea: mismo camino que los videos, pero sin
 * exigir formato. Las imágenes y videos se guardan como archivo genérico (aquí no hay miniatura ni reproducción);
 * el resto conserva el tipo declarado si es válido. Queda pendiente como cualquier adjunto (el mensaje o el PATCH de
 * la tarea lo vinculan).
 */
export async function uploadLargeFile(userId: string, target: { conversationId: string } | { issueId: string }, input: {
  stream: Readable; length?: number | null; name?: string; type?: string;
}) {
  if (input.length != null && input.length > MAX_LARGE_FILE_BYTES) throw tooBigFile();
  let conversationId: string | null, prefix: string;
  try {
    if ('issueId' in target) {
      const issue = await loadVisible(pool, userId, target.issueId);
      if (issue.visibility === 'all' && issue.conversationId) await conversationAccess(pool, userId, issue.conversationId, 'post', true);
      conversationId = issue.conversationId; prefix = `task-attachments/${target.issueId}`;
    } else {
      await conversationAccess(pool, userId, target.conversationId, 'post');
      conversationId = target.conversationId; prefix = `attachments/${target.conversationId}`;
    }
  } catch (e) { await discard(input.stream); throw e; }
  const declared = String(input.type ?? '').toLowerCase().split(';')[0]!.trim();
  const contentType = /^(image|video|audio)\//.test(declared) || !/^[a-z]+\/[\w.+-]+$/.test(declared) ? 'application/octet-stream' : declared;
  const it = input.stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let total = 0, overflow = false;
  async function* body() {
    for (;;) {
      const n = await it.next();
      if (n.done) return;
      total += n.value.length;
      if (total > MAX_LARGE_FILE_BYTES) { overflow = true; throw tooBigFile(); }
      yield n.value;
    }
  }
  const id = randomUUID();
  const key = objectKey(`${prefix}/${id}`);
  try {
    await putObjectStream(key, Readable.from(body(), { objectMode: false }), contentType);
  } catch (e) {
    if (overflow) throw tooBigFile();
    throw e;
  }
  if (!total) { await deleteObject(key).catch(() => {}); throw badRequest('Falta el archivo'); }
  const { rows } = await pool.query(
    `INSERT INTO attachments (id, conversation_id, owner_id, name, content_type, size_bytes, s3_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [id, conversationId, userId, cleanName(input.name), contentType, total, key],
  );
  await readable(userId, id);
  return toDTO(rows[0]);
}

/** URL prefirmada (1 h) para reproducir en streaming o descargar un video. Mismo acceso que GET /attachments/:id. */
export async function playLink(userId: string, attachmentId: string, download: boolean): Promise<VideoPlayDTO> {
  const a = await readable(userId, attachmentId);
  if (!String(a.content_type).startsWith('video/')) throw badRequest('Este adjunto no es un video');
  const url = await presignDownload(a.s3_key, a.name, a.content_type, PLAY_URL_SECONDS, !download);
  return { url, expiresIn: PLAY_URL_SECONDS, contentType: a.content_type };
}

/** Nota de voz: audio (m4a/AAC, webm/opus, ogg, mp3, wav, flac) de hasta 15 min. La transcripción empieza al enviarla. */
async function uploadVoice(userId: string, conversationId: string, input: { body: Buffer; name?: string; type?: string; durationMs?: string; waveform?: string; lang?: 'es' | 'en'; aiConsent?: boolean }) {
  const declared = String(input.type ?? '').toLowerCase().split(';')[0]!.trim();
  const sniffed = sniffAudio(input.body);
  if (!sniffed && !declared.startsWith('audio/')) throw badRequest('Una nota de voz debe ser audio');
  const contentType = sniffed ?? declared;
  const durationMs = input.durationMs !== undefined && input.durationMs !== '' ? Math.round(Number(input.durationMs)) : null;
  if (durationMs !== null && (!Number.isFinite(durationMs) || durationMs < 0)) throw badRequest('x-duration-ms inválido');
  if (durationMs !== null && durationMs > MAX_VOICE_MS + 5_000) throw badRequest('La nota de voz dura más de 15 minutos');
  const id = randomUUID();
  const key = objectKey(`attachments/${conversationId}/${id}`);
  await putObject(key, input.body, contentType);
  const ext = contentType === 'audio/mp4' ? 'm4a' : contentType.split('/')[1] ?? 'audio';
  const { rows } = await pool.query(
    `INSERT INTO attachments (id, conversation_id, owner_id, name, content_type, size_bytes, s3_key, kind, duration_ms, waveform, transcript)
     VALUES ($1,$2,$3,$4,$5,$6,$7,'voice',$8,$9,$10) RETURNING *`,
    [id, conversationId, userId, cleanName(input.name || `nota-de-voz.${ext}`), contentType, input.body.length, key, durationMs,
      JSON.stringify(parseWaveform(input.waveform)), JSON.stringify({ status: 'new', requestedLanguage: input.lang ?? 'es', aiConsent: input.aiConsent === true, ...(input.aiConsent === true ? { aiConsentAt: new Date().toISOString() } : {}) })],
  );
  return toDTO(rows[0]);
}

/** Miniatura (JPEG/PNG/WebP ≤ 512 KB) que sube el propio cliente mientras el adjunto está pendiente. */
export async function uploadThumb(userId: string, attachmentId: string, body: Buffer) {
  if (!Buffer.isBuffer(body) || !body.length) throw badRequest('Falta la miniatura');
  if (body.length > MAX_THUMB_BYTES) throw new ApiError(413, 'too_large', 'La miniatura pesa más de 512 KB');
  const type = sniffImage(body);
  if (!type || type === 'image/heic' || type === 'image/gif') throw badRequest('La miniatura debe ser JPEG, PNG o WebP');
  const { rows } = await pool.query('SELECT * FROM attachments WHERE id = $1 AND owner_id = $2 AND message_id IS NULL AND issue_id IS NULL AND deleted_at IS NULL', [attachmentId, userId]);
  const a = rows[0];
  if (!a) throw notFound('Adjunto pendiente');
  const key = `${a.s3_key}.thumb`;
  await putObject(key, body, type);
  const up = await pool.query('UPDATE attachments SET thumb_key = $2, thumb_type = $3 WHERE id = $1 RETURNING *', [attachmentId, key, type]);
  return toDTO(up.rows[0]);
}

// ---------- Usar en un mensaje ----------
/**
 * Valida y bloquea los adjuntos de un envío (dentro de la transacción del mensaje).
 * Propios: míos, pendientes y de esta conversación. Reenviados: de mensajes que puedo leer;
 * se crean filas nuevas en esta conversación que apuntan al mismo objeto S3.
 */
export async function claimForMessage(c: Tx, userId: string, conversationId: string, ownIds: string[], forwardIds: string[]) {
  const own = [...new Set(ownIds)], fwd = [...new Set(forwardIds)];
  if (own.length + fwd.length > MAX_ATTACHMENTS_PER_MESSAGE) throw badRequest('Máximo 10 adjuntos por mensaje');
  const out: { id: string; dto: AttachmentDTO }[] = [];
  if (own.length) {
    const { rows } = await c.query(
      `SELECT * FROM attachments WHERE id = ANY($1) AND owner_id = $2 AND conversation_id = $3 AND message_id IS NULL AND issue_id IS NULL AND deleted_at IS NULL FOR UPDATE`,
      [own, userId, conversationId],
    );
    if (rows.length !== own.length) throw badRequest('Algún adjunto no existe, ya se usó o es de otra conversación');
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    for (const id of own) {
      let r = byId.get(id);
      if (r.kind === 'voice' && (!r.transcript || r.transcript.status === 'new')) {
        const status = r.transcript?.aiConsent === true && transcriptionEnabled() ? 'pending' : 'disabled';
        r = (await c.query('UPDATE attachments SET transcript = transcript || $2::jsonb WHERE id = $1 RETURNING *', [id, JSON.stringify({ status })])).rows[0];
        // Siempre prepara la variante AAC local; el worker verifica el consentimiento antes de llamar a IA.
        await c.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('voice.transcribe', $1, 1)", [JSON.stringify({ attachmentId: id })]);
      }
      out.push({ id, dto: toDTO(r) });
    }
  }
  if (fwd.length) {
    const { rows } = await c.query(
      `SELECT a.*, m.seq AS message_seq, m.view_once FROM attachments a JOIN messages m ON m.id = a.message_id
        WHERE a.id = ANY($1) AND a.deleted_at IS NULL AND m.deleted_at IS NULL`,
      [fwd],
    );
    const byId = new Map(rows.map((r) => [r.id as string, r]));
    for (const id of fwd) {
      const r = byId.get(id);
      if (!r) throw badRequest('Algún adjunto reenviado no existe');
      if (r.view_once) throw viewOnceConflict();
      const acc = await conversationAccess(c, userId, r.conversation_id, 'read');
      if (r.message_seq <= acc.historyFromSeq) throw badRequest('Algún adjunto reenviado no existe');
      const copy = await c.query(
        `INSERT INTO attachments (conversation_id, owner_id, name, content_type, size_bytes, width, height, s3_key, thumb_key, thumb_type,
                                  kind, duration_ms, waveform, transcript, play_key, play_type, signing, provenance)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING *`,
        [conversationId, userId, r.name, r.content_type, r.size_bytes, r.width, r.height, r.s3_key, r.thumb_key, r.thumb_type,
          r.kind, r.duration_ms, JSON.stringify(r.waveform), JSON.stringify(r.transcript ? { ...r.transcript, status: r.transcript.status === 'done' ? 'done' : 'disabled', aiConsent: false, aiConsentAt: null } : null), r.play_key, r.play_type,
          r.signing ? JSON.stringify(r.signing) : null, r.provenance ? JSON.stringify(r.provenance) : null],
      );
      out.push({ id: copy.rows[0].id, dto: toDTO(copy.rows[0]) });
    }
  }
  return out;
}

export async function linkToMessage(c: Tx, messageId: string, ids: string[]) {
  for (let i = 0; i < ids.length; i++) await c.query('UPDATE attachments SET message_id = $2, position = $3 WHERE id = $1', [ids[i], messageId, i]);
}

export async function hideForMessage(c: Tx, messageId: string) {
  await c.query('UPDATE attachments SET deleted_at = now() WHERE message_id = $1 AND deleted_at IS NULL', [messageId]);
}

// ---------- Servir ----------
/** Solo quien puede leer el mensaje (respeta historyFromSeq). Los pendientes, solo su dueño. */
export async function readable(userId: string, attachmentId: string, db: Db = pool) {
  const { rows } = await db.query(
    'SELECT a.*, m.seq AS message_seq, m.deleted_at AS message_deleted_at, m.view_once FROM attachments a LEFT JOIN messages m ON m.id = a.message_id WHERE a.id = $1',
    [attachmentId],
  );
  const a = rows[0];
  if (!a || a.deleted_at || a.message_deleted_at) throw notFound('Adjunto');
  if (a.issue_id) { await loadVisible(db, userId, a.issue_id).catch(() => { throw notFound('Adjunto'); }); return a; }
  if (!a.message_id) { if (a.owner_id !== userId) throw notFound('Adjunto'); return a; }
  const acc = await conversationAccess(db, userId, a.conversation_id, 'read').catch(() => { throw notFound('Adjunto'); });
  if (a.message_seq <= acc.historyFromSeq) throw forbidden('Este adjunto está fuera de tu historial');
  // Una sola vista: solo por la URL firmada que entrega POST /messages/:id/open.
  if (a.view_once) throw forbidden('Este adjunto es de una sola vista');
  return a;
}

/** Qué objeto servir. stream: videos y archivos grandes van por stream desde S3 (nunca enteros en la memoria del API). */
export async function fileInfo(userId: string, attachmentId: string, thumb: boolean, original = false) {
  const a = await readable(userId, attachmentId);
  const useThumb = thumb && !!a.thumb_key;
  const usePlay = !thumb && !original && !!a.play_key;
  const key: string = useThumb ? a.thumb_key : usePlay ? a.play_key : a.s3_key;
  const type: string = useThumb ? a.thumb_type : usePlay ? a.play_type : a.content_type;
  const stream = !useThumb && !usePlay && (type.startsWith('video/') || Number(a.size_bytes) > STREAM_OVER_BYTES);
  return { key, name: a.name as string, contentType: INLINE_TYPES.has(type) ? type : 'application/octet-stream', inline: INLINE_TYPES.has(type), stream,
    // Video sin miniatura: GET …/thumb entrega la portada genérica (video-poster.ts), nunca el video.
    poster: thumb && !useThumb && a.kind !== 'voice' && String(a.content_type).startsWith('video/') };
}

export async function fetchFile(userId: string, attachmentId: string, thumb: boolean, original = false) {
  const f = await fileInfo(userId, attachmentId, thumb, original);
  const obj = await getObject(f.key);
  return { ...f, body: obj.body };
}

// ---------- Resúmenes ----------
export function summarize(list: AttachmentDTO[] | null | undefined): AttachmentSummaryDTO | null {
  if (!list?.length) return null;
  const voice = list.filter((a) => a.kind === 'voice');
  const rest = list.filter((a) => a.kind !== 'voice');
  const images = rest.filter((a) => a.contentType.startsWith('image/')).length;
  const videos = rest.filter((a) => a.contentType.startsWith('video/')).length;
  return {
    count: list.length, images, videos, files: rest.length - images - videos, firstName: list[0]?.name ?? null,
    voices: voice.length, voiceDurationMs: voice[0]?.durationMs ?? null,
  };
}

/** Texto corto para vistas previas y push. */
export function summaryText(s: AttachmentSummaryDTO, lang: 'es' | 'en') {
  const es = lang === 'es';
  if (s.voices && s.voices === s.count) {
    const total = Math.round((s.voiceDurationMs ?? 0) / 1000);
    const dur = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
    return `🎤 ${es ? 'Nota de voz' : 'Voice note'}${s.voiceDurationMs ? ` (${dur})` : ''}`;
  }
  if (s.images === s.count) return s.count === 1 ? (es ? '📷 Foto' : '📷 Photo') : `📷 ${s.count} ${es ? 'fotos' : 'photos'}`;
  if (s.videos === s.count) return s.count === 1 ? '🎬 Video' : `🎬 ${s.count} ${es ? 'videos' : 'videos'}`;
  if (s.images + s.videos === s.count) return `🖼 ${s.count} ${es ? 'fotos y videos' : 'photos and videos'}`;
  return s.count === 1 ? `📎 ${s.firstName ?? (es ? 'Archivo' : 'File')}` : `📎 ${s.count} ${es ? 'archivos' : 'files'}`;
}

// ---------- Limpieza ----------
/** Pendientes de más de 24 h: se borran las filas y el objeto si ninguna otra fila lo usa. */
export async function cleanupPending() {
  const { rows } = await pool.query(
    `DELETE FROM attachments WHERE message_id IS NULL AND issue_id IS NULL AND created_at < now() - make_interval(hours => $1) RETURNING s3_key, thumb_key`,
    [PENDING_HOURS],
  );
  for (const r of rows) {
    const still = await pool.query('SELECT 1 FROM attachments WHERE s3_key = $1 LIMIT 1', [r.s3_key]);
    if (still.rowCount) continue;
    await deleteObject(r.s3_key).catch(() => {});
    if (r.thumb_key) await deleteObject(r.thumb_key).catch(() => {});
  }
  return rows.length;
}
