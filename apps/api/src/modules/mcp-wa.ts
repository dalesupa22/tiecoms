import { inboundCard, inboundRef } from './mcp-wa-inbound.ts';
import { directCard, directRef, scopedReply } from './mcp-wa-verified-direct.ts';
import { groupCard, groupMessageId, groupRef, groupText } from './mcp-wa-group-read.ts';
import { connectorScope, verifiedReadEnabled } from './mcp-wa-read-scope.ts';
import { attachmentCard } from './mcp-wa-attachment.ts';
import { mcpChatNotHidden } from './mcp-wa-visibility.ts';
/**
 * WhatsApp por el conector MCP (docs/MCP.md, docs/PLAN-MCP-INTEGRACIONES-SEMILLERO.md).
 *
 * Doble llave: un token solo ve los números que la persona eligió para él (mcp_tokens.wa_account_ids) o, si no
 * eligió, los números con «Compartir con integraciones» encendido (wa_accounts.integrations_enabled; el personal
 * viene apagado). Un chat suelto se puede compartir aunque su número esté apagado (wa_chats.integrations_shared).
 * Encima de eso siguen las reglas de siempre: dueño de la cuenta y chats bloqueados en WhatsApp (wa-privacy.ts).
 * La app de la persona no pasa por aquí y sigue igual.
 */
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { enqueueOutbox, pool, tx, type Db } from '../db.ts';
import { ApiError, badRequest, notFound } from '../errors.ts';
import { visibleWaChatSql } from './wa-privacy.ts';
import { WA_KINDS, WA_WEBHOOK_EVENTS } from './mcp-consts.ts';
import { currentMcpContext } from './mcp-authorization.ts';
import { enqueueWaText, phoneLabel, sendToChat, waitForWaSend, whoSql } from './whatsapp.ts';
import { seal, sign, post, unseal, validateOutgoingUrl } from './integration-events.ts';

export interface McpCtx { userId: string; tokenId: string; scopes: string[] | null; waAccountIds: string[] | null; clientName: string }

/** Errores con código estable para las integraciones (13). */
export const waError = (code: string, message: string, status = 400) => new ApiError(status, code, message);

/** Números que este token puede usar (ya filtrados por dueño y cuenta activa). */
export async function allowedAccounts(ctx: McpCtx, db: Db = pool) {
  const { rows } = await db.query(
    `SELECT a.id, a.label, a.kind, a.status, a.send_enabled, a.integrations_enabled, a.phone, wa_account_visible(a.id) AS privacy_ready FROM wa_accounts a
      WHERE a.user_id = $1 AND a.removed_at IS NULL AND (CASE WHEN $2::uuid[] IS NULL THEN a.integrations_enabled ELSE a.id = ANY($2) END)
      ORDER BY a.created_at`,
    [ctx.userId, ctx.waAccountIds],
  );
  return rows as { id: string; label: string; kind: string; status: string; send_enabled: boolean; integrations_enabled: boolean; phone: string | null; privacy_ready: boolean }[];
}

/** Condición SQL de chat permitido para el token. $1 = userId, $2 = wa_account_ids. Alias c (chat) y a (cuenta). */
const ALLOWED = `a.user_id = $1 AND a.removed_at IS NULL AND ${visibleWaChatSql()} AND ${mcpChatNotHidden}
  AND c.jid NOT LIKE '%@broadcast' AND c.jid NOT LIKE '%@newsletter'
  AND (c.integrations_shared OR (CASE WHEN $2::uuid[] IS NULL THEN a.integrations_enabled ELSE a.id = ANY($2) END))`;

const e164 = (pn: string | null | undefined) => { const d = pn?.split('@')[0]; return d && /^\d{6,15}$/.test(d) ? `+${d}` : null; };
export const chatRef = (accountId: string, jid: string) => `${accountId}|${jid}`;

/** Teléfono en E.164 → dígitos (acepta +57 300 123 4567, 573001234567…). */
export function normPhone(raw: string) {
  const d = raw.replace(/[^\d+]/g, '').replace(/^\+/, '');
  if (!/^\d{8,15}$/.test(d)) throw waError('invalid_phone', 'Número inválido: escríbelo con indicativo de país, p. ej. +57 300 123 4567');
  return d;
}

function mapChat(r: any, preview: boolean) {
  return {
    chat: chatRef(r.account_id, r.jid), name: r.name ?? phoneLabel(r.pn) ?? r.jid.split('@')[0], account: r.account_label, accountKind: r.account_kind,
    isGroup: r.is_group, ...(r.is_group ? { participants: r.participants } : { phone: e164(r.pn) }),
    unread: r.unread, aliasCount: Number(r.alias_count ?? 1), lastMessageAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null,
    lastMessageFromMe: r.last_from_me ?? null, lastMessageKind: r.last_kind ?? null,
    canReply: !!r.send_enabled && r.account_status === 'connected',
    ...(r.integrations_shared ? { sharedChat: true } : {}),
    ...(preview ? { preview: r.last_preview } : {}),
  };
}

const chatSelect = () => `SELECT c.account_id, c.jid, CASE WHEN c.is_group THEN c.jid ELSE COALESCE(ct.pn, c.jid) END AS logical_jid, c.is_group, c.participants, c.unread, c.last_message_at, c.last_preview, c.integrations_shared,
    COALESCE(c.name, ct.name) AS name, ct.pn, a.label AS account_label, a.kind AS account_kind, a.status AS account_status, a.send_enabled,
    lm.from_me AS last_from_me, lm.kind AS last_kind,
    CASE WHEN NOT c.is_group THEN identity.username END AS username, identity.username_observed
  FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id
  LEFT JOIN wa_contacts identity ON identity.account_id=c.account_id AND identity.jid=c.jid
  LEFT JOIN LATERAL ${whoSql('c.account_id', 'c.jid')} ct ON true
  LEFT JOIN LATERAL (SELECT m.from_me, m.kind FROM wa_messages m WHERE m.account_id = c.account_id AND m.chat_jid = c.jid ORDER BY m.sent_at DESC, m.id DESC LIMIT 1) lm ON true`;

/** Group only already-authorized rows. Sharing one alias never grants access to its siblings. */
const logicalChatsCte = (extra = '') => `allowed_chats AS (${chatSelect()} WHERE ${ALLOWED} ${extra}),
  logical_chats AS (
    SELECT account_id, logical_jid,
      (array_agg(jid ORDER BY (jid = logical_jid) DESC, last_message_at DESC NULLS LAST, jid))[1] AS jid,
      bool_or(is_group) AS is_group, max(participants) AS participants,
      max(unread) AS unread, max(last_message_at) AS last_message_at,
      (array_agg(last_preview ORDER BY last_message_at DESC NULLS LAST, jid))[1] AS last_preview,
      (array_agg(last_from_me ORDER BY last_message_at DESC NULLS LAST, jid))[1] AS last_from_me,
      (array_agg(last_kind ORDER BY last_message_at DESC NULLS LAST, jid))[1] AS last_kind,
      bool_or(integrations_shared) AS integrations_shared,
      (array_agg(name ORDER BY name IS NULL, (jid = logical_jid) DESC, last_message_at DESC NULLS LAST, jid))[1] AS name,
      array_agg(DISTINCT name) FILTER (WHERE name IS NOT NULL) AS names,
      CASE WHEN count(DISTINCT username)=1 THEN max(username) END AS username,
      bool_or(username_observed OR username IS NOT NULL) IS TRUE AS username_observed,
      max(pn) AS pn, max(account_label) AS account_label, max(account_kind) AS account_kind,
      max(account_status) AS account_status, bool_or(send_enabled) AS send_enabled, count(*)::int AS alias_count
    FROM allowed_chats GROUP BY account_id, logical_jid
  )`;

