import {getRecoverySecret} from './recovery-secret.ts';
// ISOLATED PROTOTYPE. Not wired to HTTP, not approved for production.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { audit, type Tx } from '../db.ts';
import { assertRecoveryPrincipal, assertRecoveryActor } from './recovery-principal.ts';
import { consumeHistoricalObject, type VerifiedHistoricalObject } from './recovery-object-verifier.ts';

type Operation = 'issue' | 'event' | 'attachment' | 'side_attachment';
export type HistoricalRecordManifest = {version:1; operation:Operation; batchId:string; sessionId:string; operatorId:string; conversationId:string; issueId:string; sourceId:string; sourceActorId:string; targetActorId:string; expiresAt:string; record:Record<string,any>; objectSha256?:string};
export type HistoricalRecordContext = { readonly __historicalRecord: unique symbol };
export type ValidatedHistoricalRecord = {tx:Tx; m:HistoricalRecordManifest; digest:string};
type Data = ValidatedHistoricalRecord;
const valid=new WeakMap<object,Data>();
const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)])):v;
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');
const uuid=(v:any)=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
export async function authorizeHistoricalRecord(tx:Tx, operatorId:string, manifest:HistoricalRecordManifest, signature:string, accessToken:string, objectProof?:VerifiedHistoricalObject):Promise<HistoricalRecordContext> {
  const secret=getRecoverySecret();
  if(process.env.HISTORICAL_RECOVERY_ENABLED!=='true'||!secret||Buffer.byteLength(secret)<32)throw new Error('historical_recovery_disabled');
  const m=structuredClone(manifest);
  if(m.version!==1||!['issue','event','attachment','side_attachment'].includes(m.operation)||m.operatorId!==operatorId||![operatorId,m.batchId,m.sessionId,m.conversationId,m.issueId,m.targetActorId].every(uuid)||!m.sourceId||!m.sourceActorId||!m.record||typeof m.record!=='object'||Array.isArray(m.record)||!Number.isFinite(Date.parse(m.expiresAt))||Date.parse(m.expiresAt)<=Date.now())throw new Error('historical_manifest_invalid');
  const expected=createHmac('sha256',secret).update(JSON.stringify(canonical(m))).digest();
  if(!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(expected,Buffer.from(signature,'hex')))throw new Error('historical_manifest_signature_invalid');
  await assertRecoveryPrincipal(tx,accessToken,m.batchId,operatorId,m.sessionId,m.conversationId);
  await assertRecoveryActor(tx,m.batchId,m.sourceActorId,m.targetActorId);
  const actorScope=await tx.query(`SELECT 1 FROM users u WHERE u.id=$1 AND (u.kind='human' OR EXISTS(SELECT 1 FROM historical_author_scope hs WHERE hs.user_id=u.id AND hs.conversation_id=$2))`,[m.targetActorId,m.conversationId]);
  if(!actorScope.rowCount)throw Error('historical_actor_conversation_scope_invalid');
  const access=await tx.query(`SELECT 1 FROM conversations c JOIN workspaces w ON w.id=c.workspace_id AND w.archived_at IS NULL JOIN users u ON u.id=$2 AND u.disabled_at IS NULL
    WHERE c.id=$1 AND c.archived_at IS NULL AND (EXISTS(SELECT 1 FROM organization_memberships om WHERE om.org_id=w.owning_org_id AND om.user_id=$2 AND om.role IN ('owner','admin')) OR EXISTS(SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id=w.id AND wm.user_id=$2 AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at>now()) AND wm.role IN ('lead','admin')))`,[m.conversationId,operatorId]);
  if(!access.rowCount)throw new Error('historical_recovery_forbidden');
  if(!(await tx.query('SELECT 1 FROM users WHERE id=$1',[m.targetActorId])).rowCount)throw new Error('historical_actor_not_found');
  const recordHash=hash(JSON.stringify(canonical(m.record)));
  let scoped;
  if(m.operation==='issue') scoped=await tx.query('SELECT 1 FROM historical_recovery_issue_scope WHERE batch_id=$1 AND source_issue_id=$2 AND target_issue_id=$3 AND record_sha256=$4',[m.batchId,m.sourceId.replace(/^issue:/,''),m.issueId,recordHash]);
  else if(m.operation==='event') scoped=await tx.query('SELECT 1 FROM historical_recovery_event_scope e JOIN historical_recovery_issue_scope i ON i.batch_id=e.batch_id AND i.source_issue_id=e.source_issue_id WHERE e.batch_id=$1 AND e.source_event_id=$2 AND i.target_issue_id=$3 AND e.source_actor_id=$4 AND e.event_sha256=$5',[m.batchId,m.sourceId.replace(/^event:/,''),m.issueId,m.sourceActorId,recordHash]);
  else scoped=await tx.query('SELECT 1 FROM historical_recovery_object_scope o JOIN historical_recovery_issue_scope i ON i.batch_id=o.batch_id AND i.source_issue_id=o.source_issue_id WHERE o.batch_id=$1 AND o.source_attachment_id=$2 AND i.target_issue_id=$3 AND o.source_owner_id=$4 AND o.record_sha256=$5 AND o.object_sha256=$6',[m.batchId,m.sourceId.replace(/^attachment:/,''),m.issueId,m.sourceActorId,recordHash,m.objectSha256]);
  if(!scoped.rowCount)throw Error('historical_record_scope_invalid');
  if(m.operation==='attachment'||m.operation==='side_attachment')consumeHistoricalObject(objectProof,m.record.s3_key,Number(m.record.size_bytes),m.objectSha256??'');
  const context=Object.freeze({}) as HistoricalRecordContext;
  const stable = { ...m, expiresAt: undefined, sessionId: undefined };
  valid.set(context as object,{tx,m,digest:hash(JSON.stringify(canonical(stable)))});return context;
}
export function consumeHistoricalRecord(ctx:HistoricalRecordContext,tx:Tx,operatorId:string,operation:Operation,conversationId:string,issueId:string):Data {
 const d=valid.get(ctx as object);if(!d||d.tx!==tx||d.m.operatorId!==operatorId||d.m.operation!==operation||d.m.conversationId!==conversationId||d.m.issueId!==issueId||Date.parse(d.m.expiresAt)<=Date.now())throw new Error('historical_context_mismatch');valid.delete(ctx as object);return d;
}
const issueCols=['id','workspace_id','conversation_id','origin_message_id','title','status','waiting_on_org_id','owner_id','requested_by','due_date','created_by','created_at','updated_at','status_since','closed_at','parent_issue_id','visibility','visible_org_id','integration_id','external_id','external_meta','topic_id','overdue_posted_for','assignee_ids','fields','review','review_by','review_at','review_requested_by','claimed_by','claimed_until'];
const attachmentCols=['id','conversation_id','owner_id','message_id','position','name','content_type','size_bytes','width','height','s3_key','thumb_key','thumb_type','created_at','deleted_at','issue_id','provenance','signing','duration_ms','waveform','transcript','transcript_language','ai_consent','play_key','play_type','kind'];
function keysFor(row:Record<string,any>,allowed:string[]) {const keys=Object.keys(row);if(!keys.length||keys.some(k=>!allowed.includes(k)))throw new Error('historical_unsupported_columns');return keys;}
const jsonCols=new Set(['fields','external_meta','payload','provenance','signing','waveform','transcript']);
async function insertRecord(tx:Tx,table:'issues'|'attachments',row:Record<string,any>,allowed:string[]) {const keys=keysFor(row,allowed);return tx.query(`INSERT INTO ${table} (${keys.map(k=>'"'+k+'"').join(',')}) VALUES (${keys.map((_,i)=>'$'+(i+1)).join(',')})`,keys.map(k=>row[k]!==null&&jsonCols.has(k)?JSON.stringify(row[k]):row[k]));}
export async function already(tx:Tx,d:Data) {
 await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`historical-record:${d.m.operation}:${d.m.sourceId}`]);
 const r=await tx.query('SELECT signature_digest,target_id,detail FROM historical_record_recovery WHERE operation=$1 AND source_id=$2 AND batch_id=$3 FOR UPDATE',[d.m.operation,d.m.sourceId,d.m.batchId]);
 if(!r.rowCount)return false;
 if(r.rows[0].signature_digest!==d.digest||r.rows[0].target_id!==d.m.issueId)throw new Error('historical_record_conflict');
 const detail=r.rows[0].detail,table=d.m.operation==='event'?'issue_events':d.m.operation==='issue'?'issues':'attachments';
 const id=d.m.operation==='event'?detail.eventId:d.m.record.id;
 const stored=await tx.query(`SELECT to_jsonb(t) row FROM ${table} t WHERE id=$1`,[id]);
 if(!stored.rowCount||!detail.storedDigest||digestComparable(stored.rows[0].row,detail.storedKeys)!==detail.storedDigest)throw new Error('historical_record_reconciliation_required');
 if(d.m.operation==='issue') {
   const archived=await tx.query('SELECT source_values FROM historical_issue_nonoperative_recovery WHERE issue_id=$1',[d.m.issueId]);
   if(detail.archiveDigest ? (!archived.rowCount||hash(JSON.stringify(canonical(archived.rows[0].source_values)))!==detail.archiveDigest) : !!archived.rowCount)throw new Error('historical_record_archive_reconciliation_required');
 }
 return true;
}
function comparable(v:any):any {
 if(Array.isArray(v))return v.map(comparable);
 if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,comparable(x)]));
 if(typeof v==='string'){const m=v.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00(?::?00)?)$/);if(m)return `${m[1]}T${m[2]}.${(m[3]??'').padEnd(6,'0')}Z`;}
 return v;
}
function digestComparable(row:Record<string,any>,keys:string[]){return hash(JSON.stringify(comparable(Object.fromEntries(keys.map(k=>[k,row[k]])))));}
export async function detailFor(tx:Tx,table:'issues'|'issue_events'|'attachments',id:string,keys:string[],extra:Record<string,any>) {
 const r=await tx.query(`SELECT to_jsonb(t) row FROM ${table} t WHERE id=$1`,[id]);
 if(!r.rowCount)throw Error('historical_record_missing');
 return {...extra,storedKeys:keys,storedDigest:digestComparable(r.rows[0].row,keys)};
}
export async function commitLedger(tx:Tx,d:Data,detail:any){await tx.query('INSERT INTO historical_record_recovery(operation,source_id,target_id,signature_digest,detail,batch_id) VALUES($1,$2,$3,$4,$5,$6)',[d.m.operation,d.m.sourceId,d.m.issueId,d.digest,JSON.stringify(detail),d.m.batchId]);await audit(tx,d.m.operatorId,`issue.historical_${d.m.operation}_imported`,{type:'issue',id:d.m.issueId},{batchId:d.m.batchId,sourceIdHash:hash(d.m.sourceId)});}
export async function importHistoricalIssue(tx:Tx,d:Data) {
 const r=structuredClone(d.m.record);if(r.id!==d.m.issueId||r.conversation_id!==d.m.conversationId||r.created_by!==d.m.targetActorId||r.visibility!=='all'||r.status!=='done'||r.origin_message_id||r.parent_issue_id||!r.external_id||!r.integration_id||!r.created_at||!r.updated_at)throw new Error('historical_issue_invalid');
 if(await already(tx,d))return {already:true};
 const target=await tx.query(`SELECT c.workspace_id FROM conversations c JOIN integrations ig ON ig.conversation_id=c.id AND ig.revoked_at IS NULL WHERE c.id=$1 AND ig.id=$2`,[d.m.conversationId,r.integration_id]);
 if(!target.rowCount||target.rows[0].workspace_id!==r.workspace_id)throw new Error('historical_issue_destination_invalid');
 await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`${r.integration_id}:${r.external_id}`]);
 const collision=await tx.query('SELECT 1 FROM issues WHERE id=$1 OR external_id=$2 LIMIT 1',[r.id,r.external_id]);if(collision.rowCount)throw new Error('historical_issue_collision');
 // Archived principals may be visible as authors but must never become
 // operative assignees, claims or review-return targets. Preserve their exact
 // signed values separately for authorized, read-only history presentation.
 const candidates=[...new Set([r.owner_id,r.review_requested_by,r.claimed_by,...(r.assignee_ids??[])].filter(Boolean))];
 const state=await tx.query('SELECT id, disabled_at FROM users WHERE id=ANY($1::uuid[]) FOR SHARE',[candidates]);
 if(state.rowCount!==candidates.length)throw new Error('historical_operational_actor_missing');
 const disabled=new Set(state.rows.filter((x:any)=>x.disabled_at!==null).map((x:any)=>x.id));
 const archived:Record<string,any>={};
 if(r.owner_id && disabled.has(r.owner_id)){archived.owner_id=r.owner_id;r.owner_id=null;}
 if(Array.isArray(r.assignee_ids)&&r.assignee_ids.some((id:string)=>disabled.has(id))){archived.assignee_ids=r.assignee_ids;r.assignee_ids=r.assignee_ids.filter((id:string)=>!disabled.has(id));}
 if(archived.owner_id && !r.owner_id && r.assignee_ids?.length)r.owner_id=r.assignee_ids[0];
 if(r.review_requested_by&&disabled.has(r.review_requested_by)){archived.review_requested_by=r.review_requested_by;r.review_requested_by=null;}
 if(r.claimed_by&&disabled.has(r.claimed_by)){archived.claimed_by=r.claimed_by;archived.claimed_until=r.claimed_until;r.claimed_by=null;r.claimed_until=null;}
 await insertRecord(tx,'issues',r,issueCols);
 if(Object.keys(archived).length)await tx.query('INSERT INTO historical_issue_nonoperative_recovery(issue_id,source_values) VALUES($1,$2)',[r.id,JSON.stringify(archived)]);
 await commitLedger(tx,d,await detailFor(tx,'issues',r.id,Object.keys(r),{id:r.id,archivedFields:Object.keys(archived),archiveDigest:Object.keys(archived).length?hash(JSON.stringify(canonical(archived))):null}));return {already:false};
}
export async function importHistoricalAttachment(tx:Tx,d:Data) {
 const r=d.m.record;if(!uuid(r.id)||r.issue_id!==d.m.issueId||r.conversation_id!==d.m.conversationId||r.owner_id!==d.m.targetActorId||r.message_id||r.deleted_at||r.thumb_key||r.play_key||r.play_type||!r.s3_key?.startsWith('chaggu/recovery/tickets-20261127/')||!/^[a-f0-9]{64}$/.test(d.m.objectSha256??'')||!Number.isSafeInteger(Number(r.size_bytes))||Number(r.size_bytes)<1)throw new Error('historical_attachment_invalid');
 if(await already(tx,d))return {already:true};
 if(!(await tx.query('SELECT 1 FROM issues WHERE id=$1 AND conversation_id=$2',[d.m.issueId,d.m.conversationId])).rowCount)throw new Error('historical_issue_not_found');
 await insertRecord(tx,'attachments',r,attachmentCols);await commitLedger(tx,d,await detailFor(tx,'attachments',r.id,Object.keys(r),{id:r.id,objectSha256:d.m.objectSha256}));return {already:false};
}

