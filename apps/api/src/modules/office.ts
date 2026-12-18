import { createHash } from 'node:crypto';
import { createConnection } from 'node:net';
import { MAX_ATTACHMENT_BYTES } from '@tiecoms/contracts';
import { ApiError, badRequest } from '../errors.ts';
import { getObject } from '../storage.ts';
import { readable } from './attachments.ts';

// Keep the *exact* reviewed PDF for signing. A new export can change page layout,
// calculated cells and dates. An eviction must require a fresh review.
const previews = new Map<string, { pdf: Buffer; expires: number }>();
const MAX_CACHE = 96 * 1024 * 1024;
const TTL = 30 * 60_000;
const digest = (body: Buffer) => createHash('sha256').update(body).digest('hex');
const key = (user: string, id: string, sha: string) => [user, id, sha].join('/');
function trim(extra = 0) {
  let bytes = extra;
  for (const [k, entry] of previews) {
    if (entry.expires <= Date.now()) previews.delete(k);
    else bytes += entry.pdf.length;
  }
  for (const [k, entry] of previews) {
    if (bytes <= MAX_CACHE && previews.size < 512) break;
    bytes -= entry.pdf.length;
    previews.delete(k);
  }
}
setInterval(trim, 60_000).unref();

export function reviewedPdf(userId: string, attachmentId: string, sha: string) {
  const entry = previews.get(key(userId, attachmentId, sha));
  if (!entry || entry.expires <= Date.now() || digest(entry.pdf) !== sha) {
    throw new ApiError(409, 'office_expired', 'Vuelve a abrir el documento y revisa el PDF antes de firmar.');
  }
  return entry.pdf;
}

const tooLarge = () => new ApiError(413, 'office_too_large', 'El documento o su PDF supera los 25 MB.');
const unavailable = () => new ApiError(503, 'office_unavailable', 'La conversión de documentos no está disponible.');
const failed = () => new ApiError(422, 'office_failed', 'No se pudo convertir el documento. Comprueba el formato y la contraseña.');

function convert(ext: string, data: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const socket = createConnection('/run/office/convert.sock');
    const timer = setTimeout(() => socket.destroy(failed()), 42_000);
    const chunks: Buffer[] = [];
    let total = 0;
    socket.on('connect', () => {
      socket.write(ext + ' ' + data.length + '\n');
      socket.write(data);
    });
    socket.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_ATTACHMENT_BYTES) socket.destroy(tooLarge());
      else chunks.push(chunk);
    });
    socket.on('end', () => {
      const pdf = Buffer.concat(chunks);
      if (pdf.subarray(0, 5).toString() !== '%PDF-' || !pdf.subarray(-1024).includes('%%EOF')) reject(failed());
      else resolve(pdf);
    });
    socket.on('error', (err) => reject(err instanceof ApiError ? err : unavailable()));
    socket.on('close', () => { clearTimeout(timer); reject(unavailable()); });
  });
}

// Backpressure before fetching from storage. Coalesce simultaneous opens in one session.
const active = new Map<string, Promise<Buffer>>();
export async function officePreview(userId: string, attachmentId: string): Promise<Buffer> {
  const a = await readable(userId, attachmentId);
  const ext = /\.(docx?|xlsx?)$/i.exec(a.name)?.[1]?.toLowerCase();
  if (!ext || a.kind === 'voice' || !a.message_id || a.issue_id) throw badRequest('Se requiere un documento de Word o Excel del chat.');
  if (Number(a.size_bytes) > MAX_ATTACHMENT_BYTES) throw tooLarge();
  const id = key(userId, attachmentId, '');
  const existing = active.get(id);
  if (existing) return existing;
  if (active.size) throw new ApiError(503, 'office_busy', 'El conversor está ocupado. Inténtalo en unos segundos.');
  const task = (async () => {
    const { body } = await getObject(a.s3_key);
    if (body.length > MAX_ATTACHMENT_BYTES) throw tooLarge();
    const pdf = await convert(ext, body);
    await readable(userId, attachmentId);
    trim(pdf.length);
    previews.set(key(userId, attachmentId, digest(pdf)), { pdf, expires: Date.now() + TTL });
    return pdf;
  })();
  active.set(id, task);
  try { return await task; } finally { active.delete(id); }
}