const isoDate = z.string().datetime({ offset: true });
const encCursor = (at: string | null, jid: string, account: string) => Buffer.from(JSON.stringify([at, jid, account])).toString('base64url');
const decCursor = (raw: string) => {
  try {
    const values = z.tuple([isoDate.nullable(), z.string().min(1).max(300)]).rest(z.string().uuid()).parse(JSON.parse(Buffer.from(raw, 'base64url').toString()));
    if (values.length > 3) throw new Error('cursor');
    return { at: values[0], jid: values[1], account: values[2] ?? null };
  } catch { throw badRequest('cursor inválido'); }
};

/** One contact per account; unrelated accounts and groups remain separate. */
export async function listChats(ctx: McpCtx, q: { query?: string; unreadOnly?: boolean; since?: string; groups?: boolean; limit: number; cursor?: string; includePreview?: boolean }, includeLimitedGroups = false) {
  if (includeLimitedGroups && verifiedReadEnabled()) ctx = await currentMcpContext(pool,ctx.userId,ctx.tokenId,'whatsapp:read',false);
  const cur = q.cursor ? decCursor(q.cursor) : null;
  const grant = includeLimitedGroups ? await connectorScope(ctx,11,q.groups !== true) : null;
  const direct = grant?.direct;
  // Apply sorting, filters and pagination once across the two disjoint sets.
  // Username is a search hint on an already authorized address, never a join key for permissions.
  const search = q.query?.trim() || null;
  const normal = `SELECT l.*, false AS limited, false AS incoming_only FROM logical_chats l`;
  const source = grant ? `, ${grant.sql}, page_source AS (
    SELECT account_id,jid,name,names,account_label,unread,last_message_at,is_group,participants,pn,
      account_kind,account_status,send_enabled,integrations_shared,alias_count,last_preview,last_from_me,last_kind,limited,incoming_only,username,username_observed
      FROM (${normal}) regular
    UNION ALL
    SELECT account_id,jid,name,ARRAY[name],account_label,unread,last_message_at,true,NULL,NULL,
      (SELECT kind FROM wa_accounts WHERE id=limited_groups.account_id),'connected',false,false,1,NULL,NULL,NULL,true,false,NULL,false
      FROM limited_groups
    ${direct ? `UNION ALL
    SELECT d.account_id,d.jid,coalesce(d.name,'@'||k.username),ARRAY[d.name],d.account_label,d.unread,d.last_message_at,
      false,NULL,CASE WHEN d.incoming_only THEN NULL ELSE d.pn END,
      (SELECT kind FROM wa_accounts WHERE id=d.account_id),'connected',d.send_enabled,false,1,NULL,NULL,NULL,true,d.incoming_only,k.username,k.username_observed
      FROM readable_directs d LEFT JOIN wa_contacts k ON k.account_id=d.account_id AND k.jid=d.lid` : ''}
  )` : `, page_source AS (${normal})`;
  const { rows } = await pool.query(
    `WITH ${logicalChatsCte()}${source}
      SELECT c.*, to_char(c.last_message_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM page_source c
      WHERE ($3::text IS NULL OR CASE WHEN left($3,1)='@' THEN
          c.username=substr(lower($3),2) OR (c.username IS NULL AND c.username_observed IS NOT TRUE AND NOT c.is_group AND EXISTS
            (SELECT FROM unnest(c.names) n WHERE lower(regexp_replace(btrim(n),'^@',''))=substr(lower($3),2)))
        ELSE EXISTS (SELECT FROM unnest(c.names) n WHERE strpos(lower(n),lower($3))>0)
          OR strpos(c.username,lower($3))>0 OR strpos(c.pn,$3)>0 END)
        AND (NOT $4 OR c.unread > 0) AND ($5::timestamptz IS NULL OR c.last_message_at >= $5) AND ($6::boolean IS NULL OR c.is_group = $6)
        AND ($8::text IS NULL OR CASE WHEN $9::uuid IS NULL
          THEN (COALESCE(c.last_message_at, '-infinity'), c.jid) < (COALESCE($7::timestamptz, '-infinity'), $8)
          ELSE (COALESCE(c.last_message_at, '-infinity'), c.jid, c.account_id) < (COALESCE($7::timestamptz, '-infinity'), $8, $9::uuid) END)
      ORDER BY c.last_message_at DESC NULLS LAST, c.jid DESC, c.account_id DESC LIMIT $10`,
    [ctx.userId, ctx.waAccountIds, search, !!q.unreadOnly, q.since ?? null, q.groups ?? null,
      cur?.at ?? null, cur?.jid ?? null, cur?.account ?? null, q.limit + 1, ...(grant ? [...grant.params,...grant.tail] : [])],
  );
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  return { chats: page.map((r) => {
    const card = r.limited ? { ...(r.is_group ? groupCard(r) : r.incoming_only ? inboundCard(r) : directCard(r, ctx)), accountKind: r.account_kind } : mapChat(r, !!q.includePreview);
    if (r.username) return { ...card, username: '@' + r.username };
    return search?.startsWith('@') ? { ...card, nameMatchOnly: true } : card;
  }), hasMore: more,
    ...(more && last ? { nextCursor: encCursor(last.cursor_at, last.jid, last.account_id) } : {}) };
}

/** Explicit references must themselves be allowed; names collapse authorized aliases first. */
export async function findChat(ctx: McpCtx, ref: string, db: Db = pool) {
  if (ref.trim().startsWith('@') || inboundRef.test(ref.trim())) throw notFound('Chat');
  const bar = ref.indexOf('|');
  if (bar > 0) {
    // Una referencia vieja por LID sigue sirviendo después de unir el chat con el del número (103_wa_lid_merge.sql).
    const { rows } = await db.query(`WITH ${logicalChatsCte()},
      wanted AS (SELECT $4::text AS jid UNION SELECT al.pn FROM wa_jid_alias al WHERE al.account_id::text = $3 AND al.lid = $4
        AND NOT EXISTS (SELECT 1 FROM wa_chats original WHERE original.account_id=al.account_id AND original.jid=al.lid))
      SELECT l.*, CASE WHEN EXISTS (SELECT 1 FROM allowed_chats WHERE account_id::text = $3 AND jid = $4) THEN $4::text ELSE l.jid END AS jid
        FROM logical_chats l WHERE l.account_id::text = $3 AND l.logical_jid IN
        (SELECT logical_jid FROM allowed_chats WHERE account_id::text = $3 AND jid IN (SELECT jid FROM wanted))
      LIMIT 1`,
    [ctx.userId, ctx.waAccountIds, ref.slice(0, bar), ref.slice(bar + 1)]);
    if (!rows[0]) throw waError('not_found', 'Ese chat no existe o no está compartido con esta integración', 404);
    return rows[0];
  }
  const { rows } = await db.query(`WITH ${logicalChatsCte()}
    SELECT * FROM logical_chats WHERE EXISTS (SELECT 1 FROM unnest(names) n WHERE strpos(lower(n),lower($3))>0)
    ORDER BY last_message_at DESC NULLS LAST, account_id, jid LIMIT 20`, [ctx.userId, ctx.waAccountIds, ref.trim()]);
  const exact = rows.filter((r) => (r.names ?? []).some((name: string) => name.toLowerCase() === ref.trim().toLowerCase()));
  const hits = exact.length ? exact : rows;
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw waError('not_found', 'No encontré ese chat de WhatsApp entre los compartidos con esta integración', 404);
  throw badRequest(`Hay ${hits.length} chats con ese nombre; usa el valor chat: ${hits.slice(0, 8).map((r) => `${r.name} (${r.account_label}) = ${chatRef(r.account_id, r.jid)}`).join('; ')}`);
}

