import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { pool } from '../db.ts';
import type { McpCtx } from './mcp-wa.ts';

// One approved snapshot, never a wildcard. The file is private to the API and bridge and
// re-read per request so removing it also invalidates previously issued cursors.
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const grantSchema = z.object({
  userId: z.string().uuid(), tokenId: z.string().uuid(), accountId: z.string().uuid(),
  groups: z.array(digest).min(1).max(5000), locks: z.array(digest).length(2),
}).strict();

export async function groupGrant(ctx: McpCtx) {
  const file = process.env.MCP_WA_GROUP_READ_FILE;
  if (!file || (ctx.scopes && !ctx.scopes.includes('whatsapp:read'))) return null;
  try {
    const grant = grantSchema.parse(JSON.parse(await readFile(file, 'utf8')));
    if (ctx.userId !== grant.userId || ctx.tokenId !== grant.tokenId || grant.locks[0] === grant.locks[1]
      || (ctx.waAccountIds && !ctx.waAccountIds.includes(grant.accountId))) return null;
    return grant;
  } catch { return null; }
}
type Grant = NonNullable<Awaited<ReturnType<typeof groupGrant>>>;
export const grantParams = (g: Grant) => [g.userId, g.tokenId, g.accountId, g.groups, g.locks];

// A legacy group JID may contain its creator's phone. Return neither that JID
// nor original message IDs, even inside the base64 pagination cursor.
const opaque = (value: string) => `encode(sha256(convert_to(${value},'UTF8')),'hex')`;
export const groupMessageId = opaque("g.jid || '|' || m.id");
export const groupRef = /^[a-f0-9-]{36}\|group_[a-f0-9]{64}$/;

// Never merge this exception into wa_account_visible, ALLOWED or findChat.
// Only groups from the signed-off snapshot, while this exact incident persists.
// Both locks must still be unresolved *direct* exclusions. Any additional
// unresolved lock, missing checkpoint, quarantine or revocation closes the view.
export function limitedGroupsSql(first: number) {
  const user = '$' + first, token = '$' + (first + 1), account = '$' + (first + 2);
  const groups = '$' + (first + 3), locks = '$' + (first + 4);
  const fingerprint = (jid: string) => opaque(`${token}::uuid::text || '|' || ${account}::uuid::text || '|' || ${jid}`);
  return `group_account AS MATERIALIZED (
    SELECT a.id, a.label, a.connected_at, a.lease_owner, a.lease_until,
      a.send_enabled AND (t.scopes IS NULL OR 'whatsapp:send'=ANY(t.scopes)) AS can_send
    FROM wa_accounts a JOIN mcp_tokens t ON t.user_id=a.user_id
    JOIN users u ON u.id=t.user_id
    WHERE a.id=${account}::uuid AND a.user_id=${user}::uuid AND t.id=${token}::uuid AND u.disabled_at IS NULL
      AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at>now())
      AND (t.scopes IS NULL OR 'whatsapp:read'=ANY(t.scopes))
      AND (CASE WHEN t.wa_account_ids IS NULL THEN a.integrations_enabled ELSE a.id=ANY(t.wa_account_ids) END)
      AND a.kind='personal' AND a.status='connected' AND a.removed_at IS NULL
      AND a.lease_owner IS NOT NULL AND a.lease_until>now() AND a.privacy_quarantined_at IS NULL
      AND a.privacy_synced_at>=a.connected_at AND a.privacy_hydrated_at>=a.connected_at
      AND NOT wa_account_visible(a.id)
      AND (SELECT count(*)=2 AND bool_and(l.privacy_only AND NOT l.is_group AND l.jid ~ '^[0-9]+@lid$'
             AND ${fingerprint('l.jid')}=ANY(${locks}::text[]))
           FROM wa_chats l WHERE l.account_id=a.id AND l.wa_locked IS TRUE
             AND (l.jid LIKE '%@lid' OR l.jid LIKE '%@s.whatsapp.net')
             AND NOT EXISTS (SELECT 1 FROM wa_jid_alias x WHERE x.account_id=a.id AND (x.lid=l.jid OR x.pn=l.jid)))
  ), limited_groups AS (
    SELECT a.id AS account_id, a.label AS account_label, c.jid AS raw_group,
      'group_' || ${fingerprint('c.jid')} AS jid,
      regexp_replace(c.name, '[+]?[[:digit:]]([[:space:]()./-]*[[:digit:]]){5,}', '[número]', 'g') AS name,
      c.unread, c.last_message_at
    FROM group_account a JOIN wa_chats c ON c.account_id=a.id
    WHERE c.is_group AND c.jid ~ '^[0-9]+(-[0-9]+)?@g[.]us$'
      AND NOT c.hidden AND NOT c.privacy_only AND c.wa_locked IS NOT TRUE
      AND ${fingerprint('c.jid')}=ANY(${groups}::text[])
      AND NOT EXISTS (SELECT 1 FROM wa_jid_alias x WHERE x.account_id=c.account_id AND x.lid=c.jid)
      AND NOT EXISTS (SELECT 1 FROM wa_jid_alias x WHERE x.account_id=c.account_id AND x.pn=c.jid)
  )`;
}

export async function groupReadAccount(ctx: McpCtx) {
  const grant = await groupGrant(ctx);
  if (!grant) return null;
  const r = await pool.query(`WITH ${limitedGroupsSql(1)} SELECT account_id FROM limited_groups LIMIT 1`, grantParams(grant));
  return r.rows[0]?.account_id ?? null;
}

// Free text may contain WhatsApp mentions or phone numbers pasted by a member.
// Structured contacts, previews, attachments, transcripts and author data never
// enter the restricted projection in the first place.
export const groupText = (value: string) => value.normalize('NFKC')
  .replace(/\p{Cf}/gu, '')
  .replace(/@?\b\d+(?::\d+)?@(?:s\.whatsapp\.net|lid|c\.us)\b/gi, '[contacto]')
  .replace(/@[\p{N}]+/gu, '[mención]')
  .replace(/\+?\p{Nd}(?:[\s()./\-]*\p{Nd}){5,}/gu, '[número]');

type GroupRow = { account_id: string; jid: string; name: string | null; account_label: string; unread: number; last_message_at: Date | null };
type GroupCard = {
  chat: string; name: string; account: string; accountKind: 'personal'; isGroup: true; groupReadOnly: true;
  canReply: false; unread: number; lastMessageAt: string | null; preview?: never; participants?: never;
};
export function groupCard(g: GroupRow): GroupCard {
  return {
    chat: `${g.account_id}|${g.jid}`, name: groupText(g.name || 'Grupo'), account: g.account_label, accountKind: 'personal',
    isGroup: true, groupReadOnly: true, canReply: false, unread: g.unread,
    lastMessageAt: g.last_message_at ? new Date(g.last_message_at).toISOString() : null,
  };
}
