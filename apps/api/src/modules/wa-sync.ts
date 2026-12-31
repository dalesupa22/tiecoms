import { readAliasCandidates } from './wa-alias-recovery.ts';
import { lockWaLease, waLeaseQuery } from './wa-lease.ts';
import { normalizeWaUsername, waContactName, waContactUsernames, waUsernameLid, type ContactSource } from './wa-usernames.ts';
import { applyWaLocks, reconcileWaLockAliases, requireWaVisible } from './wa-privacy.ts';
/**
 * Guardado de lo que llega de WhatsApp (credenciales cifradas, contactos, chats,
 * mensajes) y reenvío a chaggu de los chats vinculados. Lo usa src/wa-bridge.ts.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  BufferJSON, getContentType, initAuthCreds, isJidGroup, jidNormalizedUser, normalizeMessageContent, proto, toNumber,
  type AuthenticationCreds, type Chat, type Contact, type GroupMetadata, type SignalDataSet, type SignalDataTypeMap, type WAMessage, type WASocket,
} from 'baileys';
import { config } from '../config.ts';
import { enqueueOutbox, pool, tx } from '../db.ts';
import { sendMessage } from './messages.ts';
import { externalReaction } from './reactions.ts';
import { suggestCategory } from './wa-organize.ts';
import { emitInbox, inboxChats } from './whatsapp.ts';

// ---------- Cifrado de credenciales ----------
const KEY = createHash('sha256').update(`tiecoms-wa-store:${process.env.WA_STORE_KEY ?? config.jwtSecret}`).digest();

export function sealWa(value: unknown): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', KEY, iv);
  const body = Buffer.concat([c.update(JSON.stringify(value, BufferJSON.replacer), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]);
}
export function openWa(buf: Buffer): any {
  const d = createDecipheriv('aes-256-gcm', KEY, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8'), BufferJSON.reviver);
}

export async function dbAuthState(accountId: string,leaseOwner?:string) {
  const { rows } = await waLeaseQuery(accountId,leaseOwner,"SELECT value FROM wa_auth WHERE account_id = $1 AND key = 'creds'", [accountId]);
  const creds: AuthenticationCreds = rows[0] ? openWa(rows[0].value) : initAuthCreds();
  return {
    state: {
      creds,
      keys: {
        async get<T extends keyof SignalDataTypeMap>(type: T, ids: string[]) {
          const out: { [id: string]: SignalDataTypeMap[T] } = {};
          if (!ids.length) return out;
          const r = await waLeaseQuery(accountId,leaseOwner,'SELECT key, value FROM wa_auth WHERE account_id = $1 AND key = ANY($2)', [accountId, ids.map((id) => `${type}:${id}`)]);
          for (const row of r.rows) {
            let v = openWa(row.value);
            if (type === 'app-state-sync-key' && v) v = proto.Message.AppStateSyncKeyData.fromObject(v);
            out[row.key.slice(type.length + 1)] = v;
          }
          return out;
        },
        async set(data: SignalDataSet) {
          const up: [string, Buffer][] = [];
          const del: string[] = [];
          for (const type in data) {
            for (const [id, v] of Object.entries((data as any)[type] ?? {})) {
              if (v) up.push([`${type}:${id}`, sealWa(v)]); else del.push(`${type}:${id}`);
            }
          }
          if (up.length) {
            await waLeaseQuery(accountId,leaseOwner,
              `INSERT INTO wa_auth (account_id, key, value) SELECT $1, k, v FROM unnest($2::text[], $3::bytea[]) AS t(k, v)
               ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value`,
              [accountId, up.map((x) => x[0]), up.map((x) => x[1])],
            );
          }
          if (del.length) await waLeaseQuery(accountId,leaseOwner,'DELETE FROM wa_auth WHERE account_id = $1 AND key = ANY($2)', [accountId, del]);
        },
      },
    },
    async saveCreds() {
      await waLeaseQuery(accountId,leaseOwner,
        `INSERT INTO wa_auth (account_id, key, value) VALUES ($1, 'creds', $2)
         ON CONFLICT (account_id, key) DO UPDATE SET value = EXCLUDED.value`,
        [accountId, sealWa(creds)],
      );
    },
  };
}

// ---------- Contenido de los mensajes ----------
export function describe(msg: WAMessage): { kind: string; body: string } | null {
  const c = normalizeMessageContent(msg.message);
  if (!c) return null;
  const type = getContentType(c);
  const cap = (s?: string | null) => (s ? ` ${s}` : '');
  switch (type) {
    case 'conversation': return c.conversation ? { kind: 'text', body: c.conversation } : null;
    case 'extendedTextMessage': return c.extendedTextMessage?.text ? { kind: 'text', body: c.extendedTextMessage.text } : null;
    case 'imageMessage': return { kind: 'image', body: `📷${cap(c.imageMessage?.caption) || ' Foto'}` };
    case 'videoMessage': return { kind: 'video', body: `🎥${cap(c.videoMessage?.caption) || ' Video'}` };
    case 'audioMessage': return { kind: 'audio', body: c.audioMessage?.ptt ? '🎤 Nota de voz' : '🎵 Audio' };
    case 'documentMessage': return { kind: 'document', body: `📄 ${c.documentMessage?.fileName ?? 'Documento'}${c.documentMessage?.caption ? ` — ${c.documentMessage.caption}` : ''}` };
    case 'documentWithCaptionMessage': return describe({ ...msg, message: c.documentWithCaptionMessage?.message } as WAMessage);
    case 'stickerMessage': return { kind: 'sticker', body: '💟 Sticker' };
    case 'locationMessage': return { kind: 'location', body: `📍 ${c.locationMessage?.name ?? c.locationMessage?.address ?? 'Ubicación'}` };
    case 'liveLocationMessage': return { kind: 'location', body: '📍 Ubicación en tiempo real' };
    case 'contactMessage': return { kind: 'contact', body: `👤 ${c.contactMessage?.displayName ?? 'Contacto'}` };
    case 'contactsArrayMessage': return { kind: 'contact', body: `👤 ${c.contactsArrayMessage?.contacts?.length ?? ''} contactos` };
    case 'pollCreationMessage': case 'pollCreationMessageV2': case 'pollCreationMessageV3': {
      const p = c.pollCreationMessage ?? c.pollCreationMessageV2 ?? c.pollCreationMessageV3;
      return { kind: 'poll', body: `📊 ${p?.name ?? 'Encuesta'}${p?.options?.length ? `\n${p.options.map((o) => `• ${o.optionName}`).join('\n')}` : ''}` };
    }
    case 'eventMessage': return { kind: 'event', body: `📅 ${c.eventMessage?.name ?? 'Evento'}` };
    case 'buttonsResponseMessage': return { kind: 'text', body: c.buttonsResponseMessage?.selectedDisplayText ?? '' };
    case 'listResponseMessage': return { kind: 'text', body: c.listResponseMessage?.title ?? '' };
    case 'templateMessage': return { kind: 'text', body: c.templateMessage?.hydratedTemplate?.hydratedContentText ?? '' };
    default: return null; // reacciones, protocolo, cifrado pendiente, etc.
  }
}

export const skipJid = (jid?: string | null) => !jid || jid === 'status@broadcast' || jid.endsWith('@newsletter') || jid.endsWith('@broadcast');
export const tsOf = (t: WAMessage['messageTimestamp']) => new Date(toNumber(t as any) * 1000);

// ---------- Sesión ----------
export interface Session {
  id: string;
  userId: string;
  kind: 'personal' | 'business';
  pairPhone: string | null;
  sock: WASocket | null;
  stopping: boolean;
  retries: number;
  registered: boolean;
  me: string | null;
  notifyTimer: NodeJS.Timeout | null;
  leaseOwner?:string;
  leasePaused?:boolean;
}
export async function setStatus(id: string, fields: Record<string, unknown>, leaseOwner?:string) {
  const keys = Object.keys(fields);
  await waLeaseQuery(id,leaseOwner,
    `UPDATE wa_accounts SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
    [id, ...keys.map((k) => fields[k])],
  );
}

/** Avisa a los dispositivos del dueño que hay novedades (agrupado cada 2 s). */
export function notifyOwner(s: Session) {
  if (s.notifyTimer) return;
  s.notifyTimer = setTimeout(() => {
    s.notifyTimer = null;
    void tx((c) => enqueueOutbox(c, 'account.event', { userIds: [s.userId], event: { type: 'whatsapp.updated', accountId: s.id } })).catch(() => {});
  }, 2000);
}