const HISTORY_CURSOR_PREFIX = 'wa1.';
const HistoryCursor = z.object({
  v: z.literal(1), account: z.string().uuid(), contact: z.string().min(1).max(300),
  direction: z.enum(['before', 'since']), at: isoDate, id: z.string().min(1).max(1000),
  kinds: z.array(z.enum(WA_KINDS)).max(10), opposite: isoDate.nullable(),
}).strict();
type HistoryCursorValue = z.infer<typeof HistoryCursor>;
const encodeHistoryCursor = (value: HistoryCursorValue) => HISTORY_CURSOR_PREFIX + Buffer.from(JSON.stringify(value)).toString('base64url');
function parseBoundary(raw: string | undefined): string | HistoryCursorValue | null {
  if (raw === undefined) return null;
  if (raw.startsWith(HISTORY_CURSOR_PREFIX)) {
    try {
      const data = raw.slice(HISTORY_CURSOR_PREFIX.length);
      if (raw.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(data)) throw new Error('cursor');
      return HistoryCursor.parse(JSON.parse(Buffer.from(data, 'base64url').toString('utf8')));
    } catch { throw badRequest('Cursor de historial inválido; usa nextCursor sin modificarlo'); }
  }
  if (!isoDate.safeParse(raw).success) throw badRequest('since/before debe ser una fecha ISO o el cursor devuelto por read_whatsapp');
  return raw;
}

/** ISO bounds stay compatible; cursor bounds preserve timestamp ties and the opposite ISO limit. */
function historyPage(c: any, q: { since?: string; before?: string; kinds?: string[] }) {
  const since = parseBoundary(q.since), before = parseBoundary(q.before);
  const cursor = typeof since === 'object' && since ? since : typeof before === 'object' && before ? before : null;
  const requestedKinds = q.kinds ? [...new Set(q.kinds)].sort() : null;
  if (cursor) {
    const fromSince = typeof since === 'object' && since !== null;
    const opposite = fromSince ? before : since;
    if ((opposite !== null && typeof opposite !== 'string') || cursor.direction !== (fromSince ? 'since' : 'before')
      || cursor.account !== c.account_id || cursor.contact !== c.logical_jid
      || (requestedKinds && JSON.stringify(requestedKinds) !== JSON.stringify(cursor.kinds))
      || (opposite !== null && opposite !== cursor.opposite)) throw badRequest('El cursor no corresponde a este chat, dirección o filtros');
    return { ascending: fromSince, sinceAt: fromSince ? cursor.at : cursor.opposite, sinceId: fromSince ? cursor.id : null,
      beforeAt: fromSince ? cursor.opposite : cursor.at, beforeId: fromSince ? null : cursor.id, kinds: cursor.kinds,
      opposite: cursor.opposite };
  }
  return { ascending: since !== null, sinceAt: since as string | null, sinceId: null, beforeAt: before as string | null,
    beforeId: null, kinds: requestedKinds ?? [], opposite: (since !== null ? before : since) as string | null };
}

type WaDestination = { chat?: string; phone?: string; account?: string };

/** Resolve only contacts already shared for reading. Never call the send path that creates new chats. */
async function readTarget(ctx: McpCtx, a: WaDestination) {
  if (!!a.chat === !!a.phone) throw badRequest('Indica exactamente uno de chat o phone');
  const selector = a.account;
  const accountMatches = (id: string, label: string) => !selector || id === selector || label.toLowerCase() === selector.toLowerCase();
  const explicitId = a.chat?.includes('|') ? a.chat.split('|')[0] : undefined;
  if (selector || explicitId || a.phone) {
    const accounts = (await allowedAccounts(ctx)).filter(x => accountMatches(x.id, x.label) && (!explicitId || x.id === explicitId));
    if (selector && accounts.length > 1) throw badRequest('Indica el identificador exacto de la cuenta de WhatsApp');
    if (accounts.length === 1 && accounts[0]!.status === 'connected' && !accounts[0]!.privacy_ready) {
      throw waError('privacy_syncing', 'La cuenta tiene verificación pendiente. Consulta list_whatsapp_chats y usa la referencia chat exacta en read_whatsapp para los chats disponibles.', 409);
    }
  }
  if (a.phone) {
    const rows = await contactsByPhone(ctx, normPhone(a.phone), pool);
    const matches = rows.filter(r => accountMatches(r.account_id, r.account_label));
    if (matches.length > 1) throw badRequest('Ese teléfono aparece en varias cuentas. Indica account.');
    if (!matches.length) throw notFound('Chat');
    return matches[0];
  }
  const chat = await findChat(ctx, a.chat!);
  if (!accountMatches(chat.account_id, chat.account_label)) throw notFound('Chat');
  return chat;
}

type ReadOptions = { limit: number; since?: string; before?: string; cursor?: string; kinds?: string[] };

function pageFor(c: { account_id: string; logical_jid: string }, q: ReadOptions) {
  if (q.cursor !== undefined) {
    const cursor = parseBoundary(q.cursor);
    if (!cursor || typeof cursor === 'string' || q.since !== undefined || q.before !== undefined) {
      throw badRequest('Usa cursor: nextCursor sin combinarlo con since/before');
    }
    q = { ...q, [cursor.direction]: q.cursor };
  }
  return historyPage(c, q);
}

function historyCursors(c: { account_id: string; logical_jid: string }, pageState: ReturnType<typeof historyPage>,
  ordered: { id: string; cursor_at: string }[], more: boolean) {
  const edge = pageState.ascending ? ordered.at(-1) : ordered[0];
  const next = edge ? encodeHistoryCursor({ v: 1, account: c.account_id, contact: c.logical_jid, direction: pageState.ascending ? 'since' : 'before',
    at: edge.cursor_at, id: edge.id, kinds: pageState.kinds as HistoryCursorValue['kinds'], opposite: pageState.opposite }) : null;
  // Keep ISO outputs for clients whose cached schemas still require date-time inputs.
  const cursors: { nextSince?: string; nextBefore?: string; nextCursor?: string } = more && next && edge
    ? { nextCursor: next, ...(pageState.ascending ? { nextSince: edge.cursor_at } : { nextBefore: edge.cursor_at }) } : {};
  return cursors;
}

