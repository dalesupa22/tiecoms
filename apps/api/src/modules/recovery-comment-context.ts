import {getRecoverySecret} from './recovery-secret.ts';
// ISOLATED SOURCE-COPY PROTOTYPE. Not wired to HTTP or deployable until the
// complete recovery design, migration, key management, and tests are reviewed.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { Tx } from '../db.ts';
import { assertRecoveryPrincipal,assertRecoveryActor } from './recovery-principal.ts';

export type HistoricalCommentManifest = {
  version: 1; operatorId: string; sessionId:string; batchId:string; sourceIssueId:string; conversationId: string; issueId: string;
  sourceEventId: string; sourceActorId: string; targetActorId: string;
  createdAt: string; bodySha256: string; eventSha256:string; attachmentIds: string[];
  extra: { author?: string; at?: string }; toClient?: boolean; expiresAt: string;
};
export type HistoricalCommentContext = { readonly __opaque: unique symbol };
type Data = { tx: Tx; operatorId: string; manifest: HistoricalCommentManifest; signatureDigest: string };
const valid = new WeakMap<object, Data>();
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => [k,canonical(v)])) : value;
export function historicalCommentEventDigest(m:HistoricalCommentManifest,body:string) {
  const payload=historicalCommentPayload(m,body);
  return sha(JSON.stringify(canonical({issue_id:m.issueId,actor_id:m.targetActorId,kind:'comment',payload,created_at:m.createdAt})));
}
export function historicalCommentPayload(m:HistoricalCommentManifest,body:string) {return {body,...m.extra,...(m.attachmentIds.length?{attachmentIds:m.attachmentIds}:{}),...(m.toClient!==undefined?{toClient:m.toClient}:{})};}
export function historicalCanonicalJson(value:unknown){return JSON.stringify(canonical(value));}

/** Creates an unforgeable context only for a signed, single-event manifest. */
export async function authorizeHistoricalComment(tx: Tx, operatorId: string, m: HistoricalCommentManifest, signature: string, accessToken:string): Promise<HistoricalCommentContext> {
  const key = getRecoverySecret();
  if (process.env.HISTORICAL_RECOVERY_ENABLED !== 'true' || !key || Buffer.byteLength(key) < 32) throw new Error('historical_recovery_disabled');
  if (m.version !== 1 || m.operatorId !== operatorId || !m.sourceEventId || !m.sourceActorId || !m.targetActorId ||
      !Number.isFinite(Date.parse(m.createdAt)) || !Number.isFinite(Date.parse(m.expiresAt)) || Date.parse(m.expiresAt) <= Date.now() ||
      Date.parse(m.createdAt) > Date.now() || !/^[a-f0-9]{64}$/.test(m.bodySha256) || !/^[a-f0-9]{64}$/.test(m.eventSha256) || !Array.isArray(m.attachmentIds) || (m.toClient !== undefined && typeof m.toClient !== 'boolean')) throw new Error('historical_manifest_invalid');
  const raw = JSON.stringify(canonical(m));
  const expected = createHmac('sha256', key).update(raw).digest();
  if (!/^[a-f0-9]{64}$/.test(signature) || !timingSafeEqual(expected, Buffer.from(signature,'hex'))) throw new Error('historical_manifest_signature_invalid');
  await assertRecoveryPrincipal(tx,accessToken,m.batchId,operatorId,m.sessionId,m.conversationId);
  await assertRecoveryActor(tx,m.batchId,m.sourceActorId,m.targetActorId);
  const actorScope=await tx.query(`SELECT 1 FROM users u WHERE u.id=$1 AND (u.kind='human' OR EXISTS(SELECT 1 FROM historical_author_scope hs WHERE hs.user_id=u.id AND hs.conversation_id=$2))`,[m.targetActorId,m.conversationId]);
  if(!actorScope.rowCount)throw Error('historical_actor_conversation_scope_invalid');
  const source=await tx.query(`SELECT 1 FROM historical_recovery_event_scope e JOIN historical_recovery_issue_scope i ON i.batch_id=e.batch_id AND i.source_issue_id=e.source_issue_id
    WHERE e.batch_id=$1 AND e.source_event_id=$2 AND e.source_issue_id=$3 AND e.source_actor_id=$4 AND e.event_sha256=$5 AND i.target_issue_id=$6`,
    [m.batchId,m.sourceEventId,m.sourceIssueId,m.sourceActorId,m.eventSha256,m.issueId]);
  if(!source.rowCount)throw Error('historical_event_scope_invalid');
  const access = await tx.query(`SELECT 1 FROM conversations c JOIN workspaces w ON w.id=c.workspace_id AND w.archived_at IS NULL
    JOIN users u ON u.id=$2 AND u.disabled_at IS NULL
    WHERE c.id=$1 AND c.archived_at IS NULL AND (
      EXISTS(SELECT 1 FROM organization_memberships om WHERE om.org_id=w.owning_org_id AND om.user_id=$2 AND om.role IN ('owner','admin'))
      OR EXISTS(SELECT 1 FROM workspace_memberships wm WHERE wm.workspace_id=w.id AND wm.user_id=$2 AND wm.revoked_at IS NULL AND (wm.expires_at IS NULL OR wm.expires_at>now()) AND wm.role IN ('lead','admin'))
    )`,[m.conversationId,operatorId]);
  if (!access.rowCount) throw new Error('historical_recovery_forbidden');
  // Signature/session expire; the immutable, scoped event intent remains the
  // same when an authorized operator refreshes credentials and re-signs.
  const {expiresAt:_expiry,sessionId:_session,...stableIntent}=m;
  const context = Object.freeze({}) as HistoricalCommentContext;
  valid.set(context as object,{tx,operatorId,manifest:structuredClone(m),signatureDigest:sha(JSON.stringify(canonical(stableIntent)))});
  return context;
}

/** Check tx/operator/data binding on every call; cannot synthesize context. */
export function consumeHistoricalComment(ctx: HistoricalCommentContext, tx: Tx, operatorId: string, issueId: string, conversationId: string, body: string, extra: {author?: string;at?: string}, attachments?: string[]) {
  const d = valid.get(ctx as object);
  if (!d || d.tx!==tx || d.operatorId!==operatorId || d.manifest.issueId!==issueId || d.manifest.conversationId!==conversationId ||
      d.manifest.bodySha256!==sha(body) || d.manifest.eventSha256!==historicalCommentEventDigest(d.manifest,body) || JSON.stringify(canonical(d.manifest.extra))!==JSON.stringify(canonical(extra)) ||
      JSON.stringify(d.manifest.attachmentIds)!==JSON.stringify(attachments??[]) || Date.parse(d.manifest.expiresAt)<=Date.now()) throw new Error('historical_context_mismatch');
  valid.delete(ctx as object);
  return d;
}