// SDK event handlers run concurrently. Preserve the order of username changes
// for a given linked session without serializing message and history writes.
const usernameWrites = new WeakMap<Session, Promise<unknown>>();
function inUsernameOrder<T>(s: Session, write: () => Promise<T>): Promise<T> {
  const pending = (usernameWrites.get(s) ?? Promise.resolve()).then(write, write);
  usernameWrites.set(s, pending);
  return pending;
}

/** A targeted lookup is allowed to label only its exact LID. Keep its grant
 * and the session valid across both the lease wait and the database write. */
export async function upsertResolvedUsername(s: Session, lid: string, username: string, active: () => boolean): Promise<boolean> {
  const value = normalizeWaUsername(username);
  const owner = s.leaseOwner;
  if (!owner || typeof lid !== 'string' || !waUsernameLid.test(lid) || !value || !active()) return false;
  return inUsernameOrder(s, () => tx(async c => {
    await lockWaLease(c, s.id, owner);
    if (!active()) return false;
    const saved = await c.query(
      `INSERT INTO wa_contacts (account_id, jid, username, username_observed)
       SELECT a.id, $2::text, $3::text, true FROM wa_accounts a
       WHERE a.id=$1 AND a.user_id=$4 AND a.removed_at IS NULL AND a.status='connected'
         AND a.lease_owner=$5 AND a.lease_until>clock_timestamp() AND a.privacy_quarantined_at IS NULL
         AND a.privacy_hydrated_at>=a.connected_at AND a.privacy_synced_at>=a.connected_at
         AND NOT EXISTS (SELECT 1 FROM wa_contacts other
           WHERE other.account_id=a.id AND other.jid<>$2 AND other.username=$3)
       ON CONFLICT (account_id, jid) DO UPDATE SET username=EXCLUDED.username, username_observed=true
       WHERE (wa_contacts.username IS NULL AND NOT wa_contacts.username_observed)
          OR wa_contacts.username=EXCLUDED.username`,
      [s.id, lid, value, s.userId, owner],
    );
    if (!active()) throw new Error('La autorización para guardar el nombre de usuario venció');
    return saved.rowCount === 1;
  }, 1));
}