/** Only read_whatsapp understands the opaque references from list_whatsapp_chats. */
export async function readFromConnector(ctx: McpCtx, ref: WaDestination, q: ReadOptions) {
  if (verifiedReadEnabled()) ctx = await currentMcpContext(pool,ctx.userId,ctx.tokenId,'whatsapp:read',false);
  if (verifiedReadEnabled() && !ref.phone && ref.chat && !ref.chat.includes('|') && !ref.chat.trim().startsWith('@')) {
    const name = ref.chat.trim();
    const found = await listChats(ctx,{query:name,limit:20},true);
    const selector=ref.account?.toLowerCase();
    const exact = found.chats.filter(x => x.name?.trim().toLowerCase()===name.toLowerCase()
      && (!selector || x.account.toLowerCase()===selector || x.chat.split('|')[0]===selector));
    if (exact.some(x=>'groupReadOnly' in x && x.groupReadOnly)) {
      if (exact.length!==1 || found.hasMore) throw badRequest('Hay varias coincidencias. Usa la referencia chat de list_whatsapp_chats.');
      ref={...ref,chat:exact[0]!.chat};
    }
  }
  if (!ref.phone && ref.chat?.trim().startsWith('@')) {
    const username = ref.chat.trim();
    if (!/^@[A-Za-z0-9._]{1,35}$/.test(username)) throw notFound('Chat');
    const found = await listChats(ctx, { query: username, groups: false, limit: 20 }, true);
    const account = ref.account?.toLowerCase();
    const matches = found.chats.filter(c => 'username' in c && c.username === username.toLowerCase()
      && (!account || c.chat.split('|')[0] === account || c.account.toLowerCase() === account));
    if (found.hasMore || matches.length > 1) throw badRequest('Hay varias coincidencias. Indica la referencia exacta del chat.');
    if (matches.length !== 1) throw notFound('Chat');
    // Re-check the selected opaque reference and its current grants, never resolve as a destination.
    ref = { ...ref, chat: matches[0]!.chat };
  }
  if (!ref.chat || (!groupRef.test(ref.chat) && !directRef.test(ref.chat) && !inboundRef.test(ref.chat))) return readChat(ctx, ref, q);
  if (ref.phone) throw badRequest('Indica exactamente uno de chat o phone');
  const isDirect = directRef.test(ref.chat) || inboundRef.test(ref.chat);
  const grant = await connectorScope(ctx,1,isDirect,14);
  if (!grant || (isDirect && !grant.direct) || (grant.accountId && !ref.chat.startsWith(grant.accountId + '|'))) throw notFound('Chat');
  const direct = isDirect;
  const c = { account_id: ref.chat.split('|')[0]!, logical_jid: ref.chat.split('|')[1]! };
  const files = verifiedReadEnabled();
  const state = pageFor(c, q);
  const order = state.ascending ? 'ASC' : 'DESC';
  // Reauthorize on every page, in the statement that reads the messages.
  // An empty chat yields one null message. Revocation yields no row.
  const { rows } = await pool.query(
    `WITH ${grant.sql}
     SELECT ${direct ? 'g.pn,g.send_enabled,g.incoming_only,' : ''}g.account_id,g.account_label,g.jid,g.name,g.unread,g.last_message_at,h.*,
       (SELECT kind FROM wa_accounts WHERE id=g.account_id) AS account_kind,
       to_char(h.sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
     FROM ${direct ? 'readable_directs' : 'limited_groups'} g LEFT JOIN LATERAL (
       SELECT ${groupMessageId} AS id,m.sent_at,m.kind,m.from_me,CASE WHEN m.kind='text' THEN m.body END AS body
         ${files ? `,m.media_state, m.media_envelope IS NOT NULL AS has_envelope,
           m.media_info->>'name' AS file_name,m.media_info->>'contentType' AS file_type,m.media_info->>'sizeBytes' AS file_size` : ''}
       FROM wa_messages m WHERE m.account_id=g.account_id AND m.chat_jid=${direct ? `g.pn
         AND (m.kind='text' ${files ? `OR m.kind IN ('document','image','audio','video','sticker')` : ''}) AND m.media_state IS DISTINCT FROM 'restricted'
         AND CASE WHEN g.incoming_only THEN NOT m.from_me AND m.author_jid=g.lid
           ELSE m.from_me OR m.author_jid IN (g.pn,g.lid) END` : 'g.raw_group'}
         AND ($7::timestamptz IS NULL OR CASE WHEN $8::text IS NULL THEN m.sent_at>$7 ELSE (m.sent_at,${groupMessageId})>($7::timestamptz,$8) END)
         AND ($9::timestamptz IS NULL OR CASE WHEN $10::text IS NULL THEN m.sent_at<$9 ELSE (m.sent_at,${groupMessageId})<($9::timestamptz,$10) END)
         AND ($11::text[] IS NULL OR m.kind=ANY($11))
       ORDER BY m.sent_at ${order}, id ${order} LIMIT $12
     ) h ON true
     WHERE g.account_id::text || '|' || g.jid=$6 AND ($13::text IS NULL OR g.account_id::text=$13 OR lower(g.account_label)=lower($13))
     ORDER BY h.sent_at ${order},h.id ${order}`,
    [...grant.params, ref.chat, state.sinceAt, state.sinceId, state.beforeAt, state.beforeId,
      state.kinds.length ? state.kinds : null, q.limit + 1, ref.account ?? null, ...grant.tail],
  );
  if (!rows[0]) throw notFound('Chat');
  const more = rows.length > q.limit;
  const page = rows[0].id ? rows.slice(0, q.limit) : [];
  const ordered = state.ascending ? page : page.reverse();
  const messages = ordered.map(m => ({
    id: m.id, at: new Date(m.sent_at).toISOString(), fromMe: m.from_me, kind: m.kind,
    text: m.kind === 'text' ? (direct ? m.body : groupText(m.body)) :
      (files && attachmentCard(m,ref.chat!).attachment ? '[archivo disponible en attachment]' : '[contenido multimedia omitido]'),
    ...(files ? attachmentCard(m,ref.chat!) : {}),
  }));
  const card = direct ? (rows[0].incoming_only ? inboundCard(rows[0]) : directCard(rows[0], ctx)) : groupCard(rows[0]);
  return { chat: { ...card, accountKind: rows[0].account_kind }, messages, hasMore: more, ...historyCursors(c, state, ordered, more) };
}

/** Authorized PN/LID history, de-duplicated before filtering/pagination. */
export async function readChat(ctx: McpCtx, ref: string | WaDestination, q: ReadOptions) {
  const c = await readTarget(ctx, typeof ref === 'string' ? { chat: ref } : ref);
  const pageState = pageFor(c, q);
  const order = pageState.ascending ? 'ASC' : 'DESC';
  const { rows } = await pool.query(
    `WITH ${logicalChatsCte('AND c.account_id = $3::uuid AND (CASE WHEN c.is_group THEN c.jid ELSE COALESCE(ct.pn, c.jid) END) = $4')}, unique_messages AS (
       SELECT DISTINCT ON (m.id) m.* FROM wa_messages m JOIN allowed_chats ac ON ac.account_id = m.account_id AND ac.jid = m.chat_jid
       WHERE m.account_id = $3::uuid AND ac.logical_jid = $4 AND wa_chat_visible(m.account_id, m.chat_jid)
       ORDER BY m.id, m.sent_at DESC, m.chat_jid
     )
     SELECT m.*, w.name AS who_name, w.pn AS who_pn,
       to_char(m.sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
     FROM unique_messages m LEFT JOIN LATERAL ${whoSql('m.account_id', 'm.author_jid')} w ON NOT m.from_me
     WHERE ($5::timestamptz IS NULL OR CASE WHEN $6::text IS NULL THEN m.sent_at > $5 ELSE (m.sent_at, m.id) > ($5::timestamptz, $6) END)
       AND ($7::timestamptz IS NULL OR CASE WHEN $8::text IS NULL THEN m.sent_at < $7 ELSE (m.sent_at, m.id) < ($7::timestamptz, $8) END)
       AND ($9::text[] IS NULL OR m.kind = ANY($9))
     ORDER BY m.sent_at ${order}, m.id ${order} LIMIT $10`,
    [ctx.userId, ctx.waAccountIds, c.account_id, c.logical_jid, pageState.sinceAt, pageState.sinceId,
      pageState.beforeAt, pageState.beforeId, pageState.kinds.length ? pageState.kinds : null, q.limit + 1],
  );
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const ordered = pageState.ascending ? page : page.reverse();
  const pending = new Map<string, string[]>();
  for (const m of ordered) if (m.kind === 'audio' && m.media_info?.kind === 'voice' && !m.transcript) {
    const ids = pending.get(m.chat_jid) ?? []; ids.push(m.id); pending.set(m.chat_jid, ids);
  }
  for (const [jid, ids] of pending) await queueTranscriptions(c.account_id, jid, ids);
  const messages = ordered.map((m) => {
    const t = m.transcript as { status?: string; text?: string; summary?: string } | null;
    const transcribed = t?.status === 'done' && t.text;
    return {
      id: m.id, at: new Date(m.sent_at).toISOString(), fromMe: m.from_me, kind: m.kind,
      text: transcribed ? `🎤 (transcrito) ${t!.text}` : m.body,
      ...(verifiedReadEnabled() ? attachmentCard(m,chatRef(c.account_id,c.jid)) : {}),
      ...(m.from_me ? { sender: 'Tú' } : { sender: m.author_name ?? m.who_name ?? phoneLabel(m.who_pn) ?? 'Contacto', senderPhone: e164(m.who_pn), senderPushName: m.author_name ?? null }),
      ...(m.kind === 'audio' && (m.media_info?.kind === 'voice' || t) ? { transcript: transcribed ? t!.text : null, transcriptStatus: t?.status ?? (m.media_info ? 'pending' : 'unavailable'), ...(t?.summary ? { summary: t.summary } : {}) } : {}),
    };
  });
  return { chat: mapChat(c, false), messages, hasMore: more, ...historyCursors(c, pageState, ordered, more) };
}

