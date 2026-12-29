/**
 * WhatsApp de una persona, de un grupo o de una relación (CH140, docs/WHATSAPP.md › Con quién hablo): los chats de mis cuentas con sus
 * números, que pueden ser varios. Reglas:
 * - Solo mis cuentas y solo lo visible: un chat con bloqueo de WhatsApp no aparece aquí ni se cuenta (visibleWaChatSql).
 * - Mirar esto no marca nada como leído: eso pasa al abrir el chat (listChatMessages).
 * - El número sale de mi libreta o del perfil de la persona (contact-book.ts). Chaggu no le dice a nadie el número de otro.
 * - Donde se puede escribir en anónimo no se busca por sus miembros: solo lo que uno puso a mano.
 */
import type { z } from 'zod';
import { brandOf, namedAfter, pendingIn, phoneText, sameName, waDigits, waSame, wordsOf, type AroundInput, type WaAroundDTO, type WaBookDTO, type WaContactDTO, type WaMaybeDTO, type WaNumberDTO, type WaOrgInput, type WaPersonDTO, type WaSourceDTO, type WaTalkDTO, type WaTalkLinkInput, type WaWithDTO } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { pool, tx } from '../db.ts';
import { conflict, notFound } from '../errors.ts';
import { LETS_ANON } from './anon-rooms.ts';
import { known, knownAmong, myPhones, numbersOf, outsideContacts } from './contact-book.ts';
import { invitationUrl } from './invitations.ts';
import { answeredIn, doneIn, owedRef } from './owed.ts';
import { mcpChatNotHidden } from './mcp-wa-visibility.ts';
import { ownChat, whoSql } from './whatsapp.ts';
import { visibleWaChatSql } from './wa-privacy.ts';

const PN = '@s.whatsapp.net';
const digitsIn = (jid: string | null | undefined) => (jid?.endsWith(PN) ? jid.slice(0, -PN.length).replace(/\D/g, '') || null : null);
/** Un chat que oculté en chaggu tampoco sale aquí, lo haya ocultado por su número o por su otra dirección: la misma regla del conector. */
const MINE = `a.user_id = $1 AND a.removed_at IS NULL AND ${visibleWaChatSql()} AND ${mcpChatNotHidden} AND c.jid NOT LIKE '%@broadcast' AND c.jid NOT LIKE '%@newsletter'`;
/** Cuántos mensajes de atrás se miran para saber si falta responder: «¿me mandas la factura?» y después «gracias». */
const TAIL = 8;
/** Así empieza el enlace de una invitación, a un grupo o a una empresa: si se lo mandé, ya está invitada. */
const INVITES = [invitationUrl('workspace', ''), invitationUrl('org', '')];

const sourcesOf = async (userId: string): Promise<WaSourceDTO[]> =>
  (await pool.query('SELECT a.id, a.label, a.kind, a.status, a.send_enabled, a.phone, wa_account_visible(a.id) AS ready FROM wa_accounts a WHERE a.user_id = $1 AND a.removed_at IS NULL ORDER BY a.created_at', [userId])).rows
    .map((r) => ({ id: r.id, label: r.label, kind: r.kind, status: r.status, ready: r.ready === true, sendEnabled: r.send_enabled === true, phone: String(r.phone ?? '').replace(/\D/g, '') || null }));
const myName = async (userId: string): Promise<string> => (await pool.query('SELECT name FROM users WHERE id = $1', [userId])).rows[0]?.name ?? '';