export async function upsertContacts(s: Session, contacts: Partial<Contact>[], source: ContactSource = 'upsert') {
  const names = new Map<string, string>();
  for (const ct of contacts) {
    const name = waContactName(ct);
    if (!name) continue;
    // El mismo contacto puede llegar como número (@s.whatsapp.net) o como LID: se guarda con ambos.
    for (const jid of [ct.id, ct.phoneNumber, ct.lid]) if (jid) names.set(jidNormalizedUser(jid), name);
  }
  const usernames = waContactUsernames(contacts, source);
  if (usernames.length) await inUsernameOrder(s, async () => {
    for (let i = 0; i < usernames.length; i += 500) {
      const part = usernames.slice(i, i + 500);
      await waLeaseQuery(s.id, s.leaseOwner,
        `INSERT INTO wa_contacts (account_id, jid, username, username_observed)
         SELECT $1, j, u, $4 FROM unnest($2::text[], $3::text[]) AS t(j, u)
         ON CONFLICT (account_id, jid) DO UPDATE
           SET username=EXCLUDED.username, username_observed=EXCLUDED.username_observed
         WHERE (EXCLUDED.username_observed OR NOT wa_contacts.username_observed)
           AND (wa_contacts.username, wa_contacts.username_observed)
             IS DISTINCT FROM (EXCLUDED.username, EXCLUDED.username_observed)`,
        [s.id, part.map(([jid]) => jid), part.map(([, username]) => username), source !== 'history'],
      );
    }
  });
  await storeAliases(s, contacts.map(aliasOf));
  const rows = [...names];
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500);
    await waLeaseQuery(s.id,s.leaseOwner,
      `INSERT INTO wa_contacts (account_id, jid, name) SELECT $1, j, n FROM unnest($2::text[], $3::text[]) AS t(j, n)
       ON CONFLICT (account_id, jid) DO UPDATE SET name = EXCLUDED.name`,
      [s.id, part.map((r) => r[0]), part.map((r) => r[1])],
    );
  }
}