/** One authorized logical contact per account, even if WhatsApp uses several LIDs. */
async function contactsByPhone(ctx: McpCtx, digits: string, db: Db) {
  const pn = `${digits}@s.whatsapp.net`;
  // Acota antes de agregar los mensajes y alias de todos los contactos de la cuenta.
  const byPhone = `AND (c.jid=$3 OR EXISTS (SELECT 1 FROM wa_jid_alias j WHERE j.account_id=c.account_id AND j.lid=c.jid AND j.pn=$3))`;
  const { rows } = await db.query(`WITH ${logicalChatsCte(byPhone)}
    SELECT c.*, (SELECT k.push_name FROM wa_contacts k WHERE k.account_id = c.account_id AND k.jid = $3) AS push_name
    FROM logical_chats c WHERE NOT c.is_group AND c.logical_jid = $3
    ORDER BY c.last_message_at DESC NULLS LAST, c.account_id`, [ctx.userId, ctx.waAccountIds, pn]);
  return rows;
}

export async function findByPhone(ctx: McpCtx, raw: string, db: Db = pool) {
  const d = normPhone(raw);
  const rows = await contactsByPhone(ctx, d, db);
  return { phone: `+${d}`, chats: rows.map((r) => ({ ...mapChat(r, false), pushName: r.push_name ?? null })) };
}

/** 9. Grupo: asunto, descripción y participantes (con teléfono cuando se conoce). */
export async function groupInfo(ctx: McpCtx, ref: string) {
  const c = await findChat(ctx, ref);
  if (!c.is_group) throw badRequest('Ese chat no es un grupo');
  const g = (await pool.query('SELECT description, members FROM wa_chats WHERE account_id = $1 AND jid = $2', [c.account_id, c.jid])).rows[0];
  const members = (g?.members ?? []) as { jid: string; pn?: string | null; admin?: string | null }[];
  let people: any[] = [];
  if (members.length) {
    const { rows } = await pool.query(
      `SELECT m.jid, w.name, w.pn, (SELECT push_name FROM wa_contacts k WHERE k.account_id = $1 AND (k.jid = m.jid OR k.jid = w.pn) AND push_name IS NOT NULL ORDER BY (k.jid = m.jid) DESC LIMIT 1) AS push_name
         FROM unnest($2::text[]) AS m(jid) LEFT JOIN LATERAL ${whoSql('$1::uuid', 'm.jid')} w ON true`,
      [c.account_id, members.map((m) => m.jid)],
    );
    people = rows.map((r) => {
      const meta = members.find((m) => m.jid === r.jid);
      return { name: r.name ?? r.push_name ?? phoneLabel(r.pn ?? meta?.pn) ?? null, pushName: r.push_name ?? null, phone: e164(r.pn ?? meta?.pn), admin: !!meta?.admin };
    });
  } else {
    // Sin metadatos todavía (el puente los trae al reconectar): quienes han escrito en el grupo.
    const { rows } = await pool.query(
      `SELECT DISTINCT ON (m.author_jid) m.author_jid, m.author_name, w.name, w.pn FROM wa_messages m
         LEFT JOIN LATERAL ${whoSql('m.account_id', 'm.author_jid')} w ON true
        WHERE m.account_id = $1 AND m.chat_jid = $2 AND NOT m.from_me AND m.author_jid IS NOT NULL ORDER BY m.author_jid, m.sent_at DESC`,
      [c.account_id, c.jid],
    );
    people = rows.map((r) => ({ name: r.name ?? r.author_name ?? phoneLabel(r.pn), pushName: r.author_name ?? null, phone: e164(r.pn), admin: null }));
  }
  return { chat: chatRef(c.account_id, c.jid), subject: c.name, description: g?.description ?? null, participants: c.participants, members: people, membersSource: members.length ? 'whatsapp' : 'authors' };
}

/** 11. Buscar en el texto (y las transcripciones) de los chats permitidos. */
export async function search(ctx: McpCtx, q: { query: string; since?: string; limit: number }) {
  const { rows } = await pool.query(
    // Primero se filtra por fecha y texto y solo después se quitan duplicados de alias: antes se deduplicaba todo el
    // historial (con m.*) y la consulta pasaba del statement_timeout en cuentas grandes (incidente 11/12-oct-2026).
    `WITH ${logicalChatsCte()}, matches AS (
       SELECT m.account_id, m.chat_jid, m.id, m.from_me, m.kind, m.body, m.sent_at, m.transcript->>'text' AS transcript, ac.logical_jid
       FROM wa_messages m JOIN allowed_chats ac ON ac.account_id = m.account_id AND ac.jid = m.chat_jid
       WHERE ($4::timestamptz IS NULL OR m.sent_at >= $4)
         AND (tiecoms_fold(m.body) LIKE '%' || tiecoms_fold($3) || '%' OR tiecoms_fold(COALESCE(m.transcript->>'text', '')) LIKE '%' || tiecoms_fold($3) || '%')
         AND wa_chat_visible(m.account_id, m.chat_jid)
     ), unique_messages AS (
       SELECT DISTINCT ON (account_id, logical_jid, id) * FROM matches
       ORDER BY account_id, logical_jid, id, sent_at DESC, chat_jid
     )
     SELECT m.account_id, c.jid AS chat_jid, m.id, m.from_me, m.kind, m.body, m.sent_at, m.transcript, c.name, c.pn
     FROM unique_messages m JOIN logical_chats c ON c.account_id = m.account_id AND c.logical_jid = m.logical_jid
     ORDER BY m.sent_at DESC, m.id DESC, m.account_id, c.jid LIMIT $5`,
    [ctx.userId, ctx.waAccountIds, q.query, q.since ?? null, q.limit],
  );
  return {
    results: rows.map((r) => {
      const text = r.transcript && !String(r.body).toLowerCase().includes(q.query.toLowerCase()) ? `🎤 (transcrito) ${r.transcript}` : r.body;
      const i = text.toLowerCase().indexOf(q.query.toLowerCase());
      return { chat: chatRef(r.account_id, r.chat_jid), name: r.name ?? phoneLabel(r.pn), messageId: r.id, at: new Date(r.sent_at).toISOString(), fromMe: r.from_me, kind: r.kind,
        snippet: i < 0 ? text.slice(0, 200) : `${i > 60 ? '…' : ''}${text.slice(Math.max(0, i - 60), i + q.query.length + 100)}` };
    }),
  };
}

function checkSendAccount(account: { id: string; label: string; send_enabled: boolean; status: string; privacy_ready: boolean }) {
  if (!account.send_enabled) throw waError('send_disabled', `El número «${account.label}» está en solo lectura. Activa «Responder desde chaggu» en WhatsApp.`, 403);
  if (account.status !== 'connected') throw waError('not_connected', `El número «${account.label}» no está conectado ahora mismo`, 409);
  if (!account.privacy_ready) throw new ApiError(409, 'privacy_syncing', 'WhatsApp está sincronizando la privacidad de esta cuenta. No se encoló el mensaje. Reintenta con los mismos datos y la misma idempotency_key.', { accountId: account.id });
}