interface Key { account_id: string; jid: string }
interface Tail { from_me: boolean; kind: string; body: string; sent_at: string; author_name: string | null; author_jid: string | null; reactions: Record<string, unknown> | null }
/** Los chats pedidos, con lo último que se dijo. `$1` es quien mira: uno ajeno o bloqueado no vuelve. `whose`: de quién es ese número en chaggu. */
async function talks(userId: string, keys: Key[], me: string, whose: (phone: string | null) => string | null | undefined = () => null): Promise<(WaTalkDTO & { linkedTo: string | null; invitedTo: string | null })[]> {
  if (!keys.length) return [];
  const { rows } = await pool.query(
    `SELECT c.account_id, c.jid, c.is_group, c.participants, c.unread, c.linked_conversation_id, c.invite_conversation_id, COALESCE(c.name, w.name) AS name, w.pn,
            a.label, a.kind, a.status, a.send_enabled, a.phone AS my_phone, m.tail, h.body AS heard, h.sent_at AS heard_at, au.name AS author
       FROM unnest($2::uuid[], $3::text[]) AS k(acc, jid) JOIN wa_chats c ON c.account_id = k.acc AND c.jid = k.jid JOIN wa_accounts a ON a.id = c.account_id
       LEFT JOIN LATERAL ${whoSql('c.account_id', 'c.jid')} w ON true
       LEFT JOIN LATERAL (SELECT jsonb_agg(to_jsonb(x) ORDER BY x.sent_at DESC) AS tail FROM (
          SELECT from_me, kind, left(body, 300) AS body, sent_at, author_name, author_jid, reactions FROM wa_messages WHERE account_id = c.account_id AND chat_jid = c.jid ORDER BY sent_at DESC LIMIT ${TAIL}) x) m ON true
       LEFT JOIN LATERAL (SELECT left(body, 300) AS body, sent_at FROM wa_messages WHERE NOT c.is_group AND account_id = c.account_id AND chat_jid = c.jid AND NOT from_me ORDER BY sent_at DESC LIMIT 1) h ON true
       LEFT JOIN LATERAL ${whoSql('c.account_id', "(m.tail->0->>'author_jid')")} au ON c.is_group
      WHERE ${MINE}`, [userId, keys.map((k) => k.account_id), keys.map((k) => k.jid)]);
  const one = rows.filter((r) => !r.is_group), person = (r: { pn: string | null; jid: string }) => whose(digitsIn(r.pn ?? r.jid)) ?? '';
  const [done, told] = await Promise.all([doneIn(userId, 'whatsapp', one.map((r) => owedRef(r.account_id, r.jid))), answeredIn(userId, [...new Set(one.map(person).filter(Boolean))])]);
  return rows.map((r) => {
    const tail = (r.tail ?? []) as Tail[], last = tail[0], phone = r.is_group ? null : digitsIn(r.pn ?? r.jid), asked = r.is_group ? undefined : tail.find((x) => x.from_me && INVITES.some((link) => x.body.includes(link)));
    return {
      accountId: r.account_id, accountLabel: r.label, accountKind: r.kind, accountStatus: r.status, sendEnabled: r.send_enabled === true,
      jid: r.jid, name: r.name ?? (phone ? phoneText(phone) : r.jid.split('@')[0]), isGroup: r.is_group, participants: r.participants, phone, personId: null,
      // Si lo último lo escribí yo, ya lo vi: el contador se queda atrás cuando el puente trae de una vez lo que llegó y lo que contesté.
      unread: last?.from_me ? 0 : r.unread,
      last: last ? { mine: last.from_me, author: last.from_me || !r.is_group ? null : last.author_name ?? r.author ?? null, kind: last.kind, text: last.body, at: new Date(last.sent_at).toISOString() } : null,
      heard: r.heard_at ? { at: new Date(r.heard_at).toISOString(), text: r.heard } : null,
      owed: r.is_group ? null : pending(tail, r.my_phone, [me, r.name], Math.max(done.get(owedRef(r.account_id, r.jid)) ?? 0, told.get(person(r)) ?? 0)), ...(asked ? { invited: new Date(asked.sent_at).toISOString() } : {}), linkedTo: r.linked_conversation_id, invitedTo: r.invite_conversation_id,
    };
  });
}
/** Un sticker, un «gracias», una foto sin nada escrito o algo a lo que ya reaccioné no esperan respuesta. */
function pending(tail: Tail[], myPhone: string | null, names: string[], until?: number): WaTalkDTO['owed'] {
  const me = myPhone ? `${myPhone.replace(/\D/g, '')}${PN}` : null;
  const m = pendingIn(tail.map((x) => ({ mine: x.from_me, at: x.sent_at, text: x.kind === 'sticker' ? '' : x.body, seen: !!(me && x.reactions?.[me]) })), names, until);
  return m && { at: new Date(m.at).toISOString(), text: m.text };
}
const plain = ({ linkedTo: _a, invitedTo: _b, ...t }: Awaited<ReturnType<typeof talks>>[number]): WaTalkDTO => t;
const byLast = (a: WaTalkDTO, b: WaTalkDTO) => (b.last?.at ?? '').localeCompare(a.last?.at ?? '');

