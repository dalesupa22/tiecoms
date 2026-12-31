import {pool} from '../db.ts';
import {waLeaseQuery} from './wa-lease.ts';
import { requireWaVisible, visibleWaChatSql } from './wa-privacy.ts';
/** Heavy WhatsApp protocol/download code is loaded only by the dedicated bridge. */
import {createHash,randomUUID} from 'node:crypto';
import {downloadMediaMessage,normalizeMessageContent,type WASocket,type WAMessage} from 'baileys';
import {MAX_ATTACHMENT_BYTES,MAX_VOICE_MS} from '@tiecoms/contracts';
import {objectKey,putObject,deleteObject} from '../storage.ts';
import {imageSize,sniffAudio,sniffImage} from './attachments.ts';
import {openWa} from './wa-sync.ts';
import type {MediaInfo} from './wa-media.ts';

const logger:any={level:'silent',trace(){},debug(){},info(){},warn(){},error(){},child(){return this;}};
/** One bounded download at a time in the leased bridge; retries are explicit, never an unbounded loop. */
export async function downloadPendingWaMedia(accountId:string,sock:WASocket,isCurrent=()=>true,leaseOwner?:string) {
  // Skip quarantined accounts before reading their queue. Apply the same privacy rules as
  // chat lists once per distinct pending chat, then fetch only the two selected envelopes.
  const rows = await waLeaseQuery(accountId, leaseOwner, `WITH pending AS MATERIALIZED (
    SELECT m.chat_jid, m.id, m.sent_at
    FROM wa_messages m
    WHERE m.account_id = $1 AND m.media_state = 'pending'
      AND (SELECT wa_account_visible($1))
  ), chats AS MATERIALIZED (
    SELECT DISTINCT chat_jid FROM pending
  ), visible AS MATERIALIZED (
    SELECT c.jid
    FROM chats j
    JOIN wa_chats c ON c.account_id = $1 AND c.jid = j.chat_jid
    JOIN wa_accounts a ON a.id = c.account_id
    WHERE a.removed_at IS NULL AND ${visibleWaChatSql()}
  ), picks AS MATERIALIZED (
    SELECT p.chat_jid, p.id, p.sent_at
    FROM pending p JOIN visible v ON v.jid = p.chat_jid
    ORDER BY p.sent_at DESC LIMIT 2
  )
  SELECT p.id, p.chat_jid, m.media_envelope
  FROM picks p JOIN wa_messages m ON m.account_id = $1 AND m.chat_jid = p.chat_jid AND m.id = p.id
  ORDER BY p.sent_at DESC`, [accountId]);
  for(const row of rows.rows) {
    if(!isCurrent()) break;
    let uploadedKey:string|null=null;
    try {
      await requireWaVisible(pool,accountId,row.chat_jid);
      const original=openWa(row.media_envelope) as WAMessage;
      const content=normalizeMessageContent(original.message);
      const node:any=content?.imageMessage ?? content?.audioMessage ?? content?.videoMessage ?? content?.documentMessage ?? content?.stickerMessage;
      if (!node || Number(node.fileLength ?? 0)>MAX_ATTACHMENT_BYTES) throw new Error('size');
      const stream=await downloadMediaMessage(original,'stream',{options:{signal:AbortSignal.timeout(15_000)}},{logger,reuploadRequest:sock.updateMediaMessage.bind(sock)});
      let bytes=0;const chunks:Buffer[]=[];
      const timer=setTimeout(()=>stream.destroy(new Error('timeout')),20_000);
      try { for await(const chunk of stream) {const b=Buffer.from(chunk);bytes+=b.length;if(bytes>MAX_ATTACHMENT_BYTES) {stream.destroy();throw new Error('size');} chunks.push(b);} } finally {clearTimeout(timer);stream.destroy();}
      const body=Buffer.concat(chunks), image=sniffImage(body), audio=content?.audioMessage ? sniffAudio(body) : null;
      const type=image ?? audio ?? (body.length>12 && body.toString('ascii',4,8)==='ftyp' ? 'video/mp4' : body.subarray(0,5).toString()==='%PDF-' ? 'application/pdf' : null);
      if (!type || !body.length) throw new Error('type');
      const ptt=!!content?.audioMessage?.ptt;
      const durationMs=Number(node.seconds)>0 ? Math.round(Number(node.seconds)*1000) : null;
      if(ptt && (!audio || !durationMs || durationMs>MAX_VOICE_MS)) throw new Error('duration');
      const dims=image ? imageSize(body) ?? {width:null,height:null} : {width:null,height:null};
      const key=objectKey(`wa-originals/${accountId}/${randomUUID()}`);
      const info:MediaInfo={key,name:String(node.fileName ?? (ptt ? 'nota-de-voz.ogg' : image ? `foto.${type.split('/')[1]}` : `archivo.${type.split('/')[1]}`)).slice(0,200),contentType:type,sizeBytes:body.length,width:dims.width,height:dims.height,kind:ptt ? 'voice' : 'file',durationMs,sha256:createHash('sha256').update(body).digest('hex')};
      if(!isCurrent()) break;
      await putObject(key,body,type);uploadedKey=key;
      const updated=await waLeaseQuery(accountId,leaseOwner,`UPDATE wa_messages m SET media_state='ready',media_info=$4 FROM wa_accounts a WHERE m.account_id=$1 AND m.chat_jid=$2 AND m.id=$3 AND a.id=m.account_id AND a.removed_at IS NULL AND wa_chat_visible(m.account_id,m.chat_jid) AND m.media_state='pending'`,[accountId,row.chat_jid,row.id,JSON.stringify(info)]);
      if(!updated.rowCount) await deleteObject(key).catch(()=>{});
      uploadedKey=null;
    } catch {
      if(uploadedKey) await deleteObject(uploadedKey).catch(()=>{});
      await waLeaseQuery(accountId,leaseOwner,"UPDATE wa_messages SET media_state='failed' WHERE account_id=$1 AND chat_jid=$2 AND id=$3 AND media_state='pending'",[accountId,row.chat_jid,row.id]).catch(()=>{}); }
  }
  return rows.rowCount ?? 0;
}