/** Equivalencias LID ↔ número (@s.whatsapp.net) de una cuenta; con ellas se resuelven los nombres. */
export async function storeAliases(s: Session, pairs: { lid?: string | null; pn?: string | null }[]) {
  const guardPath=process.env.WA_ALIAS_RECOVERY_FILE, guardAccount=process.env.WA_ALIAS_RECOVERY_ACCOUNT_ID;
  if(guardPath || guardAccount) {
    if(!guardPath || !guardAccount) return;
    try {
      // Guard also accepts an expired file, so expiration can never reopen
      // the cache path for an unverified identifier. A missing or mismatched
      // account anchor fails closed for all sessions until repaired.
      const guard=await readAliasCandidates(guardPath,Date.now(),process.getuid?.(),true);
      if(!guardAccount || guardAccount!==guard.accountId) return;
      if(s.id===guardAccount) {
        if(guard.userId!==s.userId) return;
        const lids=new Set(guard.pairs.map(p=>p.lid)), pns=new Set(guard.pairs.map(p=>p.pn));
        pairs=pairs.filter(p=>!lids.has(p.lid ? jidNormalizedUser(p.lid) : '') && !pns.has(p.pn ? jidNormalizedUser(p.pn) : ''));
      }
    } catch { return; } // Invalid guard cannot silently expose a locked chat.
  }
  const seen = new Map<string, string>();
  for (const p of pairs) {
    if (!p.lid || !p.pn) continue;
    const lid = jidNormalizedUser(p.lid), pn = jidNormalizedUser(p.pn);
    if (lid.endsWith('@lid') && pn.endsWith('@s.whatsapp.net')) seen.set(lid, pn);
  }
  const rows = [...seen];
  const changed:{lid:string;pn:string}[]=[];
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500);
    const sql=`INSERT INTO wa_jid_alias (account_id, lid, pn) SELECT $1, l, p FROM unnest($2::text[], $3::text[]) AS t(l, p)
       ON CONFLICT (account_id, lid) DO UPDATE SET pn = EXCLUDED.pn WHERE wa_jid_alias.pn IS DISTINCT FROM EXCLUDED.pn RETURNING lid,pn`;
    const params=[s.id, part.map((r) => r[0]), part.map((r) => r[1])];
    const result=await waLeaseQuery(s.id,s.leaseOwner,sql,params);
    changed.push(...result.rows);
  }
  // Un chat 1:1 que llegó por LID antes de saber el número se une al chat del número (103_wa_lid_merge.sql).
  if(changed.length) await waLeaseQuery(s.id,s.leaseOwner,
    `SELECT wa_merge_lid_chat($1,t.l,t.p) FROM unnest($2::text[],$3::text[]) AS t(l,p)
      WHERE EXISTS (SELECT 1 FROM wa_chats c WHERE c.account_id=$1 AND c.jid=t.l)`,
    [s.id,changed.map(r=>r.lid),changed.map(r=>r.pn)]);
  await reconcileWaLockAliases(s.id,s.userId,changed.flatMap(({lid,pn})=>[lid,pn]),s.leaseOwner);
  if(changed.length) notifyOwner(s);
}

/**
 * Los chats 1:1 se guardan por número: WhatsApp a veces entrega un directo con LID y, sin esto, el mensaje
 * caía en un chat nuevo sin nombre en vez del chat de siempre. Devuelve LID → número de los que ya se conocen.
 */
export async function pnForLids(s: Session, jids: string[]) {
  const lids = [...new Set(jids.filter((j) => j.endsWith('@lid')))];
  if (!lids.length) return new Map<string, string>();
  const r = await waLeaseQuery(s.id,s.leaseOwner,'SELECT lid, pn FROM wa_jid_alias WHERE account_id = $1 AND lid = ANY($2)', [s.id, lids]);
  return new Map<string, string>(r.rows.map((x) => [x.lid, x.pn]));
}

/** Pares LID ↔ número que trae un contacto o participante de grupo. */
export function aliasOf(ct: { id?: string | null; lid?: string | null; phoneNumber?: string | null }) {
  const lid = ct.lid ?? (ct.id?.endsWith('@lid') ? ct.id : null);
  const pn = ct.phoneNumber ?? (ct.id?.endsWith('@s.whatsapp.net') ? ct.id : null);
  return { lid, pn };
}

/**
 * Lo que cada mensaje dice de quien lo escribe: el nombre que esa persona se puso (pushName) y,
 * en grupos, su número junto al LID. El pushName va en su propia columna: no pisa la libreta.
 */
export async function rememberSenders(s: Session, messages: WAMessage[]) {
  const names: [string, string][] = [];
  const pairs: { lid?: string | null; pn?: string | null }[] = [];
  for (const m of messages) {
    if (m.key.fromMe || !m.key.remoteJid) continue;
    const group = isJidGroup(m.key.remoteJid);
    const a = group ? m.key.participant : m.key.remoteJid;
    const b = group ? (m.key as any).participantAlt : (m.key as any).remoteJidAlt;
    if (a && b) pairs.push(aliasOf({ id: a, ...(b.endsWith('@lid') ? { lid: b } : { phoneNumber: b }) }));
    if (m.pushName) for (const j of [a, b]) if (j) names.push([jidNormalizedUser(j), m.pushName]);
  }
  await storeAliases(s, pairs);
  for (let i = 0; i < names.length; i += 500) {
    const part = names.slice(i, i + 500);
    await waLeaseQuery(s.id,s.leaseOwner,
      `INSERT INTO wa_contacts (account_id, jid, push_name) SELECT DISTINCT ON (j) $1, j, n FROM unnest($2::text[], $3::text[]) AS t(j, n)
       ON CONFLICT (account_id, jid) DO UPDATE SET push_name = EXCLUDED.push_name WHERE wa_contacts.push_name IS DISTINCT FROM EXCLUDED.push_name`,
      [s.id, part.map((r) => r[0]), part.map((r) => r[1])],
    );
  }
}