/** Los chats 1 a 1 con esos números, en cualquiera de mis cuentas. WhatsApp a veces guarda a la misma persona con otra dirección (LID). */
async function chatsWith(userId: string, numbers: { address: string; personId?: string | null }[], me: string): Promise<WaTalkDTO[]> {
  if (!numbers.length) return [];
  const owner = new Map(numbers.flatMap((n) => waSame(n.address).map((d) => [d, n.personId ?? null] as const))), pns = [...owner.keys()].map((d) => d + PN);
  const { rows } = await pool.query(
    `SELECT c.account_id, c.jid FROM wa_accounts a JOIN wa_chats c ON c.account_id = a.id
      WHERE ${MINE} AND NOT c.is_group AND (c.jid = ANY($2::text[]) OR c.jid IN (SELECT al.lid FROM wa_jid_alias al WHERE al.account_id = a.id AND al.pn = ANY($2::text[])))`, [userId, pns]);
  const by = new Map<string, WaTalkDTO>();
  for (const t of (await talks(userId, rows, me, (p) => p && owner.get(p))).sort(byLast)) {
    const key = `${t.accountId}:${t.phone ? waSame(t.phone).sort()[0] : t.jid}`, same = by.get(key);
    // El mismo número en dos direcciones es un solo chat: queda el más reciente.
    if (same) { same.unread += t.unread; continue; }
    by.set(key, { ...plain(t), personId: (t.phone && owner.get(t.phone)) || null });
  }
  return [...by.values()];
}
/** Grupos de mis cuentas donde está alguno de esos números, y quiénes de ellos. */
async function groupsOf(userId: string, numbers: { address: string; personId?: string | null }[], limit: number): Promise<{ key: Key; name: string | null; who: Set<string>; participants: number }[]> {
  if (!numbers.length) return [];
  const id = new Map(numbers.flatMap((n) => waSame(n.address).map((d) => [d + PN, n.personId ?? n.address] as const)));
  const { rows } = await pool.query(
    `SELECT c.account_id, c.jid, c.name, c.participants, jsonb_array_length(c.members) AS size, array_agg(DISTINCT COALESCE(m->>'pn', al.pn, m->>'jid')) AS here
       FROM wa_accounts a JOIN wa_chats c ON c.account_id = a.id CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.members) = 'array' THEN c.members ELSE '[]'::jsonb END) m
       LEFT JOIN wa_jid_alias al ON m->>'pn' IS NULL AND al.account_id = c.account_id AND al.lid = m->>'jid'
      WHERE ${MINE} AND c.is_group AND COALESCE(m->>'pn', al.pn, m->>'jid') = ANY($2::text[])
      GROUP BY c.account_id, c.jid ORDER BY count(DISTINCT COALESCE(m->>'pn', al.pn, m->>'jid')) DESC, c.last_message_at DESC NULLS LAST LIMIT $3`, [userId, [...id.keys()], limit]);
  return rows.map((r) => ({ key: { account_id: r.account_id, jid: r.jid }, name: r.name, who: new Set((r.here as string[]).map((x) => id.get(x)!)), participants: r.participants ?? r.size ?? 0 }));
}

/** En qué chats hay WhatsApp que mostrar, para no preguntar uno por uno. */
export async function book(userId: string): Promise<WaBookDTO> {
  const accounts = await sourcesOf(userId);
  if (!accounts.some((a) => a.ready)) return { accounts: accounts.length, people: [], chats: [] };
  const [folks, chats] = await Promise.all([
    pool.query(
      `SELECT DISTINCT x.id FROM (SELECT person_id AS id FROM contact_addresses WHERE user_id = $1 AND channel = 'whatsapp' AND NOT rejected AND person_id IS NOT NULL
         UNION SELECT b.user_id FROM conversation_memberships a JOIN conversation_memberships b ON b.conversation_id = a.conversation_id AND b.removed_at IS NULL JOIN users u ON u.id = b.user_id AND u.profile_phone IS NOT NULL
                WHERE a.user_id = $1 AND a.removed_at IS NULL
         UNION SELECT b.user_id FROM organization_memberships a JOIN organization_memberships b ON b.org_id = a.org_id JOIN users u ON u.id = b.user_id AND u.profile_phone IS NOT NULL WHERE a.user_id = $1) x LIMIT 5000`, [userId]),
    pool.query(
      `SELECT DISTINCT x.id FROM (SELECT l.conversation_id AS id, l.account_id, l.jid FROM wa_chat_links l WHERE l.user_id = $1 AND l.state = 'linked'
         UNION SELECT unnest(ARRAY[c.linked_conversation_id, c.invite_conversation_id]), c.account_id, c.jid FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id AND a.user_id = $1
                WHERE c.linked_conversation_id IS NOT NULL OR c.invite_conversation_id IS NOT NULL) x
         JOIN wa_chats c ON c.account_id = x.account_id AND c.jid = x.jid JOIN wa_accounts a ON a.id = c.account_id WHERE x.id IS NOT NULL AND ${MINE} LIMIT 5000`, [userId])]);
  const numbers = await numbersOf(userId, (await knownAmong(userId, folks.rows.map((r) => r.id))).values()), owner = new Map(numbers.flatMap((n) => waSame(n.address).map((d) => [d + PN, n.personId] as const)));
  const { rows } = owner.size ? await pool.query(
    `SELECT DISTINCT COALESCE(al.pn, c.jid) AS pn FROM wa_accounts a JOIN wa_chats c ON c.account_id = a.id LEFT JOIN wa_jid_alias al ON al.account_id = c.account_id AND al.lid = c.jid
      WHERE ${MINE} AND NOT c.is_group AND COALESCE(al.pn, c.jid) = ANY($2::text[])`, [userId, [...owner.keys()]]) : { rows: [] };
  return { accounts: accounts.length, people: [...new Set(rows.map((r) => owner.get(r.pn)!))], chats: chats.rows.map((r) => r.id) };
}

