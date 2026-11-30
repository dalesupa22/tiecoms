// ISOLATED PROTOTYPE. Sources and mapping tables must be populated by a
// controlled offline authority; never accept a caller's boolean as evidence.
import {audit,type Tx} from '../db.ts';
import {createHash} from 'node:crypto';
import {verifyAccess} from '../security.ts';

export async function assertRecoveryPrincipal(c:Tx,accessToken:string,batchId:string,operatorId:string,sessionId:string,conversationId:string) {
  // MCP path: sessionId carries the real MCP token ID. Never print/persist
  // the bearer, and bind the pre-approved batch to that exact token.
  if(accessToken.startsWith('chgmcp_') && accessToken.length<=120) {
    const h=createHash('sha256').update(accessToken).digest();
    const m=await c.query(`SELECT b.id,b.conversation_id,c.workspace_id,t.id token_id FROM historical_recovery_batch b
      JOIN mcp_tokens t ON t.id=b.allowed_mcp_token_id AND t.user_id=b.operator_id
      JOIN users u ON u.id=t.user_id AND u.disabled_at IS NULL AND u.kind='human'
      JOIN conversations c ON c.id=b.conversation_id AND c.archived_at IS NULL
      JOIN workspaces w ON w.id=c.workspace_id AND w.archived_at IS NULL
      JOIN organization_memberships om ON om.org_id=w.owning_org_id AND om.user_id=u.id AND om.role='owner'
      WHERE b.id=$1 AND b.operator_id=$2 AND b.conversation_id=$3 AND b.revoked_at IS NULL AND b.expires_at>now() AND b.approved_at<=now()
      AND t.id=$4 AND t.token_hash=$5 AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now())
      AND (t.scopes IS NULL OR 'tasks:write'=ANY(t.scopes)) FOR SHARE OF t,u,b`,[batchId,operatorId,conversationId,sessionId,h]);
    if(!m.rowCount)throw Error('historical_mcp_principal_or_batch_invalid');
    await audit(c,operatorId,'issue.historical_mcp_principal_verified',{type:'conversation',id:conversationId,workspaceId:m.rows[0].workspace_id},{batchId,tokenId:m.rows[0].token_id});
    return;
  }
  const claims=await verifyAccess(accessToken);
  if(claims.sub!==operatorId||claims.sid!==sessionId)throw Error('historical_principal_mismatch');
  const r=await c.query(`SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id AND u.disabled_at IS NULL
    JOIN historical_recovery_batch b ON b.operator_id=u.id
    WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>now()
    AND b.id=$3 AND b.allowed_mcp_token_id IS NULL AND b.conversation_id=$4 AND b.revoked_at IS NULL AND b.expires_at>now() AND b.approved_at<=now()`,[sessionId,operatorId,batchId,conversationId]);
  if(!r.rowCount)throw Error('historical_principal_or_batch_invalid');
}
export async function assertRecoveryActor(c:Tx,batchId:string,sourceActorId:string,targetActorId:string) {
  const r=await c.query(`SELECT 1 FROM historical_recovery_identity_map m JOIN users u ON u.id=m.target_user_id
    WHERE m.batch_id=$1 AND m.source_actor_id=$2 AND m.target_user_id=$3 AND (
      (m.evidence_kind IN ('oidc_subject','documented_human_review') AND u.kind='human' AND u.disabled_at IS NULL)
      OR (m.evidence_kind='historical_shadow' AND u.kind='agent' AND u.disabled_at IS NOT NULL AND EXISTS(SELECT 1 FROM historical_author h WHERE h.user_id=u.id))
    )`,[batchId,sourceActorId,targetActorId]);
  if(!r.rowCount)throw Error('historical_actor_scope_invalid');
}
