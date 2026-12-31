import { createHash } from 'node:crypto';
import { z } from 'zod';
import { MAX_ATTACHMENT_BYTES } from '@tiecoms/contracts';
import { ApiError, badRequest, notFound } from '../errors.ts';
import { getObject, getObjectStream, objectKey } from '../storage.ts';
import { resolveWaMedia } from './mcp-wa-media-access.ts';
import { downloadBlockBytes, downloadOptions, formatWaBlock, formatWaDownload } from './mcp-wa-download.ts';
import type { McpCtx } from './mcp-wa.ts';
import type { MediaInfo } from './wa-media.ts';

export const waAttachmentInput = z.object({
  chat: z.string().min(1).max(300).describe('Referencia exacta devuelta por read_whatsapp'),
  message_id: z.string().min(1).max(1000).describe('id del mensaje que contiene el adjunto'),
  ...downloadOptions.shape,
  retry: z.boolean().optional().describe('Solo para reintentar una descarga fallida'),
});

const unavailable = () => new ApiError(409,'wa_media_unavailable','No se pudo verificar el original de WhatsApp.');

async function range(info:MediaInfo,offset:number) {
  const end = Math.min(info.sizeBytes,offset+downloadBlockBytes)-1;
  const part = await getObjectStream(info.key,`bytes=${offset}-${end}`);
  try {
    if (!part.partial || part.contentRange !== `bytes ${offset}-${end}/${info.sizeBytes}`) throw unavailable();
    const chunks:Buffer[]=[];
    let n=0;
    for await (const chunk of part.body) {
      const b=Buffer.from(chunk);
      if ((n+=b.length)>downloadBlockBytes) throw unavailable();
      chunks.push(b);
    }
    return formatWaBlock(Buffer.concat(chunks),info,offset);
  } finally { part.body.destroy(); }
}

export async function downloadWaAttachment(ctx:McpCtx, input:z.infer<typeof waAttachmentInput>) {
  const offset=input.offset ?? 0;
  if (input.format!=='sheet' && input.sheet!=null) throw badRequest('Para elegir hoja usa format=sheet.');
  let row=await resolveWaMedia(ctx,input);
  if (row.media_state==='failed' && !input.retry && !row.requested) {
    throw new ApiError(409,'wa_media_failed','WhatsApp no entregó el original. Usa retry=true para reintentar.');
  }
  if (row.media_state!=='ready') {
    row=await resolveWaMedia(ctx,input,true);
    if (row.media_state!=='ready') return {status:'pending',retryAfterSeconds:5,
      note:'El puente solicitó el archivo. Espera y repite la consulta sin retry.'};
  }
  const info=row.media_info;
  const prefix=objectKey('wa-originals/'+row.account_id+'/');
  if (!info || !info.key?.startsWith(prefix) || !/^[a-f0-9-]{36}$/.test(info.key.slice(prefix.length))
      || !Number.isSafeInteger(info.sizeBytes) || info.sizeBytes<=0 || info.sizeBytes>MAX_ATTACHMENT_BYTES
      || !/^[0-9a-f]{64}$/.test(info.sha256)) throw unavailable();
  let data;
  try {
    if (input.format!=='sheet' && info.sizeBytes>downloadBlockBytes) {
      if (offset>=info.sizeBytes) throw badRequest('Comprueba el desplazamiento de descarga.');
      data=await range(info,offset);
    } else {
      const {body}=await getObject(info.key);
      if (body.length!==info.sizeBytes || createHash('sha256').update(body).digest('hex')!==info.sha256) throw unavailable();
      data=await formatWaDownload(body,info,input);
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw unavailable();
  }
  const current=await resolveWaMedia(ctx,input);
  if (current.media_state!=='ready' || current.media_info?.key!==info.key || current.media_info?.sha256!==info.sha256
      || current.id!==row.id || current.chat_jid!==row.chat_jid) throw notFound('Adjunto de WhatsApp');
  return {status:'ready', sha256:info.sha256, ...data};
}

// Existing clients can still access an attachment before refreshing tools/list.
// A locator contains only the already-visible chat, message ID and pagination.
// Decoding it never grants access. All paths use the same schema and live checks.
const locator = z.tuple([z.string(),z.string(),z.enum(['base64','sheet']),z.number(),z.number()]);
function fileRef(chat:string,id:string,format:'base64'|'sheet', offset=0, sheet=1) {
  const value='wa-file:'+Buffer.from(JSON.stringify([chat,id,format,offset,sheet])).toString('base64url');
  return value.length<=300 ? value : undefined;
}
export async function readFileRef(ctx:McpCtx,value:string) {
  let decoded;
  try { decoded=locator.parse(JSON.parse(Buffer.from(value.slice(8),'base64url').toString())); }
  catch { throw badRequest('Referencia de archivo inválida. Abre de nuevo el mensaje.'); }
  const [chat,message_id,format,offset,sheet]=decoded;
  const result=await downloadWaAttachment(ctx,waAttachmentInput.parse({chat,message_id,format,offset,
    ...(format==='sheet' ? {sheet} : {})}));
  if (result.status==='pending') return {...result,readRef:value};
  return {...result,
    ...('nextOffset' in result && result.nextOffset!=null ? {nextReadRef:fileRef(chat,message_id,format,result.nextOffset,sheet)} : {}),
    ...('sheets' in result ? {sheetRefs:result.sheets.map((_:string,i:number)=>fileRef(chat,message_id,format,0,i+1))} : {})};
}

const kinds = ['audio','video','document','image','sticker'];
export function attachmentCard(m: any,chat:string) {
  if (!kinds.includes(m.kind) || !['pending','failed','ready'].includes(m.media_state)) return {};
  if (m.media_state !== 'ready' && !m.has_envelope && !m.media_envelope) return {};
  const name = m.file_name ?? m.media_info?.name;
  return { attachment: { status: m.media_state,
    ...(m.media_state === 'ready' && name ? { name: name.slice(0,200), contentType: m.file_type ?? m.media_info?.contentType,
      sizeBytes: Number(m.file_size ?? m.media_info?.sizeBytes) } : {}),
    tool: 'download_whatsapp_attachment', message_id: m.id,
    readRef:fileRef(chat,m.id,'base64'), ...(m.kind==='document' ? {sheetRef:fileRef(chat,m.id,'sheet')} : {}),
    hint:'Si falta download_whatsapp_attachment, pasa readRef (o sheetRef para Excel XLSX) como chat a read_whatsapp.' } };
}
