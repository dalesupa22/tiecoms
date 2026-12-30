/**
 * Hilos de correo como chat (CH140, docs/CORREO.md › Hilos como chat): lo hablado por correo con una persona o con un grupo.
 * - Se lee en vivo del buzón de quien mira; no se guarda y nadie más lo ve.
 * - Chaggu no le dice a nadie el correo de otra persona: se busca solo por las direcciones que uno mismo guardó (contact_addresses).
 * - Donde se puede escribir en anónimo no se busca por sus miembros: ver un correo ahí diría quién está en ese grupo.
 */
import type { z } from 'zod';
import { MAIL_TWIN_MS, answerTo, asksFor, bouncedIn, cleanSnippet, cleanSubject, emailDomain, isAnswered, isPersonalDomain, isRecent, isRobot, mailTree, mainDomain, mayAsk, quoteFor, reSubject, sameMail, sameName, signatureOf, wordsOf } from '@tiecoms/contracts';
import type { AroundInput, MailAddressDTO, MailAroundDTO, MailBookDTO, MailPersonDTO, MailProvider, MailSign, MailSuggestDTO, MailThreadDTO, MailThreadFullDTO, MailThreadLinkInput, MailThreadListDTO, MailThreadReplyInput } from '@tiecoms/contracts';
import { conversationAccess } from '../access.ts';
import { pool } from '../db.ts';
import { ApiError, badRequest, conflict, notFound } from '../errors.ts';
import { LETS_ANON } from './anon-rooms.ts';
import { WORKED, atDomain, companyDomains, known, knownAmong, learnMails, listContacts, mailsOf, meet, namesOf, reachOf, whoSigns } from './contact-book.ts';
import { doneIn, owedRef } from './owed.ts';
import { PROVIDERS, accountsOf, addressed, checkFiles, forgetMail, fullFrom, fullThread, homeOf, mailEnabled, sendWith, threadItems, threadPeople, trailBelow, unwrapId, withNames, withProvider, wrapId, type Account, type Full, type OutFile, type ThreadHead, type Who } from './mailbox.ts';

const off = () => new ApiError(503, 'provider_unavailable', 'El correo todavía no está activo');

/** La libreta, con lo que hace falta para saber en qué chats hay correo que mostrar sin preguntarle nada al buzón. */
export async function book(userId: string): Promise<MailBookDTO> {
  const [contacts, accounts, chats] = await Promise.all([listContacts(userId), mailEnabled() ? accountsOf(userId) : [],
    pool.query("SELECT DISTINCT conversation_id AS id FROM mail_thread_links WHERE user_id = $1 AND state = 'linked' LIMIT 5000", [userId])]);
  return { contacts, chats: chats.rows.map((r) => r.id), accounts: accounts.length };
}

/**
 * Correos de mi buzón que firman con el nombre de esta persona y que todavía no guardé. El que además viene del dominio que su empresa
 * probó como suyo queda guardado (`added`); los demás se preguntan. Sale de mis correos, no de su cuenta en chaggu.
 */
