import { inboundSenders, readableSql } from './mcp-wa-inbound.ts';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { pool, type Db } from '../db.ts';
import { badRequest, notFound } from '../errors.ts';
import { grantSchema, grantParams, groupGrant, limitedGroupsSql } from './mcp-wa-group-read.ts';
import type { McpCtx } from './mcp-wa.ts';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const scopeSchema = grantSchema.extend({
  generation: z.string().uuid(),
  excludedPhones: z.array(hash).length(2),
  pairs: z.array(hash).min(1).max(5000),
}).strict();
type Scope = z.infer<typeof scopeSchema>;
export const directRef = /^[a-f0-9-]{36}\|direct_[0-9a-f]{64}$/;
export const directQueueRef = /^direct_[0-9a-f]{64}$/;

// Both independently removable authorizations must agree. No implicit access
// for other users, MCP clients, new contacts or a changed set of pending locks.
export async function directGrant(ctx?: McpCtx) {
  const path = process.env.MCP_WA_DIRECT_FILE;
  if (!path) return null;
  try {
    const scope = scopeSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    const base = await groupGrant(ctx ?? {userId:scope.userId, tokenId:scope.tokenId, scopes:null, waAccountIds:null, clientName:''});
    if (!base || scope.userId !== base.userId || scope.tokenId !== base.tokenId || scope.accountId !== base.accountId
        || scope.locks.join() !== base.locks.join() || scope.groups.join() !== base.groups.join()
        || new Set(scope.excludedPhones).size !== scope.excludedPhones.length) return null;
    return scope;
  } catch { return null; }
}

export const directParams = (s: Scope) => [...grantParams(s), s.excludedPhones, s.pairs];

// Append to limitedGroupsSql in the SAME statement. Validate provider evidence
// afresh. Never use a phone/name, one cached alias or a group membership alone.
// Privacy-only LID rows are lock markers, not chats. Never read through them.
export function verifiedSql(first: number, extra = first + 5, shared = false) {
  const token = '$' + (first + 1), blocked = '$' + extra, allowed = '$' + (extra + 1);
  const fingerprint = (subject: string, salt=token) => `encode(sha256(convert_to(${salt}::uuid::text || '|' || a.id::text || '|' || ${subject},'UTF8')),'hex')`;
  const subject = "c.jid || '|' || j.lid || '|' || c.wa_lock_revision::text";
  const pair = fingerprint(subject);
  const salt = shared ? 'a.proof_token' : token;
  return `, roster AS MATERIALIZED (
    SELECT DISTINCT g.account_id, member->>'jid' AS lid, member->>'pn' AS pn
    FROM limited_groups g JOIN group_account a ON a.id=g.account_id
    JOIN wa_chats source ON source.account_id=a.id AND source.jid=g.raw_group
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(source.members)='array' THEN source.members ELSE '[]' END) member
    WHERE ${shared ? 'source.members_verified_at' : 'source.updated_at'}>=a.connected_at AND member->>'jid' LIKE '%@lid' AND member->>'pn' IS NOT NULL
  ), direct_candidates AS MATERIALIZED (
    SELECT a.id AS account_id, a.label AS account_label, a.can_send AS send_enabled, a.lease_owner, a.lease_until,
      c.jid AS pn, j.lid, 'direct_' || ${pair} AS jid, c.name, c.unread, c.last_message_at
    FROM group_account a JOIN wa_chats c ON c.account_id=a.id
    JOIN wa_jid_alias j ON j.account_id=a.id AND j.pn=c.jid
    LEFT JOIN wa_chats twin ON twin.account_id=a.id AND twin.jid=j.lid
    WHERE NOT c.is_group AND c.wa_locked IS FALSE AND NOT c.hidden AND NOT c.privacy_only
      AND c.jid ~ '^[1-9][0-9]{6,14}@s[.]whatsapp[.]net$' AND j.lid ~ '^[1-9][0-9]{0,19}@lid$'
      AND (twin.jid IS NULL OR (NOT twin.is_group AND twin.privacy_only AND NOT twin.hidden
        AND twin.wa_locked IS FALSE AND twin.wa_lock_revision=c.wa_lock_revision))
      AND NOT EXISTS (SELECT 1 FROM wa_jid_alias x WHERE x.account_id=a.id AND x.pn=c.jid AND x.lid<>j.lid)
      AND NOT (${fingerprint('c.jid',salt)}=ANY(${blocked}::text[]))
      AND ${shared ? 'a.dm_ok AND (NOT a.anchored OR ' : '('}${fingerprint(subject,salt)}=ANY(${allowed}::text[]))
  ), verified_directs AS (
    SELECT d.* FROM direct_candidates d
    WHERE EXISTS (SELECT 1 FROM roster r WHERE r.account_id=d.account_id AND r.lid=d.lid AND r.pn=d.pn)
      AND NOT EXISTS (SELECT 1 FROM roster r WHERE r.account_id=d.account_id AND r.lid=d.lid AND r.pn<>d.pn)
      AND NOT EXISTS (SELECT 1 FROM roster r WHERE r.account_id=d.account_id AND r.pn=d.pn AND r.lid<>d.lid)
      AND EXISTS (SELECT 1 FROM wa_messages m WHERE m.account_id=d.account_id AND m.chat_jid=d.pn
        AND NOT m.from_me AND m.author_jid=d.lid AND m.media_state IS DISTINCT FROM 'restricted')
      AND NOT EXISTS (SELECT 1 FROM wa_messages m WHERE m.account_id=d.account_id AND m.chat_jid=d.pn
        AND NOT m.from_me AND (m.author_jid IS NULL OR m.author_jid NOT IN (d.lid,d.pn)))
  )`;
}

