import {pool} from '../db.ts';
import {waLeaseQuery} from './wa-lease.ts';
import { requireWaVisible, visibleWaChatSql } from './wa-privacy.ts';
/** Heavy WhatsApp protocol/download code is loaded only by the dedicated bridge. */
import {createHash,randomUUID} from 'node:crypto';
import {downloadMediaMessage,normalizeMessageContent,type WASocket,type WAMessage} from 'baileys';
import {MAX_ATTACHMENT_BYTES,MAX_VOICE_MS} from '@tiecoms/contracts';
import {objectKey,putObject,deleteObject} from '../storage.ts';
import {cleanName,imageSize,sniffAudio,sniffImage} from './attachments.ts';
import { checkWaDigest, declaredSize, documentType, temporaryWaMedia } from './wa-media-document.ts';
import {openWa} from './wa-sync.ts';
import {checkRequestedWaMedia,finishRequestedWaMedia,nextRequestedWaMedia} from './mcp-wa-media-access.ts';
import type {MediaInfo} from './wa-media.ts';

const logger:any={level:'silent',trace(){},debug(){},info(){},warn(){},error(){},child(){return this;}};

/** One bounded download at a time in the leased bridge; retries are explicit, never an unbounded loop. */
export async function downloadPendingWaMedia(accountId:string,sock:WASocket,isCurrent=()=>true,leaseOwner?:string) {
  // An explicit request has a separate authorization path. Never use it
  // to admit any other media from the account to the automatic queue.
  const requested = await nextRequestedWaMedia(accountId, leaseOwner);
  // Skip quarantined accounts before reading their queue. Apply the same privacy rules as
  // chat lists once per distinct pending chat, then fetch only the two selected envelopes.
  const rows = requested ? {rows: [requested],rowCount: 1} : await waLeaseQuery(accountId, leaseOwner, `WITH pending AS MATERIALIZED (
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
      if (requested) {
        if (!await checkRequestedWaMedia(accountId, requested, leaseOwner)) return 0;
      } else await requireWaVisible(pool,accountId,row.chat_jid);
      const original=openWa(row.media_envelope) as WAMessage;
      if (original.key.id !== row.id || temporaryWaMedia(original)
          || (row.chat_jid.endsWith('@g.us') && original.key.remoteJid !== row.chat_jid)) throw new Error('envelope');
      const content=normalizeMessageContent(original.message);
      const node:any=content?.imageMessage ?? content?.audioMessage ?? content?.videoMessage ?? content?.ptvMessage ?? content?.documentMessage ?? content?.stickerMessage;
      if (!node) throw new Error('media');
      const length = declaredSize(node.fileLength);
      // The SDK accepts directPath, but checks for the url property before
      // downloading. A protobuf decoded from storage may omit that property.
      if (node.directPath && !('url' in node)) node.url = '';
      if (!isCurrent()) break;
      const stream=await downloadMediaMessage(original,'stream',{options:{signal:AbortSignal.timeout(15_000)}},
        requested ? undefined : {logger,reuploadRequest:sock.updateMediaMessage.bind(sock)});
      let bytes=0;const chunks:Buffer[]=[];
      const timer=setTimeout(()=>stream.destroy(new Error('timeout')),20_000);
      try { for await(const chunk of stream) {const b=Buffer.from(chunk);bytes+=b.length;if(bytes>MAX_ATTACHMENT_BYTES) {stream.destroy();throw new Error('size');} chunks.push(b);} } finally {clearTimeout(timer);stream.destroy();}
      if (!bytes || (length && length !== bytes)) throw new Error('length');
      const body=Buffer.concat(chunks), hash=createHash('sha256').update(body).digest();
      checkWaDigest(hash, node.fileSha256);
      const image=sniffImage(body), audio=content?.audioMessage ? sniffAudio(body) : null;
      // Unknown codecs remain downloadable bytes, never an inline MIME type
      // supplied by a sender. Voice notes keep the stricter audio checks.
      const type = image ?? audio ?? (
        body.length > 12 && body.toString('ascii',4,8) === 'ftyp' ? 'video/mp4' :
        body.subarray(0,5).toString() === '%PDF-' ? 'application/pdf' :
        content?.documentMessage ? documentType(body) : 'application/octet-stream'
      );
      const ptt=!!content?.audioMessage?.ptt;
      const durationMs=Number(node.seconds)>0 ? Math.round(Number(node.seconds)*1000) : null;
      if(ptt && (!audio || !durationMs || durationMs>MAX_VOICE_MS)) throw new Error('duration');
      const dims=image ? imageSize(body) ?? {width:null,height:null} : {width:null,height:null};
      const key=objectKey(`wa-originals/${accountId}/${randomUUID()}`);
      const fallback = ptt ? 'nota-de-voz.ogg' : image ? `foto.${type.split('/')[1]}` :
        type.endsWith('spreadsheetml.sheet') ? 'archivo.xlsx' : type === 'application/octet-stream' ? 'archivo' : `archivo.${type.split('/')[1]}`;
      const name = cleanName(node.fileName || fallback).replace(/\p{Cf}/gu, '') || fallback;
      const info:MediaInfo={key,name,contentType:type,sizeBytes:body.length,width:dims.width,height:dims.height,kind:ptt ? 'voice' : 'file',durationMs,sha256:hash.toString('hex')};
      if (requested && !await checkRequestedWaMedia(accountId, requested, leaseOwner)) return 0;
      if(!isCurrent()) break;
      await putObject(key,body,type);uploadedKey=key;
      const saved = isCurrent() && (requested
        ? await finishRequestedWaMedia(accountId,requested,info,leaseOwner)
        : (await waLeaseQuery(accountId,leaseOwner,`UPDATE wa_messages m SET media_state='ready',media_info=$4 FROM wa_accounts a WHERE m.account_id=$1 AND m.chat_jid=$2 AND m.id=$3 AND a.id=m.account_id AND a.removed_at IS NULL AND wa_chat_visible(m.account_id,m.chat_jid) AND m.media_state='pending'`,[accountId,row.chat_jid,row.id,JSON.stringify(info)])).rowCount);
      if(!saved) await deleteObject(key).catch(()=>{});
      uploadedKey=null;
    } catch {
      if(uploadedKey) await deleteObject(uploadedKey).catch(()=>{});
      if (!isCurrent()) break;
      if (requested) await finishRequestedWaMedia(accountId,requested,null,leaseOwner).catch(()=>{});
      else await waLeaseQuery(accountId,leaseOwner,"UPDATE wa_messages SET media_state='failed' WHERE account_id=$1 AND chat_jid=$2 AND id=$3 AND media_state='pending'",[accountId,row.chat_jid,row.id]).catch(()=>{}); }
  }
  return rows.rowCount ?? 0;
}

