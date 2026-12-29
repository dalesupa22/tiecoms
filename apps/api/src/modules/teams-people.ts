/**
 * Teams de una persona, de un grupo o de una relación (CH140, docs/TEAMS.md › Con quién hablo): los chats de mi cuenta de trabajo, leídos
 * en vivo. Se entregan con la misma forma que los de WhatsApp (WaTalkDTO), que es como los pinta la app. Reglas:
 * - Nada se guarda. En memoria queda un rato la lista de chats, y un minuto lo último de los que se miran.
 * - Microsoft no deja consultar en bucle: se pide cuando alguien abre algo o vuelve a la ventana, nunca cada tantos segundos.
 * - De quién es cada cuenta de Teams está en mi libreta (contact-book.ts), por su id de Microsoft. Se sabe sola cuando su correo ya es de
 *   esa persona, o firma con su nombre desde el dominio de su empresa, y Microsoft confirma que ese dominio es de su organización: el
 *   correo de una cuenta de afuera lo escribe el administrador de allá y puede poner cualquiera. Si no se puede comprobar, se pregunta.
 * - Mirar la lista no marca nada como leído: eso pasa al abrir el chat (messages).
 * - Donde se puede escribir en anónimo no se busca por sus miembros: solo lo que uno puso a mano.
 */
import type { z } from 'zod';
import { TEAMS, emailDomain, isPersonalDomain, mainDomain, pendingIn, sameName, wordsOf, type AroundInput, type TeamsAccountDTO, type TeamsAroundDTO, type TeamsBookDTO, type TeamsLinkInput, type TeamsOwnerInput, type TeamsPersonDTO, type WaMessageDTO, type WaSourceDTO, type WaTalkDTO, type WaWithDTO } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { pool } from '../db.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { LETS_ANON } from './anon-rooms.ts';
import { atDomain, companyDomains, everyone, known, knownAmong, learnMails, learnTeams, mailsOf, reachOf, setTeams, teamsOwners, teamsRejected, whoSigns, type Known } from './contact-book.ts';
import { answeredIn, doneIn } from './owed.ts';
import { domainTenant } from './channel-access.ts';
import { api, connection, graph, onTeamsChange, teamsEnabled, withTeams, type Session } from './teams.ts';

/** Cuántos chats se miran (200 alcanza para meses) y cada cuánto se vuelve a leer la lista completa; mientras tanto, solo lo más reciente. */
const PAGE = 50, PAGES = 4, WHOLE = 15 * 60_000, SOON = 20_000;
/** Mensajes por página, y cuánto valen los últimos de un chat si no ha llegado nada nuevo. */
const MSGS = 30, KEPT = 60_000;
/** Cuántos mensajes de atrás se miran para saber si falta responder, y desde qué tamaño un grupo no dice quién trabaja en una relación. */
const TAIL = 8, CROWD = 25;
const MAX_TEXT = 20_000;

/** Los ids de chat son «19:…@thread.v2», «19:…@unq.gbl.spaces» o «48:notes». Nada de rutas ni consultas. */
export function validChatId(id: string): string {
  if (!/^\d{2}:[\w.\-:@]{1,300}$/.test(id)) throw badRequest('Chat de Teams inválido');
  return id;
}