const query = () => `WITH ${limitedGroupsSql(1)}${verifiedSql(1)}`;

export async function verifiedCount(ctx: McpCtx) {
  const scope = await directGrant(ctx);
  if (!scope) return null;
  const result = await pool.query(`${query()}${readableSql(1)}
    SELECT count(*)::int n, count(*) FILTER (WHERE incoming_only)::int incoming FROM readable_directs`,
    [...directParams(scope), await inboundSenders(scope), scope.generation]);
  return { accountId: scope.accountId, count: result.rows[0].n as number, incoming: result.rows[0].incoming as number };
}

type DirectRow = {account_id: string; account_label: string; jid: string; name: string | null; pn: string; send_enabled: boolean;
  unread: number; last_message_at: Date | null};
type DirectCard = {
  chat: string; account: string; accountKind: 'personal'; name: string; phone: string; isGroup: false;
  verifiedDirect: true; unread: number; lastMessageAt: string | null; canReply: boolean; preview?: never; participants?: never;
};
export function directCard(d: DirectRow, ctx: McpCtx): DirectCard {
  const phone = '+' + d.pn.split('@')[0];
  return { chat: d.account_id + '|' + d.jid, account: d.account_label, accountKind: 'personal', name: d.name || phone,
    phone, isGroup: false, verifiedDirect: true, unread: d.unread, lastMessageAt: d.last_message_at?.toISOString() ?? null,
    canReply: d.send_enabled && (!ctx.scopes || ctx.scopes.includes('whatsapp:send')) };
}

// A scoped reply is addressed to an opaque capability in the queue. It can
// never be delivered by the ordinary JID path or by a legacy bridge.
export async function scopedReply(db: Db, ctx: McpCtx, dest: {chat: string; account?: string; text: string; idempotencyKey?: string}, duplicate = false) {
  if (!dest.idempotencyKey) throw badRequest('Usa idempotency_key para responder a un chat verificado.');
  const scope = await directGrant(ctx);
  if (!scope || !directRef.test(dest.chat) || !dest.chat.startsWith(scope.accountId + '|')) throw notFound('Chat');
  const params = [...directParams(scope), dest.chat.split('|')[1], dest.account ?? null];
  const target = `${query()}, target AS (
    SELECT * FROM verified_directs WHERE jid=$8 AND send_enabled
      AND ($9::text IS NULL OR lower(account_label)=lower($9) OR account_id::text=$9)
  )`;
  const { rows } = duplicate
    ? await db.query(`${target} SELECT * FROM target`, params)
    : await db.query(`${target}, queued AS (
      INSERT INTO wa_outbox (account_id,user_id,jid,body) SELECT account_id,$1,jid,$10 FROM target RETURNING id
    ) SELECT t.*,q.id FROM target t CROSS JOIN queued q`, [...params, dest.text]);
  const row = rows[0];
  if (!row) throw notFound('Chat');
  const receipt = { to: directCard(row, ctx).name, chat: dest.chat, account: row.account_label as string,
    outboxId: row.id as string, status: 'queued' as const };
  if (!duplicate) {
    const replyHash = proof(scope, row.id, row.jid, dest.text);
    const recorded = await db.query('UPDATE mcp_idempotency SET response=$3 WHERE token_id=$1 AND key=$2 AND response IS NULL',
      [ctx.tokenId, dest.idempotencyKey, JSON.stringify({ ...receipt, replyHash })]);
    if (recorded.rowCount !== 1) throw notFound('Chat');
    await db.query("SELECT pg_notify('tiecoms_wa', $1)", [scope.accountId]);
  }
  return receipt;
}

function proof(scope: Scope, id: string, jid: string, body: string) {
  return createHash('sha256').update(JSON.stringify([scope.generation, scope.userId, scope.tokenId, scope.accountId, id, jid, body])).digest('hex');
}

// API and bridge both check current sharing, scope, proof, lock revisions and
// the exact intended identity. A queued reply cannot outlive a session change.
export async function verifiedDestination(id: string, claim: { accountId: string; jid: string; leaseOwner: string; body: string }) {
  const scope = await directGrant();
  if (!scope || scope.accountId !== claim.accountId || !directQueueRef.test(claim.jid)) throw notFound('Chat');
  const { rows } = await pool.query(`${query()}
    SELECT d.lid,d.pn FROM verified_directs d
    JOIN wa_outbox o ON o.account_id=d.account_id AND o.jid=d.jid
    JOIN wa_accounts a ON a.id=o.account_id
    WHERE o.id=$8 AND o.user_id=$1 AND o.status='sending' AND o.mcp_schedule_id IS NULL AND o.jid=$9
      AND o.body=$10 AND o.attempts=1 AND o.created_at>=a.connected_at AND o.created_at>clock_timestamp()-interval '2 minutes'
      AND d.lease_owner=$11 AND d.lease_until>clock_timestamp() AND d.send_enabled
      AND EXISTS (SELECT 1 FROM mcp_idempotency k WHERE k.token_id=$2 AND k.response->>'outboxId'=o.id::text
        AND k.response->>'replyHash'=$12 AND k.response->>'chat'=d.account_id::text || '|' || d.jid AND k.created_at>now()-interval '24 hours')`,
    [...directParams(scope), id, claim.jid, claim.body, claim.leaseOwner, proof(scope, id, claim.jid, claim.body)]);
  if (rows.length !== 1) throw notFound('Chat');
  return rows[0] as { lid: string; pn: string };
}