export async function withPerson(userId: string, personId: string): Promise<WaWithDTO> {
  const who = await known(userId, personId), [accounts, numbers, me] = await Promise.all([sourcesOf(userId), numbersOf(userId, [who]), myName(userId)]);
  const [chats, common] = await Promise.all([chatsWith(userId, numbers, me), groupsOf(userId, numbers, 40)]);
  return { accounts, numbers, chats, groups: (await talks(userId, common.map((g) => g.key), me)).map((t) => ({ ...plain(t), common: 1 })).sort(byLast) };
}
/** Números de mi WhatsApp que tengo guardados con el nombre de esta persona. Se preguntan: dos personas se pueden llamar igual. */
export async function suggest(userId: string, personId: string): Promise<{ suggestions: { phone: string; name: string }[] }> {
  const who = await known(userId, personId), words = wordsOf(who.name);
  if (words.length < 2) return { suggestions: [] };
  const taken = new Set((await pool.query("SELECT address FROM contact_addresses WHERE user_id = $1 AND channel = 'whatsapp' AND (NOT rejected OR person_id = $2)", [userId, personId])).rows.flatMap((r) => waSame(r.address)));
  for (const n of [...await numbersOf(userId, [who])].map((x) => x.address)) for (const d of waSame(n)) taken.add(d);
  const seen = new Set<string>();
  return { suggestions: (await findContacts(userId, words[0]!, 400)).filter((c) => sameName(who.name, c.name) && !taken.has(c.phone) && !seen.has(c.phone) && seen.add(c.phone)).slice(0, 3).map((c) => ({ phone: c.phone, name: c.name })) };
}
const FOLD = (x: string) => `translate(lower(${x}), 'áéíóúàèìòùäëïöüâêîôûãõñç', 'aeiouaeiouaeiouaeiouaonc')`;
/** Mis contactos de WhatsApp por nombre o número. Quien tenga su chat bloqueado no sale. */
async function findContacts(userId: string, q: string, limit: number): Promise<WaContactDTO[]> {
  const text = wordsOf(q).join('%'), digits = q.replace(/\D/g, '');
  if (!text) return [];
  const { rows } = await pool.query(
    `SELECT k.pn, COALESCE(k.name, k.push_name) AS name, a.label, c.last_message_at FROM (
        SELECT k.account_id, k.name, k.push_name, CASE WHEN k.jid LIKE '%${PN}' THEN k.jid ELSE al.pn END AS pn FROM wa_contacts k LEFT JOIN wa_jid_alias al ON al.account_id = k.account_id AND al.lid = k.jid
         WHERE k.account_id IN (SELECT id FROM wa_accounts WHERE user_id = $1 AND removed_at IS NULL)
           AND (${FOLD("COALESCE(k.name, '') || ' ' || COALESCE(k.push_name, '')")} LIKE '%' || $2 || '%' OR ($3 <> '' AND length($3) >= 4 AND split_part(COALESCE(al.pn, k.jid), '@', 1) LIKE '%' || $3 || '%'))) k
       JOIN wa_accounts a ON a.id = k.account_id AND wa_account_visible(a.id) LEFT JOIN wa_chats c ON c.account_id = k.account_id AND c.jid = k.pn
      WHERE k.pn IS NOT NULL AND COALESCE(k.name, k.push_name) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM wa_chats l WHERE l.account_id = k.account_id AND (l.wa_locked IS TRUE OR l.hidden) AND (l.jid = k.pn OR l.jid IN (SELECT lid FROM wa_jid_alias x WHERE x.account_id = k.account_id AND x.pn = k.pn)))
      ORDER BY (k.name IS NOT NULL) DESC, c.last_message_at DESC NULLS LAST, name LIMIT $4`, [userId, text, digits, limit]);
  return rows.flatMap((r) => { const phone = digitsIn(r.pn); return phone ? [{ phone, name: r.name, accountLabel: r.label, lastAt: r.last_message_at ? new Date(r.last_message_at).toISOString() : null }] : []; });
}
export async function contacts(userId: string, q: string): Promise<{ people: WaContactDTO[] }> {
  const by = new Map<string, WaContactDTO>(), mine = new Set((await myPhones(userId)).flatMap(waSame));
  for (const c of await findContacts(userId, q, 60)) if (!by.has(c.phone) && !mine.has(c.phone)) by.set(c.phone, c);
  return { people: [...by.values()].slice(0, 20) };
}