export interface ChatRow { jid: string; name: string | null; isGroup: boolean; participants?: number | null; description?: string | null; lastAt?: Date | null; unread?: number | null; archived?: boolean | null; locked?: boolean | null }

export async function upsertChats(s: Session, chats: ChatRow[], materialize = true) {
  const raw = chats.filter((c) => !skipJid(c.jid));
  // La privacidad ya trata LID y número como la misma persona: los bloqueos van con la dirección original.
  await applyWaLocks(s.id,s.userId,raw.filter(c=>typeof c.locked==='boolean').map(c=>({jid:c.jid,locked:c.locked!})),true,s.leaseOwner);
  const pn = await pnForLids(s, raw.map((c) => c.jid));
  const byJid = new Map<string, ChatRow>();
  for (const c of raw) {
    const jid = pn.get(c.jid) ?? c.jid, prev = byJid.get(jid);
    byJid.set(jid, !prev ? { ...c, jid } : {
      ...prev, name: prev.name ?? c.name, participants: prev.participants ?? c.participants, description: prev.description ?? c.description,
      lastAt: prev.lastAt && c.lastAt ? (prev.lastAt > c.lastAt ? prev.lastAt : c.lastAt) : prev.lastAt ?? c.lastAt,
      unread: prev.unread == null && c.unread == null ? null : (prev.unread ?? 0) + (c.unread ?? 0), archived: prev.archived ?? c.archived,
    });
  }
  const list = [...byJid.values()];
  for (let i = 0; i < list.length; i += 300) {
    const part = list.slice(i, i + 300);
    const params = [s.id, part.map((c) => c.jid), part.map((c) => c.name), part.map((c) => c.isGroup), part.map((c) => c.participants ?? null),
      part.map((c) => c.description ?? null), part.map((c) => c.lastAt ?? null), part.map((c) => c.unread ?? null), part.map((c) => c.archived ?? null),
      part.map((c) => suggestCategory(c.name, { isGroup: c.isGroup, accountKind: s.kind })), materialize];
    const src = `unnest($2::text[], $3::text[], $4::boolean[], $5::int[], $6::text[], $7::timestamptz[], $8::int[], $9::boolean[], $10::text[])
                   AS t(jid, name, is_group, participants, description, last_at, unread, archived, category)`;
    // Nuevos con sus valores por defecto; luego se actualiza solo lo que vino (un null no borra lo que ya había).
    await waLeaseQuery(s.id,s.leaseOwner,
      `INSERT INTO wa_chats (account_id, jid, is_group, category, privacy_only) SELECT $1, t.jid, t.is_group, t.category, NOT $11 FROM ${src}
       ON CONFLICT (account_id, jid) DO NOTHING`,
      params,
    );
    await waLeaseQuery(s.id,s.leaseOwner,
      `UPDATE wa_chats c SET
         privacy_only = c.privacy_only AND NOT $11,
         name = COALESCE(t.name, c.name),
         is_group = t.is_group OR c.is_group,
         participants = COALESCE(t.participants, c.participants),
         description = COALESCE(t.description, c.description),
         last_message_at = GREATEST(t.last_at, c.last_message_at),
         unread = COALESCE(t.unread, c.unread),
         wa_archived = COALESCE(t.archived, c.wa_archived),
         category = CASE WHEN c.category_manual OR t.name IS NULL THEN c.category ELSE t.category END,
         updated_at = now()
        FROM ${src}
       WHERE c.account_id = $1 AND c.jid = t.jid`,
      params,
    );
  }
}

export function chatFromWa(c: Partial<Chat>): ChatRow | null {
  if (!c.id) return null;
  const jid = jidNormalizedUser(c.id) || c.id;
  const ts = c.conversationTimestamp ? toNumber(c.conversationTimestamp as any) : 0;
  return {
    jid, name: c.name ?? (c as any).subject ?? null, isGroup: !!isJidGroup(jid),
    lastAt: ts ? new Date(ts * 1000) : null,
    unread: typeof c.unreadCount === 'number' ? Math.max(0, c.unreadCount) : null,
    archived: typeof c.archived === 'boolean' ? c.archived : null,
    locked: Object.prototype.hasOwnProperty.call(c,'locked') && typeof c.locked === 'boolean' ? c.locked : null,
  };
}

