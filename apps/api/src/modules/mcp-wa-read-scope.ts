import { pool } from '../db.ts';
import type { McpCtx } from './mcp-wa.ts';
import { groupGrant, grantParams, limitedGroupsSql } from './mcp-wa-group-read.ts';
import { directGrant, directParams, verifiedSql } from './mcp-wa-verified-direct.ts';
import { inboundSenders, readableSql } from './mcp-wa-inbound.ts';

export const verifiedReadEnabled = () => process.env.MCP_WA_VERIFIED_READ === '1';

// The scope is rebuilt for every request and bridge job. The token being
// authorized always comes from the caller. A previous snapshot supplies only
// exclusions, explicit sender proofs and the pre-existing reply restriction.
export async function connectorScope(ctx: McpCtx, first: number, includeDirect: boolean, extra = first + 5) {
  if (ctx.scopes && !ctx.scopes.includes('whatsapp:read')) return null;
  if (!verifiedReadEnabled()) {
    const direct = includeDirect ? await directGrant(ctx) : null;
    const grant = direct ?? await groupGrant(ctx);
    if (!grant) return null;
    return { sql: limitedGroupsSql(first) + (direct ? verifiedSql(first,extra) + readableSql(first,extra) : ''),
      params: grantParams(grant), tail: direct ? [...directParams(direct).slice(5), await inboundSenders(direct), direct.generation] : [],
      direct: !!direct, accountId: grant.accountId as string | null };
  }
  const file = await directGrant();
  const snapshot = file?.userId === ctx.userId ? file : null;
  // Fail closed for direct messages if this installation has lost a
  // configured exclusion list. Group JIDs remain independent of PN/LID.
  const direct = includeDirect && (!process.env.MCP_WA_DIRECT_FILE || !!file);
  const params = [ctx.userId, ctx.tokenId, snapshot?.accountId ?? null, snapshot?.tokenId ?? null, snapshot?.locks ?? []];
  const tail = direct ? [snapshot?.excludedPhones ?? [], snapshot?.pairs ?? [],
    snapshot ? await inboundSenders(snapshot) : [], snapshot?.generation ?? ctx.tokenId] : [];
  return { sql: sharedGroups(first) + (direct ? verifiedSql(first, extra, true) + readableSql(first, extra, true) : ''),
    params, tail, direct, accountId: null };
}

// Groups use a separate address space. No group depends on guessing which
// contact a locked, unresolved phone/LID belongs to. Reject unknown lock shapes,
// stale checkpoints, quarantines, hidden groups and malformed alias relations.
function sharedGroups(first: number) {
  const [user, token, snapshot, seed, locks] = Array.from({length:5}, (_,i) => '$'+(first+i));
  const key = (expr:string, salt=token) => `encode(sha256(convert_to(${salt}::uuid::text || '|' || a.id::text || '|' || ${expr},'UTF8')),'hex')`;
  return `group_account AS MATERIALIZED (
    SELECT a.id, a.label, a.connected_at, a.lease_owner, a.lease_until,
      a.id IS NOT DISTINCT FROM ${snapshot}::uuid AS anchored,
      CASE WHEN a.id=${snapshot} THEN ${seed}::uuid ELSE t.id END AS proof_token,
      pending.safe_lids AND (a.id IS DISTINCT FROM ${snapshot} OR pending.exact_locks) AS dm_ok,
      coalesce(a.id=${snapshot} AND t.id=${seed} AND pending.exact_locks AND a.send_enabled
        AND (t.scopes IS NULL OR 'whatsapp:send'=ANY(t.scopes)),false) AS can_send
    FROM mcp_tokens t JOIN users u ON u.id=t.user_id JOIN wa_accounts a ON a.user_id=u.id
    CROSS JOIN LATERAL (
      SELECT count(*) AS n, bool_and(NOT l.is_group AND l.jid ~ '^[0-9]+@(lid|s[.]whatsapp[.]net)$') AS valid,
        bool_and(l.privacy_only AND l.jid ~ '^[0-9]+@lid$') AS safe_lids,
        count(*)=cardinality(${locks}::text[]) AND bool_and(${key('l.jid',seed)}=ANY(${locks}::text[])) AS exact_locks
      FROM wa_chats l WHERE l.account_id=a.id AND l.wa_locked IS TRUE
        AND l.jid NOT LIKE '%@g.us'
        AND NOT EXISTS (SELECT FROM wa_jid_alias x WHERE x.account_id=a.id AND (x.lid=l.jid OR x.pn=l.jid))
    ) pending
    WHERE t.id=${token}::uuid AND u.id=${user}::uuid AND u.disabled_at IS NULL
      AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now())
      AND (t.scopes IS NULL OR 'whatsapp:read'=ANY(t.scopes))
      AND (CASE WHEN t.wa_account_ids IS NULL THEN a.integrations_enabled ELSE a.id=ANY(t.wa_account_ids) END)
      AND a.status='connected' AND a.removed_at IS NULL AND a.lease_owner IS NOT NULL AND a.lease_until>now()
      AND a.privacy_quarantined_at IS NULL AND a.privacy_synced_at>=a.connected_at AND a.privacy_hydrated_at>=a.connected_at
      AND NOT wa_account_visible(a.id) AND pending.n>0 AND pending.valid
  ), limited_groups AS MATERIALIZED (
    SELECT a.id AS account_id,a.label AS account_label,c.jid AS raw_group,'group_' || ${key('c.jid')} AS jid,
      regexp_replace(c.name, '[+]?[[:digit:]]([[:space:]()./-]*[[:digit:]]){5,}', '[número]', 'g') AS name,
      c.unread,c.last_message_at
    FROM group_account a JOIN wa_chats c ON c.account_id=a.id
    WHERE c.is_group AND c.jid ~ '^[0-9]+(-[0-9]+)?@g[.]us$'
      AND NOT c.hidden AND NOT c.privacy_only AND c.wa_locked IS NOT TRUE
      AND NOT EXISTS (SELECT FROM wa_jid_alias x WHERE x.account_id=a.id AND (x.lid=c.jid OR x.pn=c.jid))
  )`;
}

export async function partialCounts(ctx: McpCtx) {
  const s = await connectorScope(ctx,1,true);
  if (!s) return new Map();
  const {rows} = await pool.query(`WITH ${s.sql} SELECT a.id,
    EXISTS(SELECT FROM limited_groups g WHERE g.account_id=a.id) AS groups,
    ${s.direct ? `(SELECT count(*)::int FROM readable_directs d WHERE d.account_id=a.id) AS n,
      (SELECT count(*)::int FROM readable_directs d WHERE d.account_id=a.id AND d.incoming_only) AS incoming` : 'NULL AS n,NULL AS incoming'}
    FROM group_account a`, [...s.params,...s.tail]);
  return new Map(rows.map(r=>[r.id,r]));
}