/** Lo hablado por WhatsApp en un chat de chaggu: con la otra persona, o en los grupos que se pusieron aquí. */
export async function withChat(userId: string, conversationId: string): Promise<WaWithDTO> {
  const a = await conversationAccess(pool, userId, conversationId, 'read');
  if (a.oversight) throw notFound('Conversación');
  const [folks, links, own, accounts, me] = await Promise.all([
    pool.query(`SELECT m.user_id AS id, ${LETS_ANON('$1::uuid')} AS anon FROM conversation_memberships m WHERE m.conversation_id = $1 AND m.removed_at IS NULL AND m.user_id <> $2 LIMIT 500`, [conversationId, userId]),
    pool.query('SELECT account_id, jid, state FROM wa_chat_links WHERE user_id = $1 AND conversation_id = $2 ORDER BY created_at DESC LIMIT 200', [userId, conversationId]),
    pool.query('SELECT c.account_id, c.jid FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id WHERE a.user_id = $1 AND a.removed_at IS NULL AND (c.linked_conversation_id = $2 OR c.invite_conversation_id = $2)', [userId, conversationId]),
    sourcesOf(userId), myName(userId)]);
  const id = (k: Key) => `${k.account_id}|${k.jid}`, hidden = new Set(links.rows.filter((l) => l.state === 'hidden').map(id)), linked = new Set(links.rows.filter((l) => l.state === 'linked').map(id));
  const put = [...new Map([...links.rows.filter((l) => l.state === 'linked'), ...own.rows.filter((k) => !hidden.has(id(k)))].map((k) => [id(k), k as Key])).values()];
  const people = folks.rows[0]?.anon && a.kind !== 'direct' ? [] : [...(await knownAmong(userId, folks.rows.map((r) => r.id))).values()], numbers = await numbersOf(userId, people);
  // Un chat puesto a mano en el directo con alguien es de esa persona, aunque su número no esté en la libreta.
  const [placed, direct] = await Promise.all([talks(userId, put, me, () => (a.kind === 'direct' ? folks.rows[0]?.id : null)), a.kind === 'direct' ? chatsWith(userId, numbers, me) : []]);
  const key = (t: WaTalkDTO) => `${t.accountId}|${t.jid}`, here = new Map(placed.map((t) => [key(t), { ...plain(t), ...(linked.has(key(t)) ? { linked: true } : {}), ...(t.linkedTo === conversationId || t.invitedTo === conversationId ? { copied: true } : {}) } as WaTalkDTO]));
  for (const t of direct) if (!here.has(key(t)) && !hidden.has(key(t))) here.set(key(t), t);
  // Uno que parece ser el mismo grupo: están los mismos (dos o más) y no es una multitud donde coinciden por casualidad.
  const need = Math.min(2, people.length), maybe = need && numbers.length >= need ? (await groupsOf(userId, numbers, 12)).filter((g) => g.who.size >= need && g.participants <= Math.max(8, people.length * 3) && !here.has(id(g.key)) && !hidden.has(id(g.key))) : [];
  const size = new Map(maybe.map((g) => [id(g.key), g.who.size]));
  const groups = (await talks(userId, maybe.slice(0, a.kind === 'direct' ? 12 : 3).map((g) => g.key), me)).map((t) => ({ ...plain(t), common: size.get(key(t)) })).sort((x, y) => (y.common ?? 0) - (x.common ?? 0) || byLast(x, y));
  return { accounts, numbers, chats: [...here.values()].sort(byLast), groups };
}
/** Poner un chat de mi WhatsApp en un chat de chaggu, quitarlo, o dejarlo como estaba (null). No copia mensajes y solo lo veo yo. */
export async function setLink(userId: string, conversationId: string, input: z.infer<typeof WaTalkLinkInput>) {
  if ((await conversationAccess(pool, userId, conversationId, 'read')).oversight) throw notFound('Conversación');
  await ownChat(userId, input.accountId, input.jid);
  if (!input.state) { await pool.query('DELETE FROM wa_chat_links WHERE user_id = $1 AND conversation_id = $2 AND account_id = $3 AND jid = $4', [userId, conversationId, input.accountId, input.jid]); return { ok: true as const }; }
  if (input.state === 'linked' && (await pool.query("SELECT count(*)::int AS n FROM wa_chat_links WHERE user_id = $1 AND conversation_id = $2 AND state = 'linked'", [userId, conversationId])).rows[0].n >= 20) throw conflict('Puedes poner hasta 20 chats de WhatsApp en un chat');
  await pool.query(`INSERT INTO wa_chat_links (user_id, conversation_id, account_id, jid, state) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT (user_id, conversation_id, account_id, jid) DO UPDATE SET state = EXCLUDED.state, created_at = now()`, [userId, conversationId, input.accountId, input.jid, input.state]);
  return { ok: true as const };
}