export async function target(ctx: McpCtx, a: WaDestination, db: Db = pool, direct = false) {
  if (a.chat && (inboundRef.test(a.chat.trim()) || a.chat.trim().startsWith('@'))) throw notFound('Chat');
  const accounts = await allowedAccounts(ctx, db);
  const usable = accounts.filter((x) => !a.account || x.id === a.account || x.label.toLowerCase() === a.account.toLowerCase());
  if (direct && usable.length > 1 && (a.account || a.phone)) throw badRequest('Indica el identificador exacto de la cuenta de WhatsApp de origen');
  const ref = a.chat;
  if (ref) {
    // Solo exponer el estado de una cuenta que ya es visible para este token.
    const explicit = accounts.find(x => ref.startsWith(x.id + '|')) ?? (a.account && usable.length === 1 ? usable[0] : null);
    if (direct && explicit) checkSendAccount(explicit);
    const c = await findChat(ctx, ref, db);
    if (a.account && a.account !== c.account_id && a.account.toLowerCase() !== String(c.account_label).toLowerCase()) throw badRequest('account no corresponde al chat indicado');
    return { accountId: c.account_id as string, jid: c.jid as string, label: (c.name ?? phoneLabel(c.pn) ?? c.jid) as string, account: accounts.find((x) => x.id === c.account_id) ?? (await accountRow(ctx.userId, c.account_id, db)) };
  }
  if (!a.phone) throw badRequest('Indica chat o phone');
  const digits = normPhone(a.phone);
  if (direct && usable.length === 1) checkSendAccount(usable[0]!);
  const found = await findByPhone(ctx, digits, db);
  const matches = found.chats.filter((c) => usable.some((x) => c.chat.startsWith(`${x.id}|`)));
  if (matches.length > 1) throw badRequest('Ese teléfono aparece en varias cuentas; indica el account exacto');
  const existing = matches[0];
  if (existing) { const [accountId, jid] = existing.chat.split('|') as [string, string]; return { accountId, jid, label: existing.name, account: usable.find((x) => x.id === accountId)! }; }
  if (!usable.length) throw waError('integrations_disabled', 'Ningún número de WhatsApp está compartido con esta integración. Actívalo en chaggu › WhatsApp o en Tú › Conector para IAs.', 403);
  const sendable = usable.filter((x) => x.send_enabled && x.status === 'connected');
  const acc = a.account || usable.length === 1 ? usable[0]! : sendable.length === 1 ? sendable[0]! : null;
  if (!acc) throw badRequest(`Tienes varios números; indica account: ${usable.map((x) => x.label).join(', ')}`);
  const jid = `${digits}@s.whatsapp.net`;
  // Chat nuevo, sin nombre: el puente lo completa cuando WhatsApp responda. No pisa uno existente.
  await db.query(`INSERT INTO wa_chats (account_id, jid, is_group, category) VALUES ($1, $2, false, 'clientes') ON CONFLICT (account_id, jid) DO NOTHING`, [acc.id, jid]);
  return { accountId: acc.id, jid, label: `+${digits}`, account: acc };
}

async function accountRow(userId: string, id: string, db: Db = pool) {
  return (await db.query('SELECT id, label, kind, status, send_enabled, integrations_enabled, phone, wa_account_visible(id) AS privacy_ready FROM wa_accounts WHERE id = $1 AND user_id = $2', [id, userId])).rows[0];
}

async function requireMcpDestination(db: Db, ctx: McpCtx, t: { accountId: string; jid: string }) {
  const allowed = await db.query(`SELECT 1 FROM wa_chats c JOIN wa_accounts a ON c.account_id=a.id
    WHERE a.id=$3 AND c.jid=$4 AND ${ALLOWED} FOR SHARE OF a,c`, [ctx.userId, ctx.waAccountIds, t.accountId, t.jid]);
  if (!allowed.rowCount) throw notFound('Chat');
}

type DirectSend = WaDestination & { text: string; idempotencyKey?: string };
type WaReceipt = {
  to: string; chat: string; account: string; outboxId: string;
  status: 'queued' | 'sent' | 'failed'; messageId?: string; error?: string; duplicate?: boolean;
};

/** La reserva de la llave, el posible chat nuevo y la salida se confirman juntos.
 * Mantener el formato anterior de llave y huella permite reintentar tras una actualización. */
async function queueDirect(ctx: McpCtx, a: DirectSend, fingerprint: Buffer): Promise<WaReceipt> {
  return tx(async db => {
    const live = await currentMcpContext(db, ctx.userId, ctx.tokenId, 'whatsapp:send');
    const key = a.idempotencyKey;
    if (key) {
      await db.query("DELETE FROM mcp_idempotency WHERE token_id=$1 AND key=$2 AND created_at < now() - interval '24 hours'", [ctx.tokenId, key]);
      const inserted = await db.query('INSERT INTO mcp_idempotency (token_id,key,request) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING key', [ctx.tokenId, key, fingerprint]);
      if (!inserted.rowCount) {
        const prev = (await db.query('SELECT request,response FROM mcp_idempotency WHERE token_id=$1 AND key=$2', [ctx.tokenId, key])).rows[0];
        if (prev && !fingerprint.equals(prev.request)) throw waError('idempotency_mismatch', 'Esa idempotency_key ya se usó con otro destino o texto', 409);
        if (!prev?.response) throw waError('in_progress', 'Ese envío ya está en curso. Reintenta con la misma idempotency_key.', 409);
        const { replyHash: _internal, ...receipt } = prev.response as WaReceipt & { replyHash?: string };
        // Una llave repetida solo consulta el recibo. Nunca vuelve a crear el chat.
        try {
          if (directRef.test(receipt.chat)) await scopedReply(db, live, { ...a, chat: receipt.chat }, true);
          else await findChat(live, receipt.chat, db);
        } catch (err) {
          if (!(err instanceof ApiError) || err.code !== 'not_found') throw err;
          throw waError('receipt_unavailable', 'Ya se registró este envío. El recibo no está disponible. No reenvíes el mensaje.', 409);
        }
        return { ...receipt, duplicate: true };
      }
    }
    if (a.chat && directRef.test(a.chat)) {
      return scopedReply(db, live, { ...a, chat: a.chat });
    }
    const t = await target(live, a, db, true);
    checkSendAccount(t.account);
    await requireMcpDestination(db, live, t);
    const outboxId = await enqueueWaText(db, live.userId, t.accountId, t.jid, a.text);
    const receipt: WaReceipt = { to: t.label, chat: chatRef(t.accountId, t.jid), account: t.account.label, outboxId, status: 'queued' };
    if (key) await db.query('UPDATE mcp_idempotency SET response=$3 WHERE token_id=$1 AND key=$2', [live.tokenId, key, JSON.stringify(receipt)]);
    return receipt;
  });
}

export async function send(ctx: McpCtx, a: DirectSend): Promise<WaReceipt> {
  if (!!a.chat === !!a.phone) throw badRequest('Indica exactamente uno de chat o phone');
  const fingerprint = createHash('sha256').update(JSON.stringify([a.chat ?? null, a.phone ?? null, a.account ?? null, a.text])).digest();
  // Esperas fuera de la transacción. Solo se reintenta antes de encolar y ante sincronización de la cuenta.
  const delays = [300, 700, 1500, 2000];
  let receipt: WaReceipt;
  let attemptArgs = a;
  for (let attempt = 0; ; attempt++) {
    try {
      receipt = await queueDirect(ctx, attemptArgs, fingerprint);
      break;
    } catch (err) {
      if (!(err instanceof ApiError) || err.code !== 'privacy_syncing' || attempt >= delays.length) throw err;
      // Una edición de permisos o de etiquetas no puede cambiar la cuenta durante la espera.
      const account = (err.details as { accountId?: string } | undefined)?.accountId;
      if (!account) throw err;
      attemptArgs = { ...a, account };
      await new Promise(resolve => setTimeout(resolve, delays[attempt]));
    }
  }
  if (receipt.status !== 'queued') return receipt;
  // El puente ya puede enviar. Ante un fallo de la consulta conservamos el recibo confirmado.
  const result = await waitForWaSend(receipt.outboxId, receipt.duplicate ? [0] : [100, 200, 400, 800]).catch(() => null);
  if (!result || result.status === 'queued') return receipt;
  return { ...receipt, status: result.status, ...(result.messageId ? { messageId: result.messageId } : {}), ...(result.error ? { error: result.error } : {}) };
}

// ---------- 12. Borradores ----------

export async function createDraft(ctx: McpCtx, a: { chat?: string; phone?: string; account?: string; text: string; source?: string; externalRef?: string }) {
  return tx(async (c) => {
    const live = await currentMcpContext(c, ctx.userId, ctx.tokenId, 'whatsapp:draft');
    const t = await target(live, a, c);
    await requireMcpDestination(c, live, t);
    const { rows } = await c.query(
      `INSERT INTO wa_drafts (user_id, token_id, account_id, jid, to_label, body, source, external_ref) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, created_at`,
      [ctx.userId, ctx.tokenId, t.accountId, t.jid, t.label, a.text, a.source ?? ctx.clientName, a.externalRef ?? null],
    );
    await enqueueOutbox(c, 'account.event', { userIds: [ctx.userId], event: { type: 'wa.drafts' } });
    // Un aviso agrupado por persona cada pocos minutos, no uno por borrador.
    await c.query("INSERT INTO jobs (kind, payload, dedupe_key, run_at) VALUES ('push.wa_drafts', $1, $2, now() + interval '20 seconds') ON CONFLICT (dedupe_key) DO NOTHING",
      [JSON.stringify({ userId: ctx.userId }), `wa-drafts:${ctx.userId}:${Math.floor(Date.now() / 300_000)}`]);
    return { draft: rows[0].id, to: t.label, chat: chatRef(t.accountId, t.jid), status: 'pending', note: 'La persona lo verá en chaggu › WhatsApp › Por enviar y decidirá Enviar, Editar o Descartar.' };
  });
}