/** Participantes de cada grupo (para get_whatsapp_group del MCP): jid, número si WhatsApp lo da y si es admin. */
export async function storeGroupMembers(s: Session, groups: GroupMetadata[]) {
  const list = groups.filter((g) => g.id && Array.isArray(g.participants));
  for (let i = 0; i < list.length; i += 200) {
    const part = list.slice(i, i + 200);
    await waLeaseQuery(s.id, s.leaseOwner,
      `UPDATE wa_chats c SET members = t.members FROM unnest($2::text[], $3::jsonb[]) AS t(jid, members) WHERE c.account_id = $1 AND c.jid = t.jid`,
      [s.id, part.map((g) => g.id), part.map((g) => JSON.stringify((g.participants ?? []).slice(0, 1100).map((p: any) => ({
        jid: jidNormalizedUser(p.id) || p.id,
        pn: p.phoneNumber ? jidNormalizedUser(p.phoneNumber) : (String(p.id).endsWith('@s.whatsapp.net') ? p.id : null),
        admin: p.admin ?? null,
      }))))],
    );
  }
}

export function groupRow(g: GroupMetadata): ChatRow {
  return { jid: g.id, name: g.subject || null, isGroup: true, participants: g.size ?? g.participants?.length ?? null, description: g.desc ?? null };
}

export interface MsgRow { chat: string; id: string; fromMe: boolean; authorJid: string | null; authorName: string | null; kind: string; body: string; sentAt: Date; mediaEnvelope?: Buffer | null; mediaState?: 'pending' | 'restricted' | null }

export function msgRow(s: Session, m: WAMessage): MsgRow | null {
  const chat = m.key.remoteJid ? jidNormalizedUser(m.key.remoteJid) || m.key.remoteJid : null;
  if (!chat || skipJid(chat) || !m.key.id) return null;
  const d = describe(m);
  if (!d || !d.body.trim()) return null;
  const fromMe = !!m.key.fromMe;
  const author = fromMe ? s.me : (isJidGroup(chat) ? (m.key.participant ?? (m.key as any).participantAlt ?? null) : chat);
  return {
    chat, id: m.key.id, fromMe, authorJid: author ? jidNormalizedUser(author) : null,
    ...mediaEnvelope(m),
    authorName: fromMe ? null : (m.pushName ?? null), kind: d.kind, body: d.body.slice(0, 8000), sentAt: tsOf(m.messageTimestamp),
  };
}

export async function storeMessages(s: Session, given: MsgRow[], live: boolean) {
  if (!given.length) return [] as MsgRow[];
  const pn = await pnForLids(s, given.map((m) => m.chat));
  const rows = pn.size ? given.map((m) => (pn.has(m.chat) ? { ...m, chat: pn.get(m.chat)! } : m)) : given;
  const inserted: MsgRow[] = [];
  for (let i = 0; i < rows.length; i += 500) {
    const part = rows.slice(i, i + 500);
    const r = await waLeaseQuery(s.id,s.leaseOwner,
      `INSERT INTO wa_messages (account_id, chat_jid, id, from_me, author_jid, author_name, kind, body, sent_at, media_envelope, media_state)
       SELECT $1, * FROM unnest($2::text[], $3::text[], $4::boolean[], $5::text[], $6::text[], $7::text[], $8::text[], $9::timestamptz[], $10::bytea[], $11::text[])
       ON CONFLICT DO NOTHING RETURNING chat_jid, id`,
      [s.id, part.map((m) => m.chat), part.map((m) => m.id), part.map((m) => m.fromMe), part.map((m) => m.authorJid),
        part.map((m) => m.authorName), part.map((m) => m.kind), part.map((m) => m.body), part.map((m) => m.sentAt), part.map((m)=>m.mediaEnvelope ?? null), part.map((m)=>m.mediaState ?? null)],
    );
    // A legitimate provider re-delivery can fill a legacy descriptor, without adding unread or moving recency.
    await waLeaseQuery(s.id,s.leaseOwner,`UPDATE wa_messages m SET media_envelope=v.envelope,media_state=v.state
      FROM unnest($2::text[],$3::text[],$4::bytea[],$5::text[]) AS v(jid,id,envelope,state)
      WHERE m.account_id=$1 AND m.chat_jid=v.jid AND m.id=v.id AND m.media_envelope IS NULL AND v.envelope IS NOT NULL`,
      [s.id,part.map(m=>m.chat),part.map(m=>m.id),part.map(m=>m.mediaEnvelope ?? null),part.map(m=>m.mediaState ?? null)]);
    const got = new Set(r.rows.map((x) => `${x.chat_jid}|${x.id}`));
    inserted.push(...part.filter((m) => got.has(`${m.chat}|${m.id}`)));
  }
  // Último mensaje por chat: vista previa, orden y no leídos.
  const latest = new Map<string, { m: MsgRow; unread: number }>();
  for (const m of inserted) {
    const cur = latest.get(m.chat);
    const add = live && !m.fromMe ? 1 : 0;
    if (!cur) latest.set(m.chat, { m, unread: add });
    else { cur.unread += add; if (m.sentAt > cur.m.sentAt) cur.m = m; }
  }
  const newChats: ChatRow[] = [];
  for (const [jid, { m, unread }] of latest) {
    const preview = `${m.fromMe ? 'Tú: ' : m.authorName && isJidGroup(jid) ? `${m.authorName}: ` : ''}${m.body}`.slice(0, 160);
    const r = await waLeaseQuery(s.id,s.leaseOwner,
      `UPDATE wa_chats SET
          privacy_only = false,
          last_preview = CASE WHEN last_message_at IS NULL OR $3 >= last_message_at OR last_preview IS NULL THEN $4 ELSE last_preview END,
          last_message_at = GREATEST(last_message_at, $3),
          unread = CASE WHEN $6 AND $5 = 0 AND $7 THEN 0 ELSE unread + $5 END,
          updated_at = now()
        WHERE account_id = $1 AND jid = $2`,
      [s.id, jid, m.sentAt, preview, unread, live, m.fromMe],
    );
    if (!r.rowCount) newChats.push({ jid, name: isJidGroup(jid) ? null : m.authorName, isGroup: !!isJidGroup(jid), lastAt: m.sentAt, unread });
  }
  if (newChats.length) {
    await upsertChats(s, newChats);
    for (const c of newChats) {
      await waLeaseQuery(s.id,s.leaseOwner,'UPDATE wa_chats SET last_preview = $3 WHERE account_id = $1 AND jid = $2', [s.id, c.jid, latest.get(c.jid)!.m.body.slice(0, 160)]);
      // Grupo nuevo: se pide su nombre y tamaño.
      if (c.isGroup && s.sock) void s.sock.groupMetadata(c.jid).then((g) => upsertChats(s, [groupRow(g)])).catch(() => {});
    }
  }
  // Chats que la persona movió a su bandeja: la fila se actualiza al instante (evento wa.inbox), sin recargar el bootstrap.
  if (latest.size) {
    const inInbox = await inboxChats(s.userId, { accountId: s.id, jids: [...latest.keys()] }).catch(() => []);
    for (const chat of inInbox) await emitInbox(s.userId, chat).catch(() => {});
  }
  return inserted;
}