// ---------- Texto ----------
const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
/** El cuerpo de un mensaje (HTML) a texto: las imágenes quedan como 📷, las menciones con su nombre y los emojis tal cual. */
export function teamsText(body: { contentType?: string; content?: string } | null | undefined): string {
  const raw = String(body?.content ?? '').slice(0, 200_000);
  if (body?.contentType !== 'html') return raw.trim().slice(0, MAX_TEXT);
  // Ninguna etiqueta tiene otra adentro: con [^<>] un texto raro no obliga a releerlo entero desde cada «<».
  return raw
    .replace(/<img\b[^<>]*>/gi, ' 📷 ').replace(/<emoji\b[^<>]*?\balt="([^"<>]*)"[^<>]*>/gi, '$1')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(?:p|div|tr|li|h[1-6]|blockquote)>/gi, '\n').replace(/<li\b[^<>]*>/gi, '• ').replace(/<[^<>]+>/g, '')
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]{1,8});/gi, (m, e: string) => {
      if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m;
    })
    .replace(/[ \t]{2,}/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_TEXT);
}
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const REACTS: Record<string, string> = { like: '👍', heart: '❤️', laugh: '😆', surprised: '😮', sad: '😢', angry: '😡' };
/** Un enlace a un archivo de Teams: vive en SharePoint, y allá se abre con la cuenta de cada quien. */
const link = (url: unknown): string | null => (typeof url === 'string' && /^https:\/\/[^\s"<>]+$/.test(url) ? url : null);

// ---------- La lista de mis chats ----------
interface Member { id: string; name: string | null; email: string | null; /** Su organización de Microsoft. */ tenant: string | null }
interface Chat {
  id: string; kind: 'one' | 'group' | 'meeting'; topic: string | null; /** Sin mí. */ members: Member[]; webUrl: string | null; readAt: string | null;
  last: { id: string; at: string; mine: boolean; by: string | null; name: string | null; text: string; /** Alguien entró, terminó una llamada: no lo dijo nadie. */ event: boolean } | null;
}
type Me = Omit<Session, 'access'>;
interface Shelf { me: Me; chats: Map<string, Chat>; at: number; whole: number; /** De quién ya se miró si se sabe quién es. */ looked: Set<string>; learning?: Promise<void> }
export function chatOf(c: any, me: Pick<Me, 'meId'>): Chat {
  const m = c.lastMessagePreview, by = m?.from?.user?.id ? String(m.from.user.id).toLowerCase() : null, mine = me.meId.toLowerCase();
  return {
    id: String(c.id), kind: c.chatType === 'oneOnOne' ? 'one' : c.chatType === 'meeting' ? 'meeting' : 'group', topic: c.topic ? flat(String(c.topic)).slice(0, 200) : null, webUrl: link(c.webUrl), readAt: c.viewpoint?.lastMessageReadDateTime ?? null,
    members: (Array.isArray(c.members) ? c.members : []).flatMap((x: any): Member[] => { const id = String(x?.userId ?? '').toLowerCase(); return !id || id === mine ? [] : [{ id, name: flat(String(x.displayName ?? '')) || null, email: String(x.email ?? '').toLowerCase() || null, tenant: x.tenantId ? String(x.tenantId).toLowerCase() : null }]; }),
    last: m?.createdDateTime ? { id: String(m.id), at: new Date(m.createdDateTime).toISOString(), mine: by === mine, by, name: m.from?.user?.displayName ?? null, event: !!m.messageType && m.messageType !== 'message', text: m.isDeleted ? 'Mensaje eliminado' : flat(teamsText(m.body)).slice(0, 300) } : null,
  };
}
interface Slot { shelf?: Shelf; busy?: Promise<Shelf>; tails: Map<string, Tail> }
const slots = new Map<string, Slot>(), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
onTeamsChange((userId) => { slots.delete(userId); });
function slotOf(userId: string): Slot {
  let s = slots.get(userId);
  if (!s) { if (slots.size >= 500) slots.delete(slots.keys().next().value!); slots.set(userId, s = { tails: new Map() }); }
  return s;
}
const read = (userId: string, old?: Shelf): Promise<Shelf> => withTeams(userId, async ({ access, ...me }) => {
  const all = !old || Date.now() - old.whole > WHOLE, chats = new Map(all ? [] : old.chats);
  let url: string | null = `${graph()}/me/chats?${new URLSearchParams({ $expand: 'members,lastMessagePreview', $top: String(PAGE), $orderby: 'lastMessagePreview/createdDateTime desc' })}`;
  for (let n = 0; url && n < (all ? PAGES : 1); n++) {
    let j: any;
    // La lista se puede pedir una vez por segundo. Si una página de más atrás falla, sirve lo que ya llegó.
    if (n) { await sleep(1_000); try { j = await api(access, url); } catch { break; } } else j = await api(access, url);
    for (const c of j.value ?? []) { const x = chatOf(c, me); chats.set(x.id, x); }
    const next: unknown = j['@odata.nextLink'];
    url = typeof next === 'string' && next.startsWith(`${graph()}/`) ? next : null;
  }
  return { me, chats, at: Date.now(), whole: all ? Date.now() : old.whole, looked: all ? new Set() : old.looked };
});
/** Mis chats, como estaban hace a lo sumo `ms`. Dos que preguntan a la vez esperan la misma respuesta. */
function shelfOf(userId: string, ms = SOON): Promise<Shelf> {
  const s = slotOf(userId);
  if (s.shelf && Date.now() - s.shelf.at < ms) return Promise.resolve(s.shelf);
  return (s.busy ??= read(userId, s.shelf).then((x) => (s.shelf = x)).finally(() => { s.busy = undefined; }));
}
/** Lo mismo, o nada si no tengo Teams conectado. Con el permiso vencido sí falla: hay que volver a conectarlo. */
const mine = async (userId: string, ms?: number): Promise<Shelf | null> => (teamsEnabled() && (await connection(userId)).status !== 'none' ? shelfOf(userId, ms) : null);
/** Los que puse a mano y son más viejos que la lista: se piden uno por uno. Si ya no estoy en uno, no vuelve. */
async function also(userId: string, sh: Shelf, ids: string[]): Promise<void> {
  const rest = ids.filter((id) => !sh.chats.has(id)).slice(0, 20);
  if (!rest.length) return;
  await withTeams(userId, async ({ access, ...me }) => { await Promise.all(rest.map(async (id) => { try { sh.chats.set(id, chatOf(await api(access, `${graph()}/chats/${encodeURIComponent(id)}?$expand=members,lastMessagePreview`), me)); } catch { /* ya no está */ } })); });
}

const titleOf = (c: Chat, me: Me) => { const n = c.members.flatMap((m) => (m.name ? [m.name] : [])); return c.topic || (n.length ? n.slice(0, 3).join(', ') + (n.length > 3 ? ` +${n.length - 3}` : '') : me.meName ?? 'Teams'); };
const unread = (c: Chat) => !!c.last && !c.last.mine && !c.last.event && (!c.readAt || Date.parse(c.readAt) < Date.parse(c.last.at));
const source = (me: Me): WaSourceDTO => ({ id: TEAMS, label: 'Teams', kind: 'business', status: 'connected', ready: true, sendEnabled: true, phone: null });
const talk = (sh: Shelf, c: Chat, more: Partial<WaTalkDTO> = {}): WaTalkDTO => {
  const one = c.kind === 'one', l = c.last && !c.last.event ? c.last : null;
  // Microsoft da hasta 25 miembros: con esos ya no se sabe cuántos son.
  return { accountId: TEAMS, accountLabel: 'Teams', accountKind: 'business', accountStatus: 'connected', sendEnabled: true, jid: c.id, name: titleOf(c, sh.me), isGroup: !one, participants: one || c.members.length >= CROWD - 1 ? null : c.members.length + 1, phone: null, personId: null, unread: unread(c) ? 1 : 0,
    last: l && { mine: l.mine, author: l.mine || one ? null : l.name, kind: 'text', text: l.text, at: l.at }, heard: one && l && !l.mine ? { at: l.at, text: l.text } : null, owed: null,
    ...(one && c.members[0] ? { owner: { id: c.members[0].id, email: c.members[0].email } } : {}), ...(c.webUrl ? { webUrl: c.webUrl } : {}), ...more };
};
const newest = (a: WaTalkDTO, b: WaTalkDTO) => (b.last?.at ?? '').localeCompare(a.last?.at ?? '');

// ---------- Quién es quién ----------
/** ¿Se puede creer en el correo de esas cuentas? En mi organización, sí. Afuera, solo si Microsoft dice que ese dominio es de la suya. */
async function vouched(me: Me, list: Iterable<Member>): Promise<(m: Member) => boolean> {
  const mine = me.tenantId?.toLowerCase(), ask = [...new Set([...list].flatMap((m) => (m.email && m.tenant && m.tenant !== mine ? [emailDomain(m.email)] : [])))].slice(0, 60);
  const of = new Map(await Promise.all(ask.map(async (d) => [d, await domainTenant(d)] as const)));
  return (m) => !!m.email && !!m.tenant && (m.tenant === mine || of.get(emailDomain(m.email)) === m.tenant);
}
/** Reconoce a quienes todavía no se habían mirado. Nunca pisa lo que ya decidí. */
async function learn(userId: string, sh: Shelf): Promise<void> {
  const fresh = new Map([...sh.chats.values()].flatMap((c) => (c.kind === 'meeting' ? [] : c.members.flatMap((m) => (m.email && !sh.looked.has(m.id) ? [[m.id, m] as const] : [])))));
  if (!fresh.size) return;
  const own = await teamsOwners(userId), ok = await vouched(sh.me, fresh.values()), list = [...fresh.values()].flatMap((m) => (!own.has(m.id) && ok(m) ? [{ ...m, email: m.email! }] : []));
  if (list.length) {
    const book = new Map((await pool.query("SELECT address, person_id FROM contact_addresses WHERE user_id = $1 AND channel = 'mail' AND person_id IS NOT NULL AND NOT rejected AND address = ANY($2::text[])", [userId, list.map((m) => m.email)])).rows.map((r) => [r.address as string, r.person_id as string]));
    const rest = list.filter((m) => !book.has(m.email)), first = new Map<string, Known[]>();
    for (const p of rest.length ? await everyone(userId) : []) { const w = wordsOf(p.name)[0], l = w && first.get(w); if (l) l.push(p); else if (w) first.set(w, [p]); }
    const like = new Map(rest.map((m) => [m.id, [...new Set(wordsOf(m.name ?? ''))].flatMap((w) => first.get(w) ?? []).filter((p) => p.orgId && sameName(p.name, m.name))]));
    const signs = await companyDomains(userId, [...new Set([...like.values()].flat().map((p) => p.orgId!))], true);
    await learnTeams(userId, list.flatMap((m) => { const id = book.get(m.email) ?? whoSigns(m, like.get(m.id) ?? [], signs)?.id; return id ? [{ personId: id, id: m.id }] : []; }));
  }
  for (const id of fresh.keys()) sh.looked.add(id);
}
/** De quién es cada cuenta de Teams que conozco. La ficha, el chat y la lista preguntan a la vez: se reconoce una sola vez. */
async function ownersOf(userId: string, sh: Shelf): Promise<Map<string, string>> {
  await (sh.learning ??= learn(userId, sh).finally(() => { sh.learning = undefined; }));
  return teamsOwners(userId);
}
const idsOf = (own: ReadonlyMap<string, string>, personId: string) => new Set([...own].flatMap(([id, p]) => (p === personId ? [id] : [])));

// ---------- Mensajes ----------
interface Msg extends WaMessageDTO { by: string | null; /** Ya le reaccioné. */ seen: boolean }
interface Tail { lastId: string | null; at: number; list: Promise<{ messages: Msg[]; hasMore: boolean }> }
export function messageOf(m: any, meId: string): Msg | null {
  if (m.messageType !== 'message' || m.deletedDateTime) return null;
  const by = m.from?.user?.id ? String(m.from.user.id).toLowerCase() : null, me = meId.toLowerCase(), body = teamsText(m.body), who = (r: any) => String(r.user?.user?.id ?? '').toLowerCase();
  const parts: any[] = Array.isArray(m.attachments) ? m.attachments : [], files = parts.filter((a) => a?.contentType === 'reference' && a.name).map((a) => ({ name: String(a.name).slice(0, 200), url: link(a.contentUrl) }));
  const reacts: any[] = Array.isArray(m.reactions) ? m.reactions : [];
  return {
    id: String(m.id), fromMe: by === me, by, author: m.from?.user?.displayName ?? m.from?.application?.displayName ?? null, sentAt: new Date(m.createdDateTime).toISOString(), body,
    // Una tarjeta de una app (una encuesta, un aviso de Planner) no tiene texto: se dice que está allá.
    kind: body || files.length ? 'text' : 'card', ...(files.length ? { files } : {}), seen: reacts.some((r) => who(r) === me),
    ...(reacts.length ? { reactions: reacts.map((r) => ({ emoji: REACTS[r.reactionType] ?? String(r.reactionType ?? '👍').slice(0, 16), name: r.user?.user?.displayName ?? (who(r) === me ? '✓' : '') })) } : {}),
  };
}
/** De los más nuevos hacia atrás, y se devuelven en orden de lectura. Una página de puros avisos no se muestra vacía: se sigue buscando. */
const fetchMessages = (userId: string, chatId: string, before?: string) => withTeams(userId, async (s) => {
  const out: Msg[] = [];
  let until = before, hasMore = true;
  for (let n = 0; hasMore && !out.length && n < 3; n++) {
    const q = new URLSearchParams({ $top: String(MSGS), $orderby: 'createdDateTime desc', ...(until ? { $filter: `createdDateTime lt ${until}` } : {}) });
    const j = await api(s.access, `${graph()}/chats/${encodeURIComponent(chatId)}/messages?${q}`), list: any[] = j.value ?? [];
    out.push(...list.flatMap((m) => messageOf(m, s.meId) ?? []));
    hasMore = list.length > 0 && !!j['@odata.nextLink'];
    if (list.length) until = new Date(list.at(-1).createdDateTime).toISOString();
  }
  return { messages: out.reverse(), hasMore };
});
/** Lo último de un chat. La ficha, el chat y «Sin responder» lo miran casi a la vez, y Microsoft deja pedirlo una vez por segundo. */
function tailOf(userId: string, c: Chat, fresh = false): Tail['list'] {
  const { tails } = slotOf(userId), had = tails.get(c.id), lastId = c.last?.id ?? null, age = had ? Date.now() - had.at : Infinity;
  if (had && (age < 2_000 || (!fresh && had.lastId === lastId && age < KEPT))) return had.list;
  for (const [id, x] of tails) if (Date.now() - x.at > KEPT) tails.delete(id);
  const list = fetchMessages(userId, c.id), mine: Tail = { lastId, at: Date.now(), list };
  tails.set(c.id, mine);
  list.catch(() => { if (tails.get(c.id) === mine) tails.delete(c.id); });
  return list;
}
/** Qué espera respuesta en esos chats de dos. `whole`: mirando los últimos mensajes y no solo el último, que puede ser un «gracias». */
async function due(userId: string, sh: Shelf, chats: readonly { c: Chat; name: string | null; personId?: string | null }[], whole: boolean): Promise<Map<string, NonNullable<WaTalkDTO['owed']>>> {
  const open = chats.filter(({ c }) => c.kind === 'one' && c.last && !c.last.mine);
  const [done, told] = await Promise.all([doneIn(userId, 'teams', open.map((x) => x.c.id)), answeredIn(userId, [...new Set(open.flatMap((x) => (x.personId ? [x.personId] : [])))])]);
  const out = new Map<string, NonNullable<WaTalkDTO['owed']>>();
  await Promise.all(open.map(async ({ c, name, personId }) => {
    const l = c.last!, near = l.event ? [] : [{ mine: false, at: l.at, text: l.text }];
    const tail = whole ? await tailOf(userId, c).then((p) => p.messages.slice(-TAIL).reverse().map((m) => ({ mine: m.fromMe, at: m.sentAt, text: m.body, seen: m.seen })), () => near) : near;
    const m = pendingIn(tail, [sh.me.meName, name], Math.max(done.get(c.id) ?? 0, (personId && told.get(personId)) || 0));
    if (m) out.set(c.id, { at: m.at, text: flat(m.text).slice(0, 300) });
  }));
  return out;
}

// ---------- Lo que se pide ----------
/** Si tengo Teams, con quién tengo chat y en qué chats de chaggu puse alguno: así se sabe dónde mostrarlo sin preguntar uno por uno. */
export async function book(userId: string): Promise<TeamsBookDTO> {
  const { available, status, accountEmail } = await connection(userId), base = { available, status, email: accountEmail, people: [] as string[], chats: [] as string[] };
  if (!available || status !== 'active') return base;
  const [sh, put] = await Promise.all([shelfOf(userId), pool.query("SELECT DISTINCT conversation_id FROM teams_chat_links WHERE user_id = $1 AND state = 'linked' LIMIT 5000", [userId])]);
  const own = await ownersOf(userId, sh);
  return { ...base, people: [...new Set([...sh.chats.values()].flatMap((c) => (c.kind === 'one' ? c.members.flatMap((m) => own.get(m.id) ?? []) : [])))], chats: put.rows.map((r) => r.conversation_id) };
}

const NOTHING: WaWithDTO = { accounts: [], numbers: [], chats: [], groups: [] };
export async function withPerson(userId: string, personId: string): Promise<WaWithDTO> {
  const who = await known(userId, personId), sh = await mine(userId);
  if (!sh) return NOTHING;
  const ids = idsOf(await ownersOf(userId, sh), personId), theirs = [...sh.chats.values()].filter((c) => c.kind !== 'meeting' && c.members.some((m) => ids.has(m.id))), one = theirs.filter((c) => c.kind === 'one');
  const owed = await due(userId, sh, one.map((c) => ({ c, name: who.name, personId })), true);
  return { accounts: [source(sh.me)], numbers: [], chats: one.map((c) => talk(sh, c, { personId, owed: owed.get(c.id) ?? null })).sort(newest), groups: theirs.filter((c) => c.kind === 'group').map((c) => talk(sh, c, { common: 1 })).sort(newest) };
}

/** Quién de mi Teams parece ser esa persona: escribe desde uno de sus correos o se llama igual. Se pregunta, y se dice si es de afuera. */
export async function suggest(userId: string, personId: string): Promise<{ suggestions: TeamsAccountDTO[] }> {
  const who = await known(userId, personId), sh = await mine(userId, WHOLE);
  if (!sh) return { suggestions: [] };
  const [own, saved, no] = await Promise.all([ownersOf(userId, sh), mailsOf(userId, [personId]), teamsRejected(userId, personId)]), mails = new Set(saved.get(personId) ?? []);
  const by = new Map<string, { m: Member; rank: number }>();
  for (const c of sh.chats.values()) for (const m of c.members) {
    if (!m.name || own.has(m.id) || no.has(m.id)) continue;
    const rank = (m.email && mails.has(m.email) ? 4 : sameName(who.name, m.name) ? 2 : 0) + (c.kind === 'one' ? 1 : 0);
    if (rank > 1 && rank > (by.get(m.id)?.rank ?? 0)) by.set(m.id, { m, rank });
  }
  const list = [...by.values()].sort((a, b) => b.rank - a.rank).slice(0, 3).map((x) => x.m), ok = await vouched(sh.me, list);
  return { suggestions: list.map((m) => ({ id: m.id, name: m.name!, email: m.email, loose: !ok(m) })) };
}
/** Esa cuenta es de esta persona, o no lo es. Si es, y su correo es de verdad, también queda en la libreta: con él se encuentra lo hablado por correo. */
export async function setOwner(userId: string, personId: string, { id, yes }: z.infer<typeof TeamsOwnerInput>) {
  const sh = await shelfOf(userId, WHOLE), m = [...sh.chats.values()].flatMap((c) => c.members).find((x) => x.id === id);
  if (!m) throw notFound('Cuenta de Teams');
  await setTeams(userId, personId, id, yes);
  if (yes && m.email && (await vouched(sh.me, [m]))(m)) await learnMails(userId, [{ personId, address: m.email }]);
  return { ok: true as const };
}

/** Lo hablado por Teams en un chat de chaggu: con la otra persona, o en los que se pusieron aquí. */
export async function withChat(userId: string, conversationId: string): Promise<WaWithDTO> {
  const a = await conversationAccess(pool, userId, conversationId, 'read');
  if (a.oversight) throw notFound('Conversación');
  const sh = await mine(userId);
  if (!sh) return NOTHING;
  const [folks, links, own] = await Promise.all([
    pool.query(`SELECT m.user_id AS id, ${LETS_ANON('$1::uuid')} AS anon FROM conversation_memberships m WHERE m.conversation_id = $1 AND m.removed_at IS NULL AND m.user_id <> $2 LIMIT 500`, [conversationId, userId]),
    pool.query('SELECT chat_id, state FROM teams_chat_links WHERE user_id = $1 AND conversation_id = $2 ORDER BY created_at DESC LIMIT 200', [userId, conversationId]), ownersOf(userId, sh)]);
  const direct = a.kind === 'direct', put = new Set<string>(links.rows.filter((l) => l.state === 'linked').map((l) => l.chat_id)), hidden = new Set<string>(links.rows.filter((l) => l.state === 'hidden').map((l) => l.chat_id));
  await also(userId, sh, [...put]);
  const people = folks.rows[0]?.anon && !direct ? new Map<string, Known>() : await knownAmong(userId, folks.rows.map((r) => r.id)), all = [...sh.chats.values()];
  const whose = (c: Chat) => new Set(c.members.flatMap((m) => { const id = own.get(m.id); return id && people.has(id) ? [id] : []; }));
  // Un chat puesto a mano en el directo con alguien es de esa persona, aunque su cuenta de Teams no esté en la libreta.
  const other = direct ? [...people.values()][0] : undefined, here = all.filter((c) => put.has(c.id) || (direct && c.kind === 'one' && !hidden.has(c.id) && whose(c).size > 0)), ids = new Set(here.map((c) => c.id));
  const owed = await due(userId, sh, here.map((c) => ({ c, name: other?.name ?? c.members[0]?.name ?? null, personId: other?.id })), true);
  // Uno que parece ser el mismo grupo: están los mismos (dos o más) y no es una multitud donde coinciden por casualidad.
  const need = Math.min(2, people.size), mails = need ? await mailsOf(userId, [...people.keys()]) : new Map<string, string[]>(), owner = new Map([...mails].flatMap(([id, l]) => l.map((m) => [m, id] as const)));
  const common = (c: Chat) => new Set([...whose(c), ...c.members.flatMap((m) => (m.email && owner.get(m.email)) || [])]).size;
  const maybe = !need ? [] : all.filter((c) => c.kind === 'group' && !ids.has(c.id) && !hidden.has(c.id) && c.members.length <= Math.max(8, people.size * 3)).map((c) => ({ c, n: common(c) })).filter((x) => x.n >= need);
  return {
    accounts: [source(sh.me)], numbers: [], chats: here.map((c) => talk(sh, c, { personId: c.kind === 'one' ? other?.id ?? null : null, owed: owed.get(c.id) ?? null, ...(put.has(c.id) ? { linked: true } : {}) })).sort(newest),
    groups: maybe.map(({ c, n }) => talk(sh, c, { common: n })).sort((x, y) => (y.common ?? 0) - (x.common ?? 0) || newest(x, y)).slice(0, direct ? 12 : 3),
  };
}
/** Un chat que sí es mío. Uno viejo no está en la lista: se pregunta por él. */
async function mineChat(userId: string, chatId: string): Promise<{ sh: Shelf; c: Chat }> {
  const id = validChatId(chatId), sh = await shelfOf(userId, WHOLE);
  if (!sh.chats.has(id)) await also(userId, sh, [id]);
  const c = sh.chats.get(id);
  if (!c) throw notFound('Chat de Teams');
  return { sh, c };
}
export const ownTeamsChat = async (userId: string, chatId: string): Promise<void> => { await mineChat(userId, chatId); };
/** Poner un chat de mi Teams en un chat de chaggu, quitarlo, o dejarlo como estaba (null). No copia mensajes y solo lo veo yo. */
export async function setLink(userId: string, conversationId: string, input: z.infer<typeof TeamsLinkInput>) {
  if ((await conversationAccess(pool, userId, conversationId, 'read')).oversight) throw notFound('Conversación');
  await ownTeamsChat(userId, input.chatId);
  if (!input.state) { await pool.query('DELETE FROM teams_chat_links WHERE user_id = $1 AND conversation_id = $2 AND chat_id = $3', [userId, conversationId, input.chatId]); return { ok: true as const }; }
  if (input.state === 'linked' && (await pool.query("SELECT count(*)::int AS n FROM teams_chat_links WHERE user_id = $1 AND conversation_id = $2 AND state = 'linked'", [userId, conversationId])).rows[0].n >= 20) throw conflict('Puedes poner hasta 20 chats de Teams en un chat');
  await pool.query(`INSERT INTO teams_chat_links (user_id, conversation_id, chat_id, state) VALUES ($1,$2,$3,$4)
    ON CONFLICT (user_id, conversation_id, chat_id) DO UPDATE SET state = EXCLUDED.state, created_at = now()`, [userId, conversationId, input.chatId, input.state]);
  return { ok: true as const };
}
/** Mis chats de Teams por nombre del chat o de quien está, para escoger cuál va con un grupo. Sin nada escrito, los más recientes. */
export async function chats(userId: string, q: string): Promise<{ chats: WaTalkDTO[] }> {
  const sh = await mine(userId), words = wordsOf(q);
  if (!sh) return { chats: [] };
  const hit = (c: Chat) => { const text = wordsOf([c.topic, ...c.members.flatMap((m) => [m.name, m.email])].filter(Boolean).join(' ')); return words.every((w) => text.some((x) => x.startsWith(w))); };
  return { chats: [...sh.chats.values()].filter((c) => c.members.length > 0 && (words.length || c.kind !== 'meeting') && hit(c)).map((c) => talk(sh, c)).sort(newest).slice(0, 30) };
}

/** Los mensajes de un chat, el más viejo primero. Abrirlo lo deja como leído también en Teams, igual que si se hubiera abierto allá. */
export async function messages(userId: string, chatId: string, before?: string): Promise<{ messages: WaMessageDTO[]; hasMore: boolean }> {
  const { sh, c } = await mineChat(userId, chatId), [page, own] = await Promise.all([before ? fetchMessages(userId, c.id, before) : tailOf(userId, c, true), ownersOf(userId, sh)]), last = page.messages.at(-1);
  if (!before && last) {
    if (last.sentAt > (c.last?.at ?? '')) c.last = { id: last.id, at: last.sentAt, mine: last.fromMe, by: last.by, name: last.author, text: flat(last.body).slice(0, 300), event: false };
    if (unread(c)) { c.readAt = new Date().toISOString(); void withTeams(userId, (s) => api(s.access, `${graph()}/chats/${encodeURIComponent(c.id)}/markChatReadForUser`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user: { id: s.meId, ...(s.tenantId ? { tenantId: s.tenantId } : {}) } }) })).catch(() => {}); }
  }
  return { messages: page.messages.map(({ by, seen: _, ...m }) => { const personId = by && own.get(by); return personId ? { ...m, personId } : m; }), hasMore: page.hasMore };
}
const escapeHtml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export async function send(userId: string, chatId: string, text: string): Promise<{ id: string }> {
  const { c } = await mineChat(userId, chatId);
  const m = await withTeams(userId, (s) => api(s.access, `${graph()}/chats/${encodeURIComponent(c.id)}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body: { contentType: 'html', content: escapeHtml(text).replace(/\r?\n/g, '<br>') } }) }));
  const at = new Date(m.createdDateTime ?? Date.now()).toISOString();
  c.last = { id: String(m.id), at, mine: true, by: null, name: null, text: flat(text).slice(0, 300), event: false }; c.readAt = at;
  slotOf(userId).tails.delete(c.id);
  return { id: String(m.id) };
}

/**
 * La gente de una relación por Teams: quienes están en mi libreta y, de los chats con dos o más de esa empresa, también quien no está en
 * chaggu. Para no pedirle a Microsoft chat por chat, lo que falta por responder se mira solo en lo último que se dijo.
 */
export async function around(userId: string, input: z.infer<typeof AroundInput>): Promise<TeamsAroundDTO> {
  const sh = await mine(userId);
  if (!sh) return { people: [], chats: [], groups: [] };
  const people = await knownAmong(userId, input.people), home = new Set([sh.me.meEmail].flatMap((m) => (m && !isPersonalDomain(emailDomain(m)) ? [mainDomain(emailDomain(m))] : [])));
  const [own, { domains, single }, links] = await Promise.all([ownersOf(userId, sh), reachOf(userId, people, input.orgs, home),
    input.chats.length ? pool.query("SELECT DISTINCT chat_id FROM teams_chat_links WHERE user_id = $1 AND conversation_id = ANY($2::uuid[]) AND state = 'linked' LIMIT 40", [userId, input.chats]).then((r) => r.rows.map((x) => x.chat_id as string)) : []]);
  await also(userId, sh, links);
  const put = new Set(links), who = (m: Member) => { const id = own.get(m.id); return id && people.has(id) ? id : null; };
  // De quien no sé quién es, solo si su correo es de esa empresa y Microsoft lo confirma: el nombre y el correo los puede escribir cualquiera.
  // Lo mismo en un chat que puse yo: ahí salen todos, pero sin un correo que no se pudo comprobar, porque con el correo se juntan las personas.
  const fits = (m: Member) => !own.has(m.id) && !!m.email && (single.has(m.email) || atDomain(m.email, domains)), ok = await vouched(sh.me, [...sh.chats.values()].flatMap((c) => c.members.filter((m) => put.has(c.id) || !!who(m) || fits(m))));
  const theirs = (m: Member) => !!who(m) || (fits(m) && ok(m));
  const by = new Map<string, TeamsPersonDTO>(), note = (m: Member) => { let p = by.get(m.id); if (!p) by.set(m.id, p = { id: m.id, name: m.name, email: ok(m) ? m.email : null, personId: who(m), jid: null, said: null, groups: 0 }); return p; };
  const one: { c: Chat; name: string | null; personId: string | null }[] = [], groups: WaTalkDTO[] = [];
  for (const c of sh.chats.values()) {
    const list = c.members.filter(theirs);
    if (c.kind === 'one') { if (list[0]) { one.push({ c, name: list[0].name, personId: who(list[0]) }); note(list[0]).jid = c.id; } }
    else if (put.has(c.id) || (c.kind === 'group' && list.length >= 2 && c.members.length < CROWD - 1)) { groups.push(talk(sh, c, { common: list.length })); for (const m of put.has(c.id) ? c.members : list) note(m).groups++; }
    else continue;
    const l = c.last, m = l && !l.mine && !l.event && c.members.find((x) => x.id === l.by), p = m && by.get(m.id);
    if (p && l.at > (p.said?.at ?? '')) p.said = { at: l.at, text: l.text, jid: c.id, group: c.kind === 'one' ? null : titleOf(c, sh.me) };
  }
  const owed = await due(userId, sh, one, false);
  return { people: [...by.values()].sort((a, b) => (b.said?.at ?? '').localeCompare(a.said?.at ?? '')).slice(0, 400), chats: one.map(({ c, personId }) => talk(sh, c, { personId, owed: owed.get(c.id) ?? null })).sort(newest).slice(0, 200), groups: groups.sort(newest).slice(0, 40) };
}