export async function listDrafts(userId: string, opts: { tokenId?: string; status?: string } = {}) {
  const { rows } = await pool.query(
    `SELECT d.*, a.label AS account_label, t.client_name, t.name AS token_name FROM wa_drafts d JOIN wa_accounts a ON a.id = d.account_id
       LEFT JOIN mcp_tokens t ON t.id = d.token_id
      WHERE d.user_id = $1 AND ($2::uuid IS NULL OR d.token_id = $2) AND ($3::text IS NULL OR d.status = $3)
        AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM wa_chats c WHERE c.account_id=d.account_id AND c.jid=d.jid
          AND wa_chat_visible(c.account_id,c.jid) AND ${mcpChatNotHidden}
          AND (c.integrations_shared OR CASE WHEN t.wa_account_ids IS NULL THEN a.integrations_enabled ELSE a.id=ANY(t.wa_account_ids) END)))
      ORDER BY d.created_at DESC LIMIT 200`,
    [userId, opts.tokenId ?? null, opts.status ?? null],
  );
  return rows.map((d) => ({
    id: d.id, chat: chatRef(d.account_id, d.jid), to: d.to_label, account: d.account_label, text: d.body, source: d.source ?? d.client_name ?? d.token_name,
    externalRef: d.external_ref, status: d.status, error: d.error, createdAt: new Date(d.created_at).toISOString(), decidedAt: d.decided_at ? new Date(d.decided_at).toISOString() : null,
  }));
}

/** La persona (o la integración que lo creó, si sigue pendiente) lo descarta. */
export async function discardDraft(userId: string, id: string, tokenId?: string) {
  const { rows } = await pool.query(
    `UPDATE wa_drafts SET status = 'discarded', decided_at = now() WHERE id = $1 AND user_id = $2 AND status = 'pending' AND ($3::uuid IS NULL OR token_id = $3) RETURNING *`,
    [id, userId, tokenId ?? null],
  );
  if (!rows[0]) throw notFound('Borrador pendiente');
  await draftEvent(rows[0], 'whatsapp.draft.discarded');
  return { ok: true };
}

/** Enviar (opcionalmente editado). Solo la persona, desde la app: es su aprobación. */
export async function sendDraft(userId: string, id: string, body?: string) {
  const { rows } = await pool.query(
    `UPDATE wa_drafts SET status = 'sending', body = COALESCE($3, body) WHERE id = $1 AND user_id = $2 AND status = 'pending' RETURNING *`,
    [id, userId, body?.trim() || null],
  );
  const d = rows[0];
  if (!d) throw notFound('Borrador pendiente');
  try {
    const visible = await pool.query(`SELECT 1 FROM wa_chats c WHERE c.account_id=$1 AND c.jid=$2 AND ${mcpChatNotHidden}`, [d.account_id, d.jid]);
    if (!visible.rowCount) throw notFound('Chat');
    const r = await sendToChat(userId, d.account_id, d.jid, d.body);
    const status = r.status === 'failed' ? 'failed' : 'sent';
    await pool.query('UPDATE wa_drafts SET status = $2, error = $3, decided_at = now() WHERE id = $1', [id, status, r.error ?? null]);
    if (status === 'sent') await draftEvent({ ...d, status }, 'whatsapp.draft.sent');
    return { status: r.status, ...(r.error ? { error: r.error } : {}) };
  } catch (e: any) {
    await pool.query("UPDATE wa_drafts SET status = 'pending' WHERE id = $1 AND status = 'sending'", [id]);
    throw e;
  }
}

// ---------- 10. Avisos al instante ----------

export const WEBHOOK_EVENTS = WA_WEBHOOK_EVENTS;

export async function setWebhook(ctx: McpCtx, a: { url: string; events?: string[]; chats: string[] }) {
  validateOutgoingUrl(a.url);
  const events = (a.events?.length ? a.events : [...WEBHOOK_EVENTS]).filter((e) => (WEBHOOK_EVENTS as readonly string[]).includes(e));
  // Solo chats permitidos para este token: un chat no compartido no se puede escuchar.
  const chats: string[] = [];
  for (const ref of a.chats) { const c = await findChat(ctx, ref); chats.push(chatRef(c.account_id, c.jid)); }
  const secret = `whsec_${randomUUID().replace(/-/g, '')}`;
  await pool.query('UPDATE mcp_webhooks SET revoked_at = now() WHERE token_id = $1 AND revoked_at IS NULL', [ctx.tokenId]);
  const { rows } = await pool.query('INSERT INTO mcp_webhooks (token_id, user_id, url, secret, events, chats) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
    [ctx.tokenId, ctx.userId, a.url, seal(secret), events, [...new Set(chats)]]);
  return { webhook: rows[0].id, url: a.url, events, chats: [...new Set(chats)], secret, signature: 'x-chaggu-signature: t=<unix>,v1=<hex hmac-sha256 de "t.cuerpo"> con el secret' };
}

export async function getWebhook(ctx: McpCtx) {
  const r = (await pool.query('SELECT id, url, events, chats, created_at FROM mcp_webhooks WHERE token_id = $1 AND revoked_at IS NULL', [ctx.tokenId])).rows[0];
  return r ? { webhook: r.id, url: r.url, events: r.events, chats: r.chats, createdAt: new Date(r.created_at).toISOString() } : { webhook: null };
}

export async function deleteWebhook(ctx: McpCtx) {
  await pool.query('UPDATE mcp_webhooks SET revoked_at = now() WHERE token_id = $1 AND revoked_at IS NULL', [ctx.tokenId]);
  return { ok: true };
}

/**
 * Encola avisos de mensajes nuevos de WhatsApp (lo llama el puente después de guardarlos). Solo webhooks cuyo token
 * sigue vivo, que pidieron ese evento, que listan el chat y que todavía tienen permiso sobre ese número o chat.
 */
export async function queueWaWebhooks(accountId: string, msgs: { chat: string; id: string; fromMe: boolean; kind: string; body: string; sentAt: Date; authorName?: string | null }[]) {
  if (!msgs.length) return;
  const refs = [...new Set(msgs.map((m) => chatRef(accountId, m.chat)))];
  const { rows: hooks } = await pool.query(
    `SELECT h.id, h.events, h.chats FROM mcp_webhooks h JOIN mcp_tokens t ON t.id = h.token_id JOIN wa_accounts a ON a.user_id = h.user_id AND a.id = $1
      WHERE h.revoked_at IS NULL AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now()) AND a.removed_at IS NULL
        AND (t.scopes IS NULL OR 'whatsapp:read' = ANY(t.scopes)) AND h.chats && $2::text[]`,
    [accountId, refs],
  );
  for (const h of hooks) {
    for (const m of msgs) {
      const ref = chatRef(accountId, m.chat);
      const type = m.fromMe ? 'whatsapp.message.sent' : 'whatsapp.message.received';
      if (!h.chats.includes(ref) || !h.events.includes(type)) continue;
      const visible = await pool.query(`SELECT 1 FROM wa_chats c WHERE c.account_id=$1 AND c.jid=$2
        AND wa_chat_visible(c.account_id,c.jid) AND ${mcpChatNotHidden}`, [accountId, m.chat]);
      if (!visible.rowCount) continue;
      await queueDelivery(h.id, type, { chat: ref, message: { id: m.id, at: m.sentAt.toISOString(), fromMe: m.fromMe, kind: m.kind, text: m.body, ...(m.fromMe ? {} : { sender: m.authorName ?? null }) } }, accountId, m.chat);
    }
  }
}