/** Chats vinculados a una conversación de chaggu: los mensajes nuevos llegan allí como reenviados de WhatsApp. */
export async function bridgeToTieComs(s: Session, rows: MsgRow[]) {
  if (!rows.length) return;
  const { rows: links } = await waLeaseQuery(s.id,s.leaseOwner,
    `SELECT jid, linked_conversation_id, linked_since, name FROM wa_chats WHERE account_id = $1 AND jid = ANY($2) AND linked_conversation_id IS NOT NULL AND wa_chat_visible(account_id,jid)`,
    [s.id, [...new Set(rows.map((r) => r.chat))]],
  );
  if (!links.length) return;
  const byJid = new Map(links.map((l) => [l.jid, l]));
  const { rows: me } = await waLeaseQuery(s.id,s.leaseOwner,'SELECT push_name FROM wa_accounts WHERE id = $1', [s.id]);
  for (const m of rows.sort((a, b) => +a.sentAt - +b.sentAt)) {
    const l = byJid.get(m.chat);
    if (!l || m.sentAt < new Date(l.linked_since)) continue;
    const author = m.fromMe ? (me[0]?.push_name ?? 'Yo') : (m.authorName ?? m.authorJid?.split('@')[0] ?? null);
    const clientMessageId = bridgedClientId(s.id, m.chat, m.id);
    try {
      await requireWaVisible(pool,s.id,m.chat);
      await sendMessage(s.userId, l.linked_conversation_id, {
        clientMessageId, body: m.body,
        forwarded: { source: 'whatsapp', author: author?.slice(0, 120) ?? null, sentAt: m.sentAt.toISOString() },
      });
    } catch (e: any) {
      // Sin permiso para publicar allí (salió de la conversación, se archivó): se desvincula.
      if (e?.status === 403 || e?.status === 404) {
        await waLeaseQuery(s.id,s.leaseOwner,'UPDATE wa_chats SET linked_conversation_id = NULL, linked_since = NULL WHERE account_id = $1 AND jid = $2', [s.id, m.chat]);
        byJid.delete(m.chat);
      } else console.error(`[wa] no pude reenviar ${m.id} a chaggu`, e?.message);
    }
  }
}

