import { pool, type Db } from '../db.ts';
import { notFound } from '../errors.ts';
import { waLeaseQuery } from './wa-lease.ts';
import { connectorScope, verifiedReadEnabled } from './mcp-wa-read-scope.ts';
import { groupMessageId, groupRef } from './mcp-wa-group-read.ts';
import { directRef } from './mcp-wa-verified-direct.ts';
import { inboundRef } from './mcp-wa-inbound.ts';
import { mcpChatNotHidden } from './mcp-wa-visibility.ts';
import type { McpCtx } from './mcp-wa.ts';
import type { MediaInfo } from './wa-media.ts';

type Request = {chat:string; message_id:string};
type Ticket = {chat_jid:string; id:string; ticket:string; media_envelope:Buffer};
type Candidate = Ticket;
type Lookup = {account_id:string;chat_jid:string;id:string;media_state:string;media_info:MediaInfo|null; requested:boolean};
const missing = () => notFound('Adjunto de WhatsApp');

// Resolve one concrete source. Never use a phone, name, storage key, message
// ID alone, or an opaque ID belonging to a different chat or connection.
async function lookup(ctx: McpCtx, ref: Request) {
  if (!verifiedReadEnabled() || (ctx.scopes && !ctx.scopes.includes('whatsapp:read'))) throw missing();
  const [account,jid,...invalid] = ref.chat.split('|');
  if (invalid.length || !account || !jid || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(account)) throw missing();
  const group = groupRef.test(ref.chat);
  const direct = directRef.test(ref.chat) || inboundRef.test(ref.chat);
  let sql: string;
  const args: unknown[] = [account, jid, ref.message_id];
  if (group || direct) {
    const s = await connectorScope(ctx,4,direct);
    if (!s || (direct && !s.direct)) throw missing();
    args.push(...s.params,...s.tail);
    sql = `${s.sql}, eligible AS (
      SELECT m.* FROM ${group ? 'limited_groups' : 'readable_directs'} g
      JOIN wa_messages m ON m.account_id=g.account_id AND m.chat_jid=${group ? 'g.raw_group' : 'g.pn'}
      WHERE g.account_id=$1 AND g.jid=$2 AND ${groupMessageId}=$3
        ${group ? '' : 'AND CASE WHEN g.incoming_only THEN NOT m.from_me AND m.author_jid=g.lid ELSE m.from_me OR m.author_jid IN (g.pn,g.lid) END'}
    )`;
  } else {
    args.push(ctx.userId,ctx.tokenId);
    sql = `allowed AS MATERIALIZED (
      SELECT c.jid,CASE WHEN c.is_group THEN c.jid ELSE COALESCE(j.pn,c.jid) END AS logical
      FROM wa_accounts a JOIN wa_chats c ON c.account_id=a.id
      JOIN mcp_tokens t ON t.user_id=a.user_id JOIN users u ON u.id=t.user_id
      LEFT JOIN wa_jid_alias j ON j.account_id=c.account_id AND j.lid=c.jid
      WHERE a.id=$1 AND a.user_id=$4 AND t.id=$5 AND t.revoked_at IS NULL AND u.disabled_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at>now()) AND (t.scopes IS NULL OR 'whatsapp:read'=ANY(t.scopes))
        AND a.removed_at IS NULL AND a.privacy_quarantined_at IS NULL AND wa_chat_visible(a.id,c.jid)
        AND c.jid NOT LIKE '%@broadcast' AND c.jid NOT LIKE '%@newsletter' AND ${mcpChatNotHidden}
        AND (c.integrations_shared OR CASE WHEN t.wa_account_ids IS NULL THEN a.integrations_enabled ELSE a.id=ANY(t.wa_account_ids) END)
        AND (c.jid=$2 OR j.pn=$2 OR j.pn=(SELECT x.pn FROM wa_jid_alias x WHERE x.account_id=a.id AND x.lid=$2)
             OR c.jid=(SELECT x.pn FROM wa_jid_alias x WHERE x.account_id=a.id AND x.lid=$2))
    ), eligible AS (
      SELECT m.* FROM wa_messages m JOIN allowed r ON r.jid=m.chat_jid
      WHERE m.account_id=$1 AND m.id=$3 AND r.logical=(SELECT logical FROM allowed WHERE jid=$2)
    )`;
  }
  // Duplicate authorized aliases with conflicting payloads must never redirect
  // a download. Prefer a single unambiguous physical source.
  return { sql: `WITH ${sql}, source AS (
    SELECT account_id,chat_jid,id,media_state,media_info,media_envelope FROM eligible
    WHERE kind IN ('audio','video','document','image','sticker') AND (SELECT count(*) FROM eligible)=1
      AND ((media_state='ready' AND media_info IS NOT NULL)
       OR (media_state IN ('pending','failed') AND media_envelope IS NOT NULL))
  )`, args };
}