export async function suggest(userId: string, personId: string): Promise<MailSuggestDTO> {
  if (!mailEnabled()) return { added: [], suggestions: [] };
  const who = await known(userId, personId);
  if (wordsOf(who.name).length < 2) return { added: [], suggestions: [] };
  const accounts = (await accountsOf(userId)).filter((a) => a.status === 'active');
  const { rows } = await pool.query("SELECT address FROM contact_addresses WHERE user_id = $1 AND channel = 'mail' AND (NOT rejected OR person_id = $2)", [userId, personId]);
  const skip = new Set<string>([...rows.map((r) => r.address as string), ...accounts.map((a) => a.email?.toLowerCase() ?? '')]);
  const [found, domains, others] = await Promise.all([
    Promise.all(accounts.map((a) => withProvider(userId, a.provider, (at) => PROVIDERS[a.provider].list(at, { provider: a.provider, box: 'all', from: who.name }), a).then((r) => r.items, () => []))),
    who.orgId ? companyDomains(userId, [who.orgId]) : new Map<string, string>(), colleaguesOf(userId, who.orgId)]);
  const times = new Map<string, { who: MailAddressDTO; n: number }>();
  for (const m of found.flat()) {
    if (!m.from || skip.has(m.from.email) || !sameName(who.name, m.from.name) || isRobot(m.from.email)) continue;
    const t = times.get(m.from.email) ?? { who: m.from, n: 0 };
    t.n++; times.set(m.from.email, t);
  }
  const list = [...times.values()].sort((x, y) => y.n - x.n).map((x) => x.who), sure = list.filter((x) => whoSigns(x, others, domains)?.id === personId);
  const added = await learnMails(userId, sure.map((x) => ({ personId, address: x.email })));
  return { added, suggestions: list.filter((x) => !added.some((c) => c.address === x.email)).slice(0, 3) };
}
/** Con quiénes se puede confundir alguien de esa empresa: la gente suya que conozco. */
async function colleaguesOf(userId: string, orgId: string | null) {
  if (!orgId) return [];
  const { rows } = await pool.query(`SELECT id FROM users WHERE primary_org_id = $1 AND ${WORKED('users')} LIMIT 2000`, [orgId]);
  return [...(await knownAmong(userId, rows.map((r) => r.id))).values()];
}