/** Después del historial: se clasifican de nuevo los chats sin nombre propio usando el nombre del contacto. */
export async function organizeAccount(s: Session) {
  const { rows } = await waLeaseQuery(s.id,s.leaseOwner,
    `SELECT c.jid, COALESCE(c.name, ct.name) AS name, c.is_group, c.category FROM wa_chats c
       LEFT JOIN wa_contacts ct ON ct.account_id = c.account_id AND ct.jid = c.jid
      WHERE c.account_id = $1 AND NOT c.category_manual AND wa_chat_visible(c.account_id,c.jid)`,
    [s.id],
  );
  for (const r of rows) {
    const cat = suggestCategory(r.name, { isGroup: r.is_group, accountKind: s.kind });
    if (cat !== r.category) await waLeaseQuery(s.id,s.leaseOwner,'UPDATE wa_chats SET category = $3 WHERE account_id = $1 AND jid = $2', [s.id, r.jid, cat]);
  }
}

/** id de chaggu del mensaje reenviado desde WhatsApp (mismo clientMessageId que bridgeToTieComs). */
const bridgedClientId = (accountId: string, chat: string, id: string) => `wa-${createHash('sha256').update(`${accountId}|${chat}|${id}`).digest('hex').slice(0, 40)}`;

/**
 * Reacción de WhatsApp (reactionMessage): se guarda en el mensaje de WhatsApp y, si el chat está vinculado,
 * en el mensaje reenviado a chaggu como reacción externa («Laura · WhatsApp»). Texto vacío = la quitó.
 */
export async function storeReaction(s: Session, m: WAMessage) {
  const r = m.message?.reactionMessage;
  const target = r?.key;
  const rawChat = target?.remoteJid ?? m.key.remoteJid;
  const given = rawChat ? jidNormalizedUser(rawChat) || rawChat : null;
  if (!r || !target?.id || !given || skipJid(given)) return;
  const chat = (await pnForLids(s, [given])).get(given) ?? given;
  try { await requireWaVisible(pool,s.id,chat); } catch { return; }
  const reactorRaw = m.key.fromMe ? s.me : (isJidGroup(chat) ? (m.key.participant ?? (m.key as any).participantAlt ?? null) : chat);
  if (!reactorRaw) return;
  const reactor = jidNormalizedUser(reactorRaw) || reactorRaw;
  const emoji = (r.text ?? '').trim() || null;
  let name = m.key.fromMe ? null : m.pushName ?? null;
  if (m.key.fromMe) name = (await waLeaseQuery(s.id,s.leaseOwner,'SELECT push_name FROM wa_accounts WHERE id = $1', [s.id])).rows[0]?.push_name ?? 'Yo';
  if (!name) name = (await waLeaseQuery(s.id,s.leaseOwner,'SELECT name FROM wa_contacts WHERE account_id = $1 AND jid = $2', [s.id, reactor])).rows[0]?.name ?? reactor.split('@')[0]!;
  const up = await waLeaseQuery(s.id,s.leaseOwner,
    `UPDATE wa_messages SET reactions = NULLIF(CASE WHEN $4::text IS NULL THEN COALESCE(reactions, '{}'::jsonb) - $5
                                               ELSE COALESCE(reactions, '{}'::jsonb) || jsonb_build_object($5, jsonb_build_object('emoji', $4::text, 'name', $6::text)) END, '{}'::jsonb)
      WHERE account_id = $1 AND chat_jid = $2 AND id = $3`,
    [s.id, chat, target.id, emoji, reactor, name],
  );
  if (up.rowCount) notifyOwner(s);
  const tc = await waLeaseQuery(s.id,s.leaseOwner,'SELECT id FROM messages WHERE author_id = $1 AND client_message_id = $2', [s.userId, bridgedClientId(s.id, chat, target.id)]);
  if (tc.rows[0]) await externalReaction(tc.rows[0].id, `wa:${reactor}`, emoji, name!);
}

/** Preserve the original wrappers for policy checks; normalization alone discards one-view/ephemeral flags. */
function mediaEnvelope(m: WAMessage): Pick<MsgRow,'mediaEnvelope'|'mediaState'> {
  const normalized=normalizeMessageContent(m.message), node=normalized?.imageMessage ?? normalized?.audioMessage ?? normalized?.videoMessage ?? normalized?.documentMessage ?? normalized?.stickerMessage;
  if (!node) return {};
  function restrictedNode(value:unknown, depth=0):boolean {
    if(!value || typeof value!=='object' || depth>12 || Buffer.isBuffer(value) || value instanceof Uint8Array) return false;
    for(const [key,child] of Object.entries(value)) {
      if((/^viewOnceMessage(?:V2(?:Extension)?)?$/.test(key) || key==='ephemeralMessage') && child) return true;
      if(key==='viewOnce' && child===true || key==='ephemeralExpiration' && Number(child)>0) return true;
      if(restrictedNode(child,depth+1)) return true;
    }
    return false;
  }
  const restricted=restrictedNode(m.message);
  return {mediaEnvelope:sealWa(m),mediaState:restricted ? 'restricted' : 'pending'};
}