export async function resolveWaMedia(ctx:McpCtx, ref:Request, request=false, db:Db=pool):Promise<Lookup> {
  const {sql,args} = await lookup(ctx,ref);
  const q = args.length + 1;
  const queue = request ? `, queued AS (
    INSERT INTO mcp_wa_media_requests(account_id,chat_jid,message_id,token_id,chat_ref,message_ref)
    SELECT account_id,chat_jid,id,$${q},$${q+1},$3 FROM source WHERE media_state IN ('pending','failed')
    ON CONFLICT (account_id,chat_jid,message_id) DO UPDATE SET ticket=gen_random_uuid(),requested_at=now(),
      token_id=excluded.token_id,chat_ref=excluded.chat_ref,message_ref=excluded.message_ref
      WHERE mcp_wa_media_requests.requested_at<now()-interval '2 minutes'
    RETURNING account_id
  ), wake AS (SELECT pg_notify('tiecoms_wa',account_id::text) FROM queued)` : '';
  if (request) args.push(ctx.tokenId,ref.chat);
  const row=(await db.query(`${sql}${queue} SELECT account_id,chat_jid,id,media_state,media_info,
    EXISTS (SELECT FROM mcp_wa_media_requests q WHERE q.account_id=source.account_id
      AND q.chat_jid=source.chat_jid AND q.message_id=source.id AND q.requested_at>now()-interval '2 minutes') AS requested
    ${request ? ', (SELECT count(*) FROM wake) AS queued' : ''} FROM source`,args)).rows[0];
  if (!row) throw missing();
  return row;
}

// Only the leased bridge can load the sealed envelope. Look up the requesting
// token by ID, then re-run the SAME live policy inside the use/update statement.
async function useTicket(accountId:string, ticket:string, owner?:string, result?:MediaInfo|null, original?:Ticket) {
  const task=(await pool.query(`SELECT q.*,t.user_id FROM mcp_wa_media_requests q JOIN mcp_tokens t ON t.id=q.token_id
    WHERE q.ticket=$1 AND q.account_id=$2 AND q.requested_at>now()-interval '2 minutes'`,[ticket,accountId])).rows[0];
  if (!task || !verifiedReadEnabled()) return null;
  const {sql,args}=await lookup({tokenId:task.token_id,userId:task.user_id,clientName:'',scopes:null,waAccountIds:null},
    {chat:task.chat_ref,message_id:task.message_ref});
  const p=args.length+1;
  args.push(ticket,task.token_id,original?.media_envelope??null,original?.chat_jid??null,original?.id??null);
  const authorize=`${sql}, selected AS (
    SELECT s.* FROM source s JOIN mcp_wa_media_requests q ON q.account_id=s.account_id
      AND q.chat_jid=s.chat_jid AND q.message_id=s.id
    WHERE q.ticket=$${p} AND q.token_id=$${p+1}
      AND ($${p+2}::bytea IS NULL OR (s.media_envelope=$${p+2} AND s.chat_jid=$${p+3} AND s.id=$${p+4}))
      AND q.requested_at>now()-interval '2 minutes'
      AND s.media_state IN ('pending','failed')
  )`;
  const query = result === undefined
    ? `SELECT chat_jid,id,media_envelope,$${p}::uuid AS ticket FROM selected`
    : `, done AS (
      UPDATE wa_messages m SET media_state=CASE WHEN $${p+5}::jsonb IS NULL THEN 'failed' ELSE 'ready' END,
        media_info=$${p+5}::jsonb FROM selected s
      WHERE m.account_id=s.account_id AND m.chat_jid=s.chat_jid AND m.id=s.id
        AND m.media_state=s.media_state AND m.media_envelope=s.media_envelope RETURNING m.id
    ) DELETE FROM mcp_wa_media_requests WHERE ticket=$${p} AND EXISTS (SELECT FROM done) RETURNING ticket`;
  if (result !== undefined) args.push(result && JSON.stringify(result));
  return (await waLeaseQuery(accountId,owner,authorize+' '+query,args)).rows[0] ?? null;
}

export async function nextRequestedWaMedia(accountId:string,owner?:string):Promise<Candidate|null> {
  if (!verifiedReadEnabled()) return null;
  const job=(await pool.query(`SELECT ticket FROM mcp_wa_media_requests WHERE account_id=$1 ORDER BY requested_at LIMIT 1`,[accountId])).rows[0];
  if (!job) return null;
  const row=await useTicket(accountId,job.ticket,owner);
  if (!row) await waLeaseQuery(accountId,owner,'DELETE FROM mcp_wa_media_requests WHERE account_id=$1 AND ticket=$2',[accountId,job.ticket]);
  return row;
}
export async function checkRequestedWaMedia(accountId:string,row:Ticket,owner?:string) {
  const current=await useTicket(accountId,row.ticket,owner,undefined,row);
  return !!current && current.id===row.id && current.chat_jid===row.chat_jid;
}
export async function finishRequestedWaMedia(accountId:string,row:Ticket,info:MediaInfo|null,owner?:string) {
  return !!await useTicket(accountId,row.ticket,owner,info,row);
}