/** Un grupo más grande que esto no dice quién trabaja en una relación. */
const CROWD = 60;
/** Un contacto o un grupo de mi WhatsApp es de esa empresa, no lo es, o queda como estaba. Es para mí: ni la empresa ni nadie más se entera. */
export async function setOrg(userId: string, { ref, orgId, state }: z.infer<typeof WaOrgInput>) {
  const group = ref.endsWith('@g.us');
  if (!(await pool.query('SELECT 1 FROM organizations WHERE id = $1', [orgId])).rowCount) throw notFound('Empresa');
  await tx(async (c) => {
    if (!group) {
      await c.query('DELETE FROM wa_contact_orgs WHERE user_id = $1 AND phone = ANY($2::text[]) AND ($3 OR org_id = $4)', [userId, waSame(ref), state === 'in', orgId]);
      if (state === 'in') await c.query('INSERT INTO wa_contact_orgs (user_id, phone, org_id) VALUES ($1,$2,$3)', [userId, ref, orgId]);
    }
    if (state === 'out' || (state && group)) await c.query('INSERT INTO wa_org_marks (user_id, org_id, ref, state) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, org_id, ref) DO UPDATE SET state = EXCLUDED.state', [userId, orgId, ref, state]);
    else await c.query('DELETE FROM wa_org_marks WHERE user_id = $1 AND org_id = $2 AND ref = ANY($3::text[])', [userId, orgId, group ? [ref] : waSame(ref)]);
  });
  return { ok: true as const };
}
/** Con quién he hablado que tengo guardado con el nombre de esa empresa, y los grupos que se llaman como ella: casi siempre son de ahí, pero se pregunta. */
async function namesakes(userId: string, company: string): Promise<WaMaybeDTO[]> {
  const like = brandOf(company).map((w) => `%${w}%`);
  if (!like.length) return [];
  const [folks, groups] = await Promise.all([
    pool.query(
      `SELECT DISTINCT ON (k.pn) k.pn AS ref, k.name, c.account_id, c.jid, c.last_message_at FROM (
          SELECT k.account_id, k.jid, COALESCE(k.name, k.push_name) AS name, CASE WHEN k.jid LIKE '%${PN}' THEN k.jid ELSE al.pn END AS pn FROM wa_contacts k JOIN wa_accounts x ON x.id = k.account_id AND x.user_id = $1
            LEFT JOIN wa_jid_alias al ON al.account_id = k.account_id AND al.lid = k.jid WHERE ${FOLD('COALESCE(k.name, k.push_name)')} LIKE ALL($2::text[])) k
         JOIN wa_chats c ON c.account_id = k.account_id AND c.jid IN (k.pn, k.jid) JOIN wa_accounts a ON a.id = c.account_id
        WHERE ${MINE} AND NOT c.is_group AND c.last_message_at IS NOT NULL AND k.pn IS NOT NULL ORDER BY k.pn, c.last_message_at DESC LIMIT 100`, [userId, like]),
    pool.query(
      `SELECT c.jid AS ref, c.jid, c.name, c.account_id, c.participants, c.last_message_at FROM wa_accounts a JOIN wa_chats c ON c.account_id = a.id
        WHERE ${MINE} AND c.is_group AND c.last_message_at IS NOT NULL AND ${FOLD('c.name')} LIKE ALL($2::text[]) ORDER BY c.last_message_at DESC LIMIT 100`, [userId, like])]);
  const row = (r: any, isGroup: boolean) => { const ref = isGroup ? r.ref as string : digitsIn(r.ref); return ref && namedAfter(r.name, company, isGroup) ? [{ ref, accountId: r.account_id as string, jid: r.jid as string, name: r.name as string, isGroup, participants: r.participants ?? null, at: new Date(r.last_message_at).toISOString() }] : []; };
  return [...groups.rows.flatMap((r) => row(r, true)), ...folks.rows.flatMap((r) => row(r, false))];
}
/**
 * La gente de una relación por WhatsApp: sus números y, de los grupos que son de esa relación, también quien no está en chaggu.
 * De la relación son los que puse en sus grupos o dije que eran de la empresa, aquellos donde hay dos o más de su gente, y los que se
 * llaman como ella si al menos hay uno.
 */