async function queueDelivery(webhookId: string, type: string, data: object, accountId?: string, jid?: string) {
  const id = randomUUID();
  // El permiso se vuelve a revisar al entregar (el chat pudo dejar de estar compartido).
  const payload = { id, type, createdAt: new Date().toISOString(), data, ...(accountId ? { scope: { accountId, jid } } : {}) };
  await pool.query('INSERT INTO mcp_webhook_deliveries (id, webhook_id, event_type, payload) VALUES ($1,$2,$3,$4)', [id, webhookId, type, JSON.stringify(payload)]);
  await pool.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('mcp.webhook', $1, 8)", [JSON.stringify({ deliveryId: id })]);
}

async function draftEvent(d: any, type: 'whatsapp.draft.sent' | 'whatsapp.draft.discarded') {
  if (!d.token_id) return;
  const { rows } = await pool.query('SELECT id, events FROM mcp_webhooks WHERE token_id = $1 AND revoked_at IS NULL', [d.token_id]);
  for (const h of rows) if (h.events.includes(type)) await queueDelivery(h.id, type, { draft: d.id, externalRef: d.external_ref, chat: chatRef(d.account_id, d.jid), text: d.body, at: new Date().toISOString() });
}

/** Job del worker; lanza para reintentar con backoff. */
export async function deliverWebhook(deliveryId: string) {
  const { rows } = await pool.query(
    `SELECT d.*, h.url, h.secret, h.revoked_at, h.user_id, h.chats, t.wa_account_ids, t.revoked_at AS token_revoked FROM mcp_webhook_deliveries d
       JOIN mcp_webhooks h ON h.id = d.webhook_id JOIN mcp_tokens t ON t.id = h.token_id WHERE d.id = $1`,
    [deliveryId],
  );
  const d = rows[0];
  if (!d || d.delivered_at || d.revoked_at || d.token_revoked) return;
  const scope = d.payload.scope as { accountId: string; jid: string } | undefined;
  if (scope) {
    const ok = await pool.query(`SELECT 1 FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id WHERE ${ALLOWED} AND c.account_id = $3 AND c.jid = $4`,
      [d.user_id, d.wa_account_ids, scope.accountId, scope.jid]);
    if (!ok.rowCount) return;
  }
  const { scope: _s, ...event } = d.payload;
  const body = JSON.stringify(event);
  let status = 0; let error: string | null = null;
  try {
    const r = await post(new URL(d.url), body, { 'x-chaggu-event': d.event_type, 'x-chaggu-delivery': d.id, 'x-chaggu-signature': sign(unseal(d.secret), body) });
    status = r.status;
    if (status < 200 || status >= 300) error = `HTTP ${status}`;
  } catch { error = 'No se pudo entregar al destino'; }
  await pool.query('UPDATE mcp_webhook_deliveries SET attempts = attempts + 1, last_status = $2, last_error = $3, delivered_at = CASE WHEN $3::text IS NULL THEN now() END WHERE id = $1', [d.id, status || null, error]);
  if (error) throw new Error(`Webhook MCP ${d.id}: ${error}`);
}

// ---------- 6. Transcripción de notas de voz ----------

export async function queueTranscriptions(accountId: string, jid: string, ids: string[]) {
  const { rows } = await pool.query(
    `UPDATE wa_messages SET transcript = '{"status":"pending"}' WHERE account_id = $1 AND chat_jid = $2 AND id = ANY($3) AND transcript IS NULL
       AND kind = 'audio' AND media_state = 'ready' AND media_info->>'kind' = 'voice' RETURNING id`,
    [accountId, jid, ids],
  );
  for (const r of rows) await pool.query("INSERT INTO jobs (kind, payload, max_attempts) VALUES ('wa.transcribe', $1, 2)", [JSON.stringify({ accountId, jid, id: r.id })]);
  return rows.length;
}

/** Notas de voz listas en números/chats compartidos con integraciones: se transcriben solas (lo llama el worker). */
export async function queueSharedVoiceNotes(limit = 20) {
  const { rows } = await pool.query(
    `SELECT m.account_id, m.chat_jid, m.id FROM wa_messages m JOIN wa_chats c ON c.account_id = m.account_id AND c.jid = m.chat_jid
       JOIN wa_accounts a ON a.id = m.account_id
      WHERE m.kind = 'audio' AND m.media_state = 'ready' AND m.media_info->>'kind' = 'voice' AND m.transcript IS NULL
        AND m.sent_at > now() - interval '3 days' AND a.removed_at IS NULL AND (a.integrations_enabled OR c.integrations_shared)
        AND (SELECT count(*) FROM wa_messages x WHERE x.account_id = m.account_id AND x.transcript IS NOT NULL AND x.sent_at > now() - interval '1 day') < $2
      ORDER BY m.sent_at DESC LIMIT $1`,
    [limit, Number(process.env.WA_TRANSCRIBE_DAILY_MAX ?? 300)],
  );
  let n = 0;
  for (const r of rows) n += await queueTranscriptions(r.account_id, r.chat_jid, [r.id]);
  return n;
}

export async function transcribeWaVoice(p: { accountId: string; jid: string; id: string }) {
  const { getTranscriber, getSummarizer, toPcm16, chunkPcm, wavFromPcm } = await import('./voice-providers.ts');
  const { getObject } = await import('../storage.ts');
  const row = (await pool.query('SELECT media_info, sent_at FROM wa_messages WHERE account_id = $1 AND chat_jid = $2 AND id = $3 AND wa_chat_visible(account_id, chat_jid)', [p.accountId, p.jid, p.id])).rows[0];
  const save = (t: object) => pool.query('UPDATE wa_messages SET transcript = $4 WHERE account_id = $1 AND chat_jid = $2 AND id = $3', [p.accountId, p.jid, p.id, JSON.stringify(t)]);
  if (!row?.media_info) { await save({ status: 'unavailable' }); return; }
  const transcriber = getTranscriber();
  if (!transcriber) { await save({ status: 'disabled' }); return; }
  const maxMs = Number(process.env.WA_TRANSCRIBE_MAX_MS ?? 10 * 60_000);
  if ((row.media_info.durationMs ?? 0) > maxMs) { await save({ status: 'too_long' }); return; }
  try {
    const audio = (await getObject(row.media_info.key)).body;
    const parts: string[] = [];
    let language: string | null = null;
    if (transcriber.accepts.has(row.media_info.contentType) && audio.length <= transcriber.maxBytes) {
      const r = await transcriber.transcribe(audio, 'es-ES'); parts.push(r.text); language = r.language;
    } else {
      for (const chunk of chunkPcm(await toPcm16(audio), transcriber.maxBytes - 44)) { const r = await transcriber.transcribe(wavFromPcm(chunk), 'es-ES'); parts.push(r.text); language ??= r.language; }
    }
    const text = parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
    let summary: string | null = null;
    const summarizer = getSummarizer();
    if (summarizer && text.split(/\s+/).length >= 40) {
      try { summary = (await summarizer.summarize(text, { language: 'es', wantSummary: true, authorName: 'el contacto de WhatsApp', participants: [], conversationName: null })).summary; } catch { /* sin resumen */ }
    }
    await save({ status: 'done', text, language, summary });
    const { rows: hooks } = await pool.query(
      `SELECT h.id FROM mcp_webhooks h JOIN mcp_tokens t ON t.id = h.token_id WHERE h.revoked_at IS NULL AND t.revoked_at IS NULL
         AND 'whatsapp.message.transcribed' = ANY(h.events) AND $1 = ANY(h.chats)`,
      [chatRef(p.accountId, p.jid)],
    );
    for (const h of hooks) await queueDelivery(h.id, 'whatsapp.message.transcribed', { chat: chatRef(p.accountId, p.jid), messageId: p.id, transcript: text, summary }, p.accountId, p.jid);
  } catch (e: any) {
    await save({ status: 'failed', error: String(e?.message ?? e).slice(0, 200) });
  }
}
