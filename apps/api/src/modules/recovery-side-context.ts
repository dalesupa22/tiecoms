import {getRecoverySecret} from './recovery-secret.ts';
// ISOLATED SOURCE-COPY PROTOTYPE. No public route; incomplete until integration
// with protected historical-author creation, storage verification and review.
import { createHash,createHmac,timingSafeEqual } from 'node:crypto';
import type { Tx } from '../db.ts';
import {assertRecoveryPrincipal,assertRecoveryActor} from './recovery-principal.ts';
export type HistoricalSideGraph = { record: Record<string,any>; membershipRecords: Record<string,any>[]; messageRecords: Record<string,any>[]; conversationEventRecords: Record<string,any>[]; cursorRecords: Record<string,any>[] };
export type HistoricalSideManifest = { version:1;operatorId:string;sessionId:string;batchId:string;sourceIssueId:string;sourceSideId:string;parentId:string;issueId:string;sideId:string;graphSha256:string;actorBindings:{sourceId:string;targetId:string}[];expiresAt:string };
export type HistoricalSideContext = { readonly __opaque: unique symbol };
type Data={tx:Tx;operatorId:string;manifest:HistoricalSideManifest;graph:HistoricalSideGraph;signatureDigest:string};
const valid=new WeakMap<object,Data>();
const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,canonical(x)])):v;
const digest=(v:any)=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
export async function authorizeHistoricalSide(tx:Tx,operatorId:string,m:HistoricalSideManifest,g:HistoricalSideGraph,signature:string,accessToken:string):Promise<HistoricalSideContext> {
  const key=getRecoverySecret();
  if(process.env.HISTORICAL_RECOVERY_ENABLED!=='true'||!key||Buffer.byteLength(key)<32)throw Error('historical_recovery_disabled');
  if(m.version!==1||m.operatorId!==operatorId||m.graphSha256!==digest(g)||!Number.isFinite(Date.parse(m.expiresAt))||Date.parse(m.expiresAt)<=Date.now())throw Error('historical_side_manifest_invalid');
  const expected=createHmac('sha256',key).update(JSON.stringify(canonical(m))).digest();
  if(!/^[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(expected,Buffer.from(signature,'hex')))throw Error('historical_side_signature_invalid');
  await assertRecoveryPrincipal(tx,accessToken,m.batchId,operatorId,m.sessionId,m.parentId);
  const scoped=await tx.query(`SELECT 1 FROM historical_recovery_side_scope s JOIN historical_recovery_issue_scope i ON i.batch_id=s.batch_id AND i.source_issue_id=s.source_issue_id
    WHERE s.batch_id=$1 AND s.source_side_id=$2 AND s.source_issue_id=$3 AND s.target_side_id=$4 AND s.graph_sha256=$5 AND i.target_issue_id=$6`,
    [m.batchId,m.sourceSideId,m.sourceIssueId,m.sideId,m.graphSha256,m.issueId]);
  if(!scoped.rowCount)throw Error('historical_side_scope_invalid');
  if(!Array.isArray(m.actorBindings)||!m.actorBindings.length||new Set(m.actorBindings.map(x=>x.sourceId)).size!==m.actorBindings.length||new Set(m.actorBindings.map(x=>x.targetId)).size!==m.actorBindings.length)throw Error('historical_side_actor_bindings_invalid');
  for(const b of m.actorBindings)await assertRecoveryActor(tx,m.batchId,b.sourceId,b.targetId);
  const targetIds=new Set(m.actorBindings.map(x=>x.targetId));
  const graphActors=[g.record.created_by,g.record.derived_by,...g.membershipRecords.flatMap(x=>[x.user_id,x.added_by]),...g.messageRecords.map(x=>x.author_id),...g.conversationEventRecords.map(x=>x.payload?.message?.authorId),...g.cursorRecords.map(x=>x.user_id)].filter(Boolean);
  if(graphActors.some(x=>!targetIds.has(x)))throw Error('historical_side_actor_scope_invalid');
  const access=await tx.query(`SELECT 1 FROM conversations c JOIN workspaces w ON w.id=c.workspace_id AND w.archived_at IS NULL
    JOIN users u ON u.id=$2 AND u.disabled_at IS NULL WHERE c.id=$1 AND c.archived_at IS NULL AND (
      EXISTS(SELECT 1 FROM organization_memberships om WHERE om.org_id=w.owning_org_id AND om.user_id=$2 AND om.role IN ('owner','admin'))
      OR EXISTS(SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id=w.id AND wm.user_id=$2 AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at>now()) AND wm.role IN ('lead','admin'))
    )`,[m.parentId,operatorId]);
  if(!access.rowCount)throw Error('historical_recovery_forbidden');
  const {expiresAt:_expiry,sessionId:_session,...stableIntent}=m;
  const context=Object.freeze({}) as HistoricalSideContext;
  valid.set(context as object,{tx,operatorId,manifest:structuredClone(m),graph:structuredClone(g),signatureDigest:digest(stableIntent)});
  return context;
}
export function consumeHistoricalSide(ctx:HistoricalSideContext,tx:Tx,operatorId:string,parentId:string,issueId:string|undefined) {
  const d=valid.get(ctx as object);
  if(!d||d.tx!==tx||d.operatorId!==operatorId||d.manifest.parentId!==parentId||d.manifest.issueId!==issueId||Date.parse(d.manifest.expiresAt)<=Date.now())throw Error('historical_side_context_mismatch');
  valid.delete(ctx as object);return d;
}