export async function around(userId: string, input: z.infer<typeof AroundInput>): Promise<WaAroundDTO> {
  const [accounts, folks, me, phones] = await Promise.all([sourcesOf(userId), knownAmong(userId, input.people), myName(userId), myPhones(userId)]);
  if (!accounts.some((a) => a.ready)) return { accounts, people: [], chats: [], groups: [] };
  const [marked, said, only] = input.orgs.length ? await Promise.all([
    pool.query('SELECT phone, org_id FROM wa_contact_orgs WHERE user_id = $1 AND org_id = ANY($2::uuid[])', [userId, input.orgs]).then((r) => r.rows),
    pool.query('SELECT ref, state FROM wa_org_marks WHERE user_id = $1 AND org_id = ANY($2::uuid[])', [userId, input.orgs]).then((r) => r.rows as { ref: string; state: 'in' | 'out' }[]),
    input.orgs.length === 1 ? pool.query('SELECT name FROM organizations WHERE id = $1', [input.orgs[0]]).then((r) => (r.rows[0]?.name as string | undefined) ?? null) : null]) : [[], [], null];
  const isOut = new Set(said.filter((x) => x.state === 'out').map((x) => x.ref)), isIn = said.filter((x) => x.state === 'in' && x.ref.endsWith('@g.us')).map((x) => x.ref);
  const numbers = await numbersOf(userId, folks.values()), have = new Set(numbers.flatMap((n) => waSame(n.address)));
  const all: { address: string; personId: string | null; orgId: string | null }[] = [...numbers.map((n) => ({ address: n.address, personId: n.personId, orgId: null })), ...marked.filter((m) => !have.has(m.phone)).map((m) => ({ address: m.phone, personId: null, orgId: m.org_id }))];
  // Los de mi empresa están en todos mis grupos: no hacen que uno sea de esta relación.
  const mineOrgs = new Set((await pool.query('SELECT org_id FROM organization_memberships WHERE user_id = $1', [userId])).rows.map((r) => r.org_id));
  const theirs = all.filter((n) => !n.personId || !mineOrgs.has(folks.get(n.personId)?.orgId ?? ''));
  const [chats, common, outside, put, alike] = await Promise.all([chatsWith(userId, all, me), groupsOf(userId, theirs, 40), outsideContacts(userId, 'whatsapp').then((l) => chatsWith(userId, [...l, ...input.phones.map((address) => ({ address }))], me)),
    input.chats.length || isIn.length ? pool.query(
      `SELECT DISTINCT c.account_id, c.jid FROM wa_chats c JOIN wa_accounts a ON a.id = c.account_id LEFT JOIN wa_chat_links l ON l.user_id = $1 AND l.account_id = c.account_id AND l.jid = c.jid AND l.conversation_id = ANY($2::uuid[])
        WHERE ${MINE} AND c.is_group AND (c.jid = ANY($3::text[]) OR (COALESCE(l.state, 'linked') = 'linked' AND (l.jid IS NOT NULL OR c.linked_conversation_id = ANY($2::uuid[]) OR c.invite_conversation_id = ANY($2::uuid[])))) LIMIT 40`, [userId, input.chats, isIn]).then((r) => r.rows as Key[]) : [],
    only ? namesakes(userId, only) : []]);
  const id = (k: Key) => `${k.account_id}|${k.jid}`, size = new Map(common.map((g) => [id(g.key), g.who.size]));
  const keys = [...new Map([...put, ...common.filter((g) => !isOut.has(g.key.jid) && g.participants <= CROWD && (g.who.size >= 2 || (!!only && namedAfter(g.name ?? '', only, true)))).map((g) => g.key)].map((k) => [id(k), k])).values()].slice(0, 40);
  const groups = (await talks(userId, keys, me)).filter((t) => t.isGroup).map((t) => ({ ...plain(t), common: size.get(`${t.accountId}|${t.jid}`) ?? 0 })).sort(byLast);

  const by = new Map<string, WaPersonDTO>(), alias = (d: string) => waSame(d).find((x) => by.has(x)) ?? d, mine = new Set(phones.flatMap(waSame));
  for (const n of all) by.set(n.address, { phone: n.address, name: n.personId ? folks.get(n.personId)!.name : null, personId: n.personId, orgId: n.orgId, chat: null, said: null, groups: 0 });
  for (const t of chats) {
    const p = t.phone && by.get(alias(t.phone));
    if (!p) continue;
    p.name ??= t.name; p.chat ??= { accountId: t.accountId, jid: t.jid };
    if (t.heard && t.heard.at > (p.said?.at ?? '')) p.said = { ...t.heard, accountId: t.accountId, jid: t.jid, group: null };
  }
  const name = new Map(groups.map((g) => [`${g.accountId}|${g.jid}`, g.name]));
  if (groups.length) {
    const args = [groups.map((g) => g.accountId), groups.map((g) => g.jid)];
    const [members, lately] = await Promise.all([
      pool.query(
        `SELECT x.pn, max(w.name) AS name, count(DISTINCT (x.acc, x.jid))::int AS n FROM (
            SELECT c.account_id AS acc, c.jid, COALESCE(m->>'pn', al.pn, m->>'jid') AS pn FROM unnest($1::uuid[], $2::text[]) AS k(acc, jid) JOIN wa_chats c ON c.account_id = k.acc AND c.jid = k.jid
             CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.members) = 'array' THEN c.members ELSE '[]'::jsonb END) m
             LEFT JOIN wa_jid_alias al ON m->>'pn' IS NULL AND al.account_id = c.account_id AND al.lid = m->>'jid') x
           LEFT JOIN LATERAL ${whoSql('x.acc', 'x.pn')} w ON true WHERE x.pn LIKE '%${PN}' GROUP BY x.pn LIMIT 600`, args),
      pool.query(
        `SELECT DISTINCT ON (COALESCE(al.pn, m.author_jid)) COALESCE(al.pn, m.author_jid) AS pn, m.author_name, left(m.body, 300) AS body, m.sent_at, m.account_id, m.chat_jid
           FROM unnest($1::uuid[], $2::text[]) AS k(acc, jid) JOIN wa_messages m ON m.account_id = k.acc AND m.chat_jid = k.jid AND NOT m.from_me AND m.author_jid IS NOT NULL AND m.sent_at > now() - interval '1 year' AND wa_chat_visible(m.account_id, m.chat_jid)
           LEFT JOIN wa_jid_alias al ON al.account_id = m.account_id AND al.lid = m.author_jid
          ORDER BY COALESCE(al.pn, m.author_jid), m.sent_at DESC LIMIT 600`, args)]);
    const person = (pn: string, who: string | null): WaPersonDTO | null => {
      const d = digitsIn(pn);
      if (!d || mine.has(d)) return null;
      const key = alias(d), p = by.get(key) ?? { phone: d, name: null, personId: null, orgId: null, chat: null, said: null, groups: 0 };
      p.name ??= who; by.set(p.phone, p);
      return p;
    };
    for (const m of members.rows) { const p = person(m.pn, m.name); if (p) p.groups += m.n; }
    for (const m of lately.rows) {
      const p = person(m.pn, m.author_name), at = new Date(m.sent_at).toISOString();
      if (p && at > (p.said?.at ?? '')) p.said = { at, text: m.body, accountId: m.account_id, jid: m.chat_jid, group: name.get(`${m.account_id}|${m.chat_jid}`) ?? null };
    }
  }
  // Ni los que ya salen, ni aquellos de quienes ya se sabe quién son o de qué empresa.
  const inKeys = new Set(keys.map((k) => k.jid)), refs = alike.filter((x) => !x.isGroup).flatMap((x) => waSame(x.ref));
  const settled = new Set(refs.length ? (await pool.query("SELECT address AS d FROM contact_addresses WHERE user_id = $1 AND channel = 'whatsapp' AND NOT rejected AND address = ANY($2::text[]) UNION SELECT phone FROM wa_contact_orgs WHERE user_id = $1 AND phone = ANY($2::text[])", [userId, refs])).rows.map((r) => r.d) : []);
  const maybe = [...new Map(alike.filter((x) => !isOut.has(x.ref) && (x.isGroup ? !inKeys.has(x.ref) : !waSame(x.ref).some((d) => by.has(d) || mine.has(d) || settled.has(d) || isOut.has(d)))).map((x) => [x.ref, x])).values()]
    .sort((a, b) => Number(b.isGroup) - Number(a.isGroup) || b.at.localeCompare(a.at)).slice(0, 12);
  return { accounts, people: [...by.values()].filter((p) => p.chat || p.said || p.groups || p.personId).sort((a, b) => (b.said?.at ?? '').localeCompare(a.said?.at ?? '')).slice(0, 400), chats, groups, ...(outside.length ? { outside } : {}), ...(maybe.length ? { maybe } : {}) };
}
