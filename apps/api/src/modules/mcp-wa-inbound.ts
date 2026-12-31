import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { directGrant } from './mcp-wa-verified-direct.ts';

type Direct = NonNullable<Awaited<ReturnType<typeof directGrant>>>;
const snapshot = z.strictObject({
  accountId: z.uuid(), userId: z.uuid(), tokenId: z.uuid(), generation: z.uuid(),
  senders: z.array(z.string().regex(/^[0-9a-f]{64}$/)).min(1).max(5000),
});
export const inboundRef = /^[0-9a-f-]{36}\|inbound_[0-9a-f]{64}$/;

// The sender scope cannot stand in for either of the existing grants. Its
// removal, a new generation or a change of account/token revokes existing refs.
export async function inboundSenders(d: Direct) {
  const path = process.env.MCP_WA_DIRECT_FILE;
  if (!path) return [];
  try {
    const grant = snapshot.parse(JSON.parse(await readFile(path + '.inbound', 'utf8')));
    if (grant.accountId === d.accountId && grant.userId === d.userId &&
        grant.tokenId === d.tokenId && grant.generation === d.generation) return grant.senders;
  } catch { /* optional, fail closed */ }
  return [];
}

// Only original direct-message authors are authoritative here. A PN is a
// storage key after history merges, never proof of who wrote a message.
// This is NOT a phone chat: no phone, user-sent history, media, preview,
// unread count or reply. The send path never includes this CTE.
export function readableSql(first: number, extra = first + 5, shared = false) {
  const token = '$' + (first + 1), locks = '$' + (first + 4), blocked = '$' + extra;
  const senders = '$' + (extra + 2), generation = '$' + (extra + 3);
  const hash = (expr: string) => `encode(sha256(convert_to(${shared ? 'a.proof_token' : token}::uuid::text || '|' || a.id::text || '|' || ${expr}, 'UTF8')), 'hex')`;
  // An unset PN is not an unlocked PN. Its incoming author requires a
  // separate explicit grant tied to that exact state and revision.
  const proof = hash(`'incoming|' || c.jid || '|' || j.lid || '|' || c.wa_lock_revision::text ||
    CASE WHEN c.wa_locked IS FALSE THEN '|clear' WHEN c.wa_locked IS NULL AND c.wa_lock_revision=0 THEN '|unset' END`);
  return `, approved_senders AS MATERIALIZED (
    SELECT a.id AS account_id, a.label AS account_label, c.jid AS pn, j.lid, 'inbound_' ||
      encode(sha256(convert_to(${shared ? `CASE WHEN a.anchored THEN ${generation}::uuid::text || CASE WHEN a.proof_token=${token} THEN '' ELSE '|' || ${token}::text END ELSE ${token}::text END` : generation + '::uuid::text'} || '|' || ${proof}, 'UTF8')), 'hex') AS jid
    FROM group_account a
    JOIN wa_chats c ON c.account_id=a.id
    JOIN wa_jid_alias j ON j.account_id=a.id AND j.pn=c.jid
    WHERE NOT c.is_group AND NOT c.hidden AND NOT c.privacy_only
      AND c.wa_locked IS NOT TRUE AND c.jid ~ '^[1-9][0-9]{6,14}@s[.]whatsapp[.]net$'
      AND j.lid ~ '^[1-9][0-9]{0,19}@lid$'
      AND ${shared ? 'a.dm_ok AND a.anchored AND (' : '('}${proof}=ANY(${senders}::text[]))
      AND NOT (${hash('c.jid')}=ANY(${blocked}::text[]) OR ${hash('j.lid')}=ANY(${locks}::text[]))
      AND NOT EXISTS (SELECT FROM wa_chats twin WHERE twin.account_id=a.id AND twin.jid=j.lid
        AND (twin.hidden OR twin.wa_locked IS NOT FALSE OR twin.is_group OR NOT twin.privacy_only
          OR twin.wa_lock_revision<>c.wa_lock_revision))
      AND NOT EXISTS (SELECT FROM wa_jid_alias j2 WHERE j2.account_id=a.id AND j2.pn=c.jid AND j2.lid<>j.lid)
      AND NOT EXISTS (SELECT FROM wa_chats k WHERE k.account_id=a.id AND k.wa_locked IS TRUE AND NOT k.is_group
        AND k.jid !~ '^[0-9]+@(lid|s[.]whatsapp[.]net)$')
      AND NOT EXISTS (SELECT FROM verified_directs d WHERE d.account_id=a.id AND (d.lid=j.lid OR d.pn=c.jid))
      AND NOT EXISTS (SELECT FROM roster r WHERE r.account_id=a.id AND ((r.lid=j.lid AND r.pn<>c.jid) OR (r.pn=c.jid AND r.lid<>j.lid)))
      AND NOT EXISTS (SELECT FROM wa_messages m WHERE m.account_id=a.id AND m.chat_jid=c.jid
        AND NOT m.from_me AND m.author_jid IS DISTINCT FROM j.lid)
  ), readable_directs AS (
    SELECT d.account_id,d.account_label,d.jid,d.pn,d.lid,d.name,d.unread,d.last_message_at,d.send_enabled,false AS incoming_only
    FROM verified_directs d
    UNION ALL
    SELECT d.account_id,d.account_label,d.jid,d.pn,d.lid,h.author_name,0,h.sent_at,false,true
    FROM approved_senders d JOIN LATERAL (
      SELECT CASE WHEN m.author_name !~* '@(lid|s[.]whatsapp[.]net|g[.]us)|[[:digit:]]([[:space:]()./-]*[[:digit:]]){5,}'
        THEN left(m.author_name,120) END AS author_name, m.sent_at FROM wa_messages m
      WHERE m.account_id=d.account_id AND m.chat_jid=d.pn AND NOT m.from_me AND m.author_jid=d.lid
        AND m.kind='text' AND m.media_state IS DISTINCT FROM 'restricted'
      ORDER BY m.sent_at DESC, m.id DESC LIMIT 1
    ) h ON true
  )`;
}

export function inboundCard(d: {account_id: string; jid: string; name: string | null; account_label: string; last_message_at: Date | null}): {
  chat: string; account: string; accountKind: 'personal'; isGroup: false; incomingOnly: true; canReply: false;
  name: string; lastMessageAt: string | null; unread?: never; preview?: never;
} {
  return { chat: d.account_id + '|' + d.jid, account: d.account_label, accountKind: 'personal' as const,
    isGroup: false, incomingOnly: true, canReply: false, name: d.name || 'WhatsApp',
    lastMessageAt: d.last_message_at?.toISOString() ?? null };
}