// ---------- Listas ----------
/** La página siguiente de cada buzón, por cuenta. El cliente la devuelve tal cual. */
type Cursor = Record<string, string>;
const packCursor = (c: Cursor) => (Object.keys(c).length ? Buffer.from(JSON.stringify(c)).toString('base64url') : null);
function readCursor(s: string | undefined): Cursor | null {
  if (!s) return null;
  try { const c = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')); if (c && typeof c === 'object' && Object.values(c).every((v) => typeof v === 'string')) return c; } catch {}
  throw badRequest('Página inválida');
}
const mineSet = (list: Account[]) => new Set(list.map((a) => a.email?.toLowerCase()).filter((x): x is string => !!x));
/** ¿Es de los nuestros? Una cuenta mía, o alguien con el correo de mi empresa. */
const usIn = (a: Account, mine: ReadonlySet<string>) => { const home = homeOf(a); return (email: string) => mine.has(email) || (!!home && mainDomain(emailDomain(email)) === home); };
/** Lo último lo escribió alguien de afuera, va para nosotros (no solo en copia) y pide algo. `until`: hasta cuándo dije «Ya está». */
function isOwed(last: { from: MailAddressDTO | null; to: readonly MailAddressDTO[]; at: string | null }, asks: (names: (string | null)[]) => boolean, us: (email: string) => boolean, until = 0): boolean {
  return !!last.from && !!last.at && Date.parse(last.at) > until && !us(last.from.email) && !isRobot(last.from.email) && isRecent(last.at) && last.to.some((p) => us(p.email)) && asks([last.from.name, ...last.to.map((p) => p.name)]);
}
interface Link { connection_id: string; thread_id: string; state: 'linked' | 'hidden' }
type Ask = NonNullable<MailThreadDTO['ask']>;
/** `asks`: quiénes esperan respuesta en ese hilo, de lo más reciente a lo más viejo. */
type Found = { t: MailThreadDTO; h: ThreadHead; a: Account; us: (email: string) => boolean; asks: Ask[] };
/**
 * El renglón de un hilo. En un hilo puede haber apartes (contracts/mail-tree.ts), y aquí interesa el de la gente de este chat: lo que Ana me
 * preguntó, y no lo que después le reenvié a Rosa; en el chat con Rosa, al revés. `near`: si en esa lista de personas están los del chat.
 */
interface Near { /** Cuáles direcciones de ahí son de cada persona del chat. */ of: (people: readonly MailAddressDTO[]) => string[][]; /** Cuántas personas deben estar. */ need: number }
function headDTO(a: Account, mine: ReadonlySet<string>, h: ThreadHead, near: Near, linked = false): Found {
  const us = usIn(a, mine), tree = mailTree(h.mails.map((m) => ({ ...m, at: m.date ?? new Date(0).toISOString(), body: m.snippet })), (e) => mine.has(e)), all = [tree.main, ...tree.asides], here = all.filter((c) => near.of(c.people).length >= near.need), people = h.people.filter((p) => !mine.has(p.email)), who = h.count === null || people.length > 1 ? near.of(people) : [];
  const mails = (here.length ? here : all).flatMap((c) => c.mails), last = mails.reduce((x, m) => (m.at >= x.at ? m : x)), from = last.from, isMine = !!from && mine.has(from.email);
  const asks = (here.length ? here : all).flatMap((c): Ask[] => { const m = c.last, snippet = cleanSnippet(m?.snippet ?? ''); return m?.from && isOwed(m, (names) => mayAsk(snippet, names), us) && !isAnswered(tree, c, us) ? [{ from: m.from, snippet, at: m.at }] : []; }).sort((x, y) => y.at.localeCompare(x.at));
  return { h, a, us, asks, t: {
    provider: a.provider, id: wrapId(a, h.id), accountEmail: a.email, subject: h.subject, mails: h.count, people,
    last: { from, mine: isMine, ours: !isMine && !!from && us(from.email), snippet: cleanSnippet(last.snippet), at: last.at }, unread: h.unread && !(h.last.from && mine.has(h.last.from.email)), owed: false, ...(tree.asides.length && h.count !== null ? { here: (here.length ? here : all).map((c) => c.id && wrapId(a, c.id)) } : {}), ...(who.length >= near.need ? { near: { people: who, need: near.need } } : {}), ...(linked ? { linked } : {}),
  } };
}
/** Quién espera, sin contar lo que dejé en «Ya está». */
function waiting({ t, asks }: Found, until: number): void {
  const [ask] = asks.filter((x) => Date.parse(x.at) > until);
  t.owed = !!ask;
  if (ask && ask.at !== t.last.at) t.ask = ask; else delete t.ask;
}
/** El mismo hilo en dos cuentas mías: igual asunto (se mira antes) y un correo que está en las dos. */
const twins = (x: Found, y: Found) => x.a.id !== y.a.id && x.h.says.some((s) => y.h.says.some((z) => sameMail(s, z)));
/** Cuál se deja: el que puse a mano, el que va más adelante, el más completo, o el de la cuenta desde la que escribí o a la que iba. */
function better(x: Found, y: Found): boolean {
  const ahead = Date.parse(x.t.last.at) - Date.parse(y.t.last.at), own = (f: Found) => { const me = f.a.email?.toLowerCase(); return f.h.last.from?.email === me ? 2 : f.h.last.to.some((p) => p.email === me) ? 1 : 0; };
  const order = [Number(!!x.t.linked) - Number(!!y.t.linked), Math.abs(ahead) > MAIL_TWIN_MS ? ahead : 0, x.h.count && y.h.count ? x.h.count - y.h.count : 0, own(x) - own(y)];
  return (order.find((n) => n !== 0) ?? 0) > 0;
}
/** Un hilo que me llegó a dos cuentas sale una sola vez, y si lo quité de un chat no vuelve por la otra. */
function onceEach(found: Found[], hidden: Found[]): Found[] {
  const by = new Map<string, Found[]>(), subject = (f: Found) => cleanSubject(f.h.subject).toLowerCase(), gone = hidden.map((f) => [subject(f), f] as const);
  for (const f of found) {
    const key = subject(f), same = by.get(key) ?? [], i = same.findIndex((x) => twins(x, f));
    if (!f.t.linked && gone.some(([k, g]) => k === key && twins(g, f))) continue;
    if (i < 0) same.push(f);
    else { const [keep, drop] = better(f, same[i]!) ? [f, same[i]!] : [same[i]!, f]; keep.t.unread &&= drop.t.unread; same[i] = keep; }
    by.set(key, same);
  }
  return [...by.values()].flat();
}

async function collect(userId: string, who: Who, keep: (h: ThreadHead) => boolean, links: Link[], page?: string): Promise<Pick<MailThreadListDTO, 'threads' | 'next' | 'failed' | 'accounts'> & { found: Found[]; mine: ReadonlySet<string> }> {
  const accounts = await accountsOf(userId), mine = mineSet(accounts), cursor = readCursor(page), next: Cursor = {}, failed: MailThreadListDTO['failed'] = [], away: Found[] = [];
  const wanted = who.people.map((l) => new Set(l)), near: Near = { need: who.together ? 2 : 1, of: (l) => wanted.map((w) => l.flatMap((p) => (w.has(p.email) || w.has(mainDomain(emailDomain(p.email))) ? [p.email] : []))).filter((x) => x.length) };
  const lists = await Promise.all(accounts.map(async (a): Promise<Found[]> => {
    const own = links.filter((l) => l.connection_id === a.id), hidden = new Set(own.filter((l) => l.state === 'hidden').map((l) => l.thread_id)), put = own.filter((l) => l.state === 'linked').map((l) => l.thread_id);
    try {
      return await withProvider(userId, a.provider, async (at) => {
        const [found, extra] = await Promise.all([
          who.people.length && (!cursor || cursor[a.id]) ? PROVIDERS[a.provider].threads(at, who, cursor?.[a.id] ?? null) : null,
          put.length && !cursor ? PROVIDERS[a.provider].heads(at, put) : [],
        ]);
        if (found?.next) next[a.id] = found.next;
        // El proveedor busca por parecido: solo pasa el hilo donde de verdad están esas direcciones.
        for (const h of found?.threads ?? []) if (hidden.has(h.id)) away.push(headDTO(a, mine, h, near));
        return [...extra.map((h) => headDTO(a, mine, h, near, true)), ...(found?.threads ?? []).filter((h) => !put.includes(h.id) && !hidden.has(h.id) && keep(h)).map((h) => headDTO(a, mine, h, near))];
      }, a);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      failed.push({ provider: a.provider, email: a.email, code: e.code });
      return [];
    }
  }));
  const found = onceEach(lists.flat(), away).sort((x, y) => y.t.last.at.localeCompare(x.t.last.at)), due = found.filter((x) => x.asks.length);
  const done = await doneIn(userId, 'mail', due.map((x) => owedRef(x.a.id, x.h.id)));
  for (const x of due) waiting(x, done.get(owedRef(x.a.id, x.h.id)) ?? 0);
  return { threads: found.map((x) => x.t), next: packCursor(next), failed, accounts: accounts.length, found, mine };
}
/** A quién ya no le llega: su dirección no existe y no ha vuelto a escribir desde ella. */
function bouncesIn(found: Found[]): { email: string; at: string }[] {
  const by = new Map<string, string>(), wrote = new Map<string, string>(), here = new Set(found.flatMap(({ h }) => h.people.map((p) => p.email)));
  for (const { h } of found) for (const x of h.says) {
    if (x.at > (wrote.get(x.email) ?? '')) wrote.set(x.email, x.at);
    for (const e of bouncedIn(x.email, x.snippet)) if (here.has(e) && x.at > (by.get(e) ?? '')) by.set(e, x.at);
  }
  return [...by].filter(([e, at]) => at > (wrote.get(e) ?? '')).map(([email, at]) => ({ email, at }));
}
function listOf({ threads, next, failed, accounts, found }: Awaited<ReturnType<typeof collect>>, known: number, others: number): MailThreadListDTO {
  const bounced = bouncesIn(found);
  return { threads, next, failed, accounts, known, others, ...(bounced.length ? { bounced } : {}) };
}
const linksOf = async (userId: string, conversationId: string): Promise<Link[]> =>
  (await pool.query('SELECT connection_id, thread_id, state FROM mail_thread_links WHERE user_id = $1 AND conversation_id = $2 ORDER BY created_at DESC LIMIT 300', [userId, conversationId])).rows;

/** Lo hablado por correo con una persona. */
export async function withPerson(userId: string, personId: string, page?: string): Promise<MailThreadListDTO> {
  if (!mailEnabled()) throw off();
  await known(userId, personId);
  const list = (await mailsOf(userId, [personId])).get(personId) ?? [];
  return listOf(await collect(userId, { people: list.length ? [list] : [], together: false }, (h) => h.people.some((p) => list.includes(p.email)), [], page), list.length ? 1 : 0, 1);
}
/**
 * Lo hablado por correo con un grupo: hilos donde está más de una persona del grupo (además de mí). Si en el grupo hay gente de otra
 * empresa, al menos una debe ser de afuera: si no, saldría todo lo que hablo con mis compañeros. Más los hilos que puse a mano.
 */
export async function withChat(userId: string, conversationId: string, page?: string): Promise<MailThreadListDTO> {
  if (!mailEnabled()) throw off();
  const a = await conversationAccess(pool, userId, conversationId, 'read');
  if (a.oversight) throw notFound('Conversación');
  const { rows } = await pool.query(
    `SELECT u.id, u.primary_org_id IS DISTINCT FROM (SELECT primary_org_id FROM users WHERE id = $2) AS outside, ${LETS_ANON('$1::uuid')} AS anon
       FROM conversation_memberships m JOIN users u ON u.id = m.user_id AND ${WORKED('u')} AND u.kind = 'human'
      WHERE m.conversation_id = $1 AND m.removed_at IS NULL AND m.user_id <> $2 LIMIT 500`, [conversationId, userId]);
  const links = await linksOf(userId, conversationId);
  if (a.kind === 'direct') {
    const other = rows[0]?.id as string | undefined, list = other ? (await mailsOf(userId, [other])).get(other) ?? [] : [];
    return listOf(await collect(userId, { people: list.length ? [list] : [], together: false }, (h) => h.people.some((p) => list.includes(p.email)), links, page), list.length ? 1 : 0, rows.length);
  }
  const by = rows[0]?.anon ? new Map<string, string[]>() : await mailsOf(userId, rows.map((r) => r.id));
  const need = Math.min(2, rows.length), mixed = rows.some((r) => r.outside), outside = new Set(rows.filter((r) => r.outside).map((r) => r.id as string));
  const keep = (h: ThreadHead) => {
    const here = [...by].filter(([, list]) => h.people.some((p) => list.includes(p.email))).map(([id]) => id);
    return here.length >= need && (!mixed || here.some((id) => outside.has(id)));
  };
  const enough = by.size >= need && by.size > 0;
  return listOf(await collect(userId, { people: enough ? [...by.values()] : [], together: need > 1 }, keep, links, page), by.size, rows[0]?.anon ? 0 : rows.length);
}

/** Con más gente que esto en un correo, quien solo está en copia no dice nada de la relación. */
const CROWD = 40;
/** Cuántas direcciones caben en una búsqueda. */
const MAX_TERMS = 40;
/**
 * Los correos de una relación y toda la gente que está en ellos, aunque no esté en chaggu. Se busca por el correo de la empresa (el que
 * ella probó, o el de las direcciones que guardé de su gente) y por los correos personales guardados. De quien no está en chaggu se pide
 * por sus direcciones (`emails`), y de su empresa, por sus dominios (`domains`): uno personal o el mío no, porque saldría todo mi buzón.
 * Lo que manda un sistema y la publicidad vienen marcados (`auto`): existen, pero no son gente ni esperan respuesta. Lo de alguien que
 * guardé nunca es publicidad, aunque Gmail lo crea.
 */
export async function around(userId: string, input: z.infer<typeof AroundInput>): Promise<MailAroundDTO> {
  if (!mailEnabled()) throw off();
  const people = await knownAmong(userId, input.people), accounts = await accountsOf(userId), home = new Set(accounts.map(homeOf).filter((x): x is string => !!x)), own = mineSet(accounts);
  const [{ saved, sign, domains, single }, links] = await Promise.all([reachOf(userId, people, input.orgs, home),
    input.chats.length ? pool.query("SELECT DISTINCT connection_id, thread_id, state FROM mail_thread_links WHERE user_id = $1 AND conversation_id = ANY($2::uuid[]) AND state = 'linked' LIMIT 100", [userId, input.chats]).then((r) => r.rows as Link[]) : []]);
  for (const x of input.domains.map(mainDomain)) if (!isPersonalDomain(x) && !home.has(x)) domains.add(x);
  for (const x of input.emails) if (!own.has(x)) single.add(x);
  const terms = [...domains, ...single].slice(0, MAX_TERMS), theirs = (h: ThreadHead) => h.people.filter((p) => single.has(p.email) || atDomain(p.email, domains));
  const r = await collect(userId, { people: terms.length ? [terms] : [], together: false }, (h) => theirs(h).length > 0, links, input.page);
  // Quién es cada quien en chaggu: lo que ya guardé y, abajo, lo que se sabe seguro por su nombre y el correo de su empresa.
  const here = [...new Set(r.found.flatMap(({ h }) => h.people.map((p) => p.email)))];
  const book = new Map<string, string | null>(here.length ? (await pool.query(`SELECT substr(outside, 3) AS address, NULL::uuid AS person_id FROM contact_addresses WHERE user_id = $1 AND outside = ANY($3::text[])
    UNION ALL SELECT address, person_id FROM contact_addresses WHERE user_id = $1 AND channel = 'mail' AND NOT rejected AND address = ANY($2::text[])`, [userId, here, here.map((x) => `m:${x}`)])).rows.map((x) => [x.address, x.person_id]) : []);
  for (const { t, h } of r.found) if (!t.linked && !h.says.some((x) => book.has(x.email)) && (h.promo || theirs(h).every((p) => isRobot(p.email)))) { t.auto = true; t.owed = false; delete t.ask; }

  const by = new Map<string, MailPersonDTO>();
  for (const { t, h, us } of r.found) for (const p of h.people) {
    const robot = isRobot(p.email), auto = robot || !!t.auto;
    // El robot de esta empresa se nombra aparte; el del calendario o el que avisa un rebote no son de nadie.
    if (r.mine.has(p.email) || (robot && !single.has(p.email) && !atDomain(p.email, domains))) continue;
    const said = h.says.find((x) => x.email === p.email), old = by.get(p.email);
    if (!said && !old && h.people.length > CROWD) continue;
    const who = old ?? { email: p.email, name: p.name, personId: null, ours: us(p.email), threads: 0, said: null, ...(auto ? { auto } : {}) };
    // Quien manda publicidad y además me escribe es alguien.
    if (!auto) delete who.auto;
    who.name ??= p.name; who.threads++;
    if (said && (!who.said || said.at > who.said.at)) who.said = { at: said.at, snippet: cleanSnippet(said.snippet), subject: t.subject, provider: t.provider, threadId: t.id };
    by.set(p.email, who);
  }
  for (const p of by.values()) p.personId = book.get(p.email) ?? null;
  const sure = [...by.values()].flatMap((p) => { const who = p.personId || p.ours || p.auto ? null : whoSigns(p, people.values(), sign); return who ? [{ personId: who.id, address: p.email }] : []; });
  for (const c of await learnMails(userId, sure)) by.get(c.address)!.personId = c.personId;
  return { ...listOf(r, saved.size, people.size), domains: [...domains], people: [...by.values()].sort((a, b) => Number(!!a.auto) - Number(!!b.auto) || (b.said?.at ?? '').localeCompare(a.said?.at ?? '') || b.threads - a.threads).slice(0, 300) };
}

/** Poner un hilo en un chat, quitarlo de los que salen solos, o dejarlo como estaba (null). Solo cambia lo que yo veo. */
export async function setLink(userId: string, conversationId: string, input: z.infer<typeof MailThreadLinkInput>) {
  const access = await conversationAccess(pool, userId, conversationId, 'read');
  if (access.oversight) throw notFound('Conversación');
  const { account, raw } = await unwrapId(userId, input.provider, input.threadId);
  if (!input.state) await pool.query('DELETE FROM mail_thread_links WHERE user_id = $1 AND conversation_id = $2 AND connection_id = $3 AND thread_id = $4', [userId, conversationId, account.id, raw]);
  else {
    if (input.state === 'linked') {
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM mail_thread_links WHERE user_id = $1 AND conversation_id = $2 AND state = 'linked'", [userId, conversationId]);
      if (rows[0].n >= 50) throw conflict('Puedes poner hasta 50 correos en un chat');
    }
    await pool.query(
      `INSERT INTO mail_thread_links (user_id, conversation_id, connection_id, thread_id, state) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (user_id, conversation_id, connection_id, thread_id) DO UPDATE SET state = EXCLUDED.state, created_at = now()`, [userId, conversationId, account.id, raw, input.state]);
  }
  return { ok: true as const };
}

// ---------- Un hilo ----------
/** Un hilo abierto, con lo de cada círculo: quiénes están, a quién le llega lo que se conteste ahí y sobre cuál correo. */
async function open(userId: string, provider: MailProvider, id: string, fresh = false) {
  if (!mailEnabled()) throw off();
  const { account, raw } = await unwrapId(userId, provider, id);
  const { mails, cut } = await fullThread(userId, account, raw, fresh);
  if (!mails.length) throw notFound('Correo');
  const mine = mineSet(await accountsOf(userId)), { items, tree } = threadItems(account, mails, mine), ours = new Set(items.filter((i) => i.ours).map((i) => i.from.email));
  const ref = owedRef(account.id, raw), until = (await doneIn(userId, 'mail', [ref])).get(ref), us = usIn(account, mine), by = new Map(mails.map((m) => [m.id, m]));
  const circles = [tree.main, ...tree.asides].map((c) => {
    const base = by.get(c.base!.id)!, last = by.get(c.last!.id)!, said = items.find((i) => i.id === last.id), who = answerTo(tree, c, (e) => ours.has(e));
    const owed = !!said && isOwed({ from: last.from, to: last.to, at: last.date }, (names) => asksFor(said.text, names), us, until) && !isAnswered(tree, c, us);
    return { id: c.id, people: c.people, of: c.of, fwd: c.fwd, base, ring: c, lastId: c.mails.at(-1)!.id, reply: who && { ...who, subject: reSubject(base.subject || '') }, owed, ask: owed ? last.id : null };
  });
  return { account, raw, mails, cut, mine, items, tree, by, circles, front: circles.find((c) => c.id === tree.front)! };
}
/** Con qué cargo y teléfono firma cada quien de afuera, lo más reciente que haya dicho. Muchas firmas son una imagen: de esas, nada. */
function signsOf(mails: Full[], mine: ReadonlySet<string>): Record<string, MailSign> {
  const by = new Map<string, MailSign>();
  for (const m of [...mails].reverse()) {
    const e = m.from?.email, had = e ? by.get(e) : undefined;
    if (!e || mine.has(e) || isRobot(e) || (had?.role && had.phones.length)) continue;
    const s = signatureOf(m.body, m.from!.name);
    if (s.role || s.phones.length) by.set(e, { role: had?.role ?? s.role, phones: had?.phones.length ? had.phones : s.phones });
  }
  return Object.fromEntries(by);
}
export async function getThread(userId: string, provider: MailProvider, id: string, fresh = false): Promise<MailThreadFullDTO> {
  const t = await open(userId, provider, id, fresh), signs = signsOf(t.mails, t.mine), people = threadPeople(t.mails).filter((p) => !t.mine.has(p.email));
  // Quien ya está en chaggu sale con su cara y su ficha. Si no se pudo averiguar, el hilo se lee igual.
  const met = await meet(userId, people).catch(() => false), wrap = (x: string) => wrapId(t.account, x);
  return {
    provider, id, accountEmail: t.account.email, subject: t.mails[0]!.subject, mails: t.mails.length, people,
    items: t.items.map((i) => ({ ...i, id: wrap(i.id), ...(i.aside ? { aside: wrap(i.aside) } : {}), ...(i.re ? { re: wrap(i.re) } : {}), ...(i.quoted ? { quoted: i.quoted.map((q) => (q.id ? { ...q, id: wrap(q.id) } : q)) } : {}) })),
    cut: t.cut, reply: t.front.reply, lastId: wrap(t.circles[0]!.lastId), owed: t.circles.some((c) => c.owed),
    ...(t.circles.length > 1 ? { circles: t.circles.map(({ base: _b, ring: _r, fwd, ask, ...c }) => ({ ...c, id: c.id && wrap(c.id), of: c.of && wrap(c.of), lastId: wrap(c.lastId), ...(fwd ? { fwd: true as const } : {}), ...(ask ? { ask: wrap(ask) } : {}) })) } : t.front.ask ? { ask: wrap(t.front.ask) } : {}),
    ...(t.front.id ? { front: wrap(t.front.id) } : {}), ...(Object.keys(signs).length ? { signs } : {}), ...(met ? { met } : {}),
  };
}
/** Un archivo de un correo de mi buzón, por su puesto en el correo: Gmail le cambia el id cada vez que se lee. */
export async function threadFile(userId: string, provider: MailProvider, messageId: string, n: number) {
  if (!mailEnabled()) throw off();
  const { account, raw } = await unwrapId(userId, provider, messageId), info = (await fullFrom(userId, account, raw)).attachments[n];
  if (!info) throw notFound('Adjunto');
  if (info.size > 25 * 1024 * 1024) throw new ApiError(413, 'attachment_too_large', 'Este adjunto pesa más de 25 MB. Ábrelo desde el correo.');
  const { bytes } = await withProvider(userId, provider, (at) => PROVIDERS[provider].attachment(at, raw, info.id), account);
  return { bytes, name: info.name, contentType: info.contentType || 'application/octet-stream' };
}
const moved = () => new ApiError(409, 'recipients_changed', 'Cambió quiénes están en el correo. Revisa a quién le llega y envíalo otra vez.');
/** El círculo donde se contesta. `on` es un correo de ese círculo: si mientras tanto cambió cómo va el hilo, manda dónde quedó ese correo. */
async function circleOf(userId: string, provider: MailProvider, t: Awaited<ReturnType<typeof open>>, on: string | null | undefined) {
  if (on === undefined) return t.front;
  if (on === null) return t.circles[0]!;
  const { account, raw } = await unwrapId(userId, provider, on), place = account.id === t.account.id ? t.tree.place.get(raw) : undefined;
  if (!place) throw moved();
  return t.circles.find((c) => c.id === place.aside)!;
}
/**
 * Responder en el mismo hilo: a todos, a los de un aparte, o a quienes yo haya dejado. Se vuelve a leer antes de salir: si ya no le llega a
 * quienes se mostró, no sale. A quien va en copia oculta no lo ve nadie más, tampoco en los correos que sigan.
 */
export async function replyThread(userId: string, provider: MailProvider, id: string, input: z.infer<typeof MailThreadReplyInput>, attached: OutFile[] = []) {
  const files = checkFiles(input.body, attached), t = await open(userId, provider, id, true), { reply, base, ring } = await circleOf(userId, provider, t, input.on);
  if (!reply) throw new ApiError(400, 'no_recipient', 'Este correo no tiene a quién responder');
  const real = new Set([...reply.to, ...reply.cc].map((p) => p.email)), shown = new Set(input.recipients.map((e) => e.toLowerCase()));
  if (real.size !== shown.size || [...real].some((e) => !shown.has(e))) throw moved();
  const emails = (l: MailAddressDTO[]) => l.map((p) => p.email);
  const list = { to: input.to ?? emails(reply.to), cc: input.cc ?? emails(reply.cc), bcc: input.bcc };
  // Con el nombre que se mostró o, si no vino, con el que firma en el hilo o el de mi libreta.
  const names = withNames([...await namesOf(userId, [...list.to, ...list.cc, ...list.bcc]), ...threadPeople(t.mails).flatMap((p) => (p.name ? [[p.email, p.name] as const] : []))], input.names);
  // Quien entra ahora recibe también lo que venían hablando: sin eso le llega una respuesta que no sabe de qué es. A nadie se le cita lo que se escribió sin esa persona.
  const out = addressed(list, names), q = quoteFor(t.tree, ring, [...out.to, ...out.cc, ...(out.bcc ?? [])]), quote = q.fresh ? trailBelow(q.known.map((m) => t.by.get(m.id)!), input.lang, input.timezone) : '';
  await sendWith(userId, provider, t.account, (at) => PROVIDERS[provider].reply(at, { externalId: base.id, threadId: base.threadId, internetId: base.internetId, references: base.references, ...(quote ? { quote } : {}), ...(q.base?.id === base.id ? {} : { bare: true }) },
    { ...out, subject: reply.subject, body: input.body, files }));
  forgetMail(userId);
  return { ok: true as const };
}