export async function importHistoricalSideAttachment(tx:Tx,d:Data) {
 const r=d.m.record;
 if(!uuid(r.id)||!uuid(r.message_id)||r.issue_id||r.owner_id!==d.m.targetActorId||r.deleted_at||r.thumb_key||r.play_key||r.play_type||!r.s3_key?.startsWith('chaggu/recovery/tickets-20261127/')||!/^[a-f0-9]{64}$/.test(d.m.objectSha256??'')||!Number.isSafeInteger(Number(r.size_bytes))||Number(r.size_bytes)<1)throw new Error('historical_side_attachment_invalid');
 if(await already(tx,d))return {already:true};
 const belongs=await tx.query(`SELECT 1 FROM messages msg JOIN conversations c ON c.id=msg.conversation_id WHERE msg.id=$1 AND c.id=$2 AND c.side_issue_id=$3 AND c.parent_conversation_id=$4`,[r.message_id,r.conversation_id,d.m.issueId,d.m.conversationId]);
 if(!belongs.rowCount)throw new Error('historical_side_attachment_destination_invalid');
 await insertRecord(tx,'attachments',r,attachmentCols);await commitLedger(tx,d,await detailFor(tx,'attachments',r.id,Object.keys(r),{id:r.id,objectSha256:d.m.objectSha256}));return {already:false};
}
