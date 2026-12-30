/**
 * Canales (CH140, docs/CORREO.md › Hilos como chat, docs/WHATSAPP.md › Con quién hablo y docs/TEAMS.md): lo hablado por correo, por
 * WhatsApp y por Teams con una persona, un grupo o una relación. Lo lee cada quien de sus propias cuentas: el otro no lo ve, y nada pasa
 * al chat si no lo llevo yo. Un chat de Teams llega con la misma forma que uno de WhatsApp, con la cuenta «teams» (`isTeams`).
 * No se guarda en el equipo. Un chat con bloqueo de WhatsApp desaparece de aquí en el momento en que se bloquea.
 */
import type { AroundQuery, AttachmentDTO, BootstrapDTO, ConversationDTO, LeftMarkDTO, LeftWho, MailAddressDTO, MailAroundDTO, MailBookDTO, MailListItemDTO, MailPerson, MailProvider, MailSign, MailThreadDTO, MailThreadFullDTO, MailThreadItemDTO, MailThreadListDTO, MessageDTO, PersonSaidDTO, QuotedMail, SaidDTO, TeamsAroundDTO, WaAroundDTO, WaBookDTO, WaMessageDTO, WaNumberDTO, WaTalkDTO, WaWithDTO } from '@tiecoms/contracts';
import { TEAMS, bouncedIn, cleanSubject, emailDomain, isMailer, leftKeys, mainDomain, personKey, reSubject, sameMail, waSame, wordsOf } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import { canales, humans, isTeams, listKey, loadBook, loadOne, loadTeamsBook, loadWaBook, now, put, steady, talkKey, threadKey, type Kinds, type Maybe, type Loaded, type State, type Talk, type TalkRef, type ThreadRef, type Where } from './canales-base.ts';
import type { Addr } from './correo-nuevo.ts';
import { apartIn, asksIn, hereOf, owedIs, toName } from './correo-ramas.ts';
import { firmOfMail, signOf, type Firm } from './gente.ts';
import { holding as leaving } from './leaving.ts';

export { canMail, canales, enough, hasMail, hasTeams, hasWa, isTeams, listKey, loadBook, loadTeamsBook, loadWaBook, mailOn, openTab, talkKey, threadKey, useCanales, useReal, withoutMail, type Loaded, type Tab, type Talk, type TalkRef, type ThreadRef, type Where } from './canales-base.ts';
/** De qué chat es una clave. Las de los hilos empiezan por su proveedor (`google:`, `microsoft:`). */
const talkOf = (key: string): TalkRef | null => { const at = key.indexOf('|'); return at < 0 || /^(?:google|microsoft):/.test(key) ? null : { accountId: key.slice(0, at), jid: key.slice(at + 1) }; };
const NONE: Loaded<never> = { data: null, error: null, busy: false, at: 0 };

/** Lo que se bloqueó en WhatsApp sale de la memoria de una vez, y lo demás se vuelve a pedir al mirarlo. */
/** El bloqueo es de WhatsApp: a lo de Teams no lo toca. */
const seen = (x: TalkRef | null | undefined) => !!x && (isTeams(x) || client.isWaChatVisible(x.accountId, x.jid));
client.subscribeWaPrivacy(() => {
  const s = now(), stale = <T,>(all: Record<string, Loaded<T>>, clean: (d: T) => T) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, { ...v, at: 0, data: v.data && clean(v.data) }]));
  const talks = <T extends { chats: WaTalkDTO[]; groups: WaTalkDTO[] }>(d: T): T => ({ ...d, chats: d.chats.filter(seen), groups: d.groups.filter(seen) });
  put({
    wa: stale(s.wa, talks), waAround: stale(s.waAround, (d) => ({ ...talks(d), people: d.people.map((p) => ({ ...p, chat: seen(p.chat) ? p.chat : null, said: seen(p.said) ? p.said : null })), ...(d.maybe ? { maybe: d.maybe.filter(seen) } : {}), ...(d.outside ? { outside: d.outside.filter(seen) } : {}) })),
    talks: Object.fromEntries(Object.entries(s.talks).filter(([k]) => seen(talkOf(k)))),
    going: s.going.filter((g) => { const x = talkOf(g.place); return !x || seen(x); }),
  });
});

export const loadMarks = (again = false): Promise<void> => loadOne('marks', 'marksError', () => client.leftMarks().then((l) => new Map(l.map((m) => [m.key, m]))), again);
/** Ya no trabaja ahí (`gone`), sigue ahí (`here`) o quitar lo que marqué. Se ve en el momento; si no se pudo guardar, queda como estaba. */
export async function setLeft(who: LeftWho, state: 'gone' | 'here' | 'none', at?: string) {
  const before = now().marks, next = new Map(before ?? []), keys = leftKeys(who), stamp = at ?? new Date().toISOString();
  for (const key of keys) if (state === 'none') next.delete(key); else next.set(key, { key, state, at: stamp });
  put({ marks: next });
  try { await client.markLeft({ ...(who.personId ? { personId: who.personId } : { emails: [...(who.emails ?? [])], phones: [...(who.phones ?? [])] }), state, ...(at ? { at } : {}) }); }
  catch (e) { const back = new Map(now().marks ?? []); for (const key of keys) { const had = before?.get(key); if (had) back.set(key, had); else back.delete(key); } put({ marks: back }); throw e; }
}

export const noteInvited = (list: readonly (readonly [address: string, at: string])[]) => put({ invited: new Map([...now().invited, ...list]) });
/** A quiénes les llegó por correo una invitación a esos espacios y no han entrado. Si el correo no salió, no cuenta. Lo que se mandó por WhatsApp se ve en el mismo chat (WaTalkDTO.invited). */
export const loadInvited = (workspaces: readonly string[]) => Promise.all(workspaces.map((id) => client.listInvitations('workspaces', id).then((l) => noteInvited(l.filter((x) => !x.expired && x.emailStatus === 'sent').map((x) => [x.email.toLowerCase(), x.emailSentAt ?? x.createdAt] as const)), () => {})));

const FRESH = 60_000, runs = new Map<string, number>();
const have = <K extends keyof Kinds>(kind: K, key: string) => now()[kind][key] as Loaded<Kinds[K]> | undefined;
const recent = (x: Loaded<unknown> | undefined, ms = FRESH) => !!x && (x.busy || Date.now() - x.at < ms);
/** Trae algo. Lo que ya se veía se queda mientras llega lo nuevo, y una respuesta vieja no pisa a una más nueva. */
async function load<K extends keyof Kinds>(kind: K, key: string, get: () => Promise<Kinds[K]>) {
  const who = client.getSessionIdentity(), slot = `${kind}/${key}`, run = (runs.get(slot) ?? 0) + 1;
  runs.set(slot, run);
  const set = (p: Partial<Loaded<Kinds[K]>>) => put({ [kind]: { ...now()[kind], [key]: { ...(have(kind, key) ?? NONE), ...p } } } as Partial<State>);
  const last = () => client.getSessionIdentity() === who && runs.get(slot) === run;
  set({ busy: true });
  try {
    const got = await steady(get), mails = kind === 'lists' || kind === 'mailAround' ? (got as MailAroundDTO) : null;
    if (!last()) return;
    set({ data: mails ? withLetters(kind as 'lists', key, mails) as Kinds[K] : got, error: null, busy: false, at: Date.now() });
    if (kind === 'threads' || kind === 'talks') landed(key);
    const real = mails ? foundIn(mails.threads, now().out) : {};
    if (Object.keys(real).length) put({ real: { ...now().real, ...real }, out: now().out.filter((l) => !real[threadKey(l.th)]) });
  }
  // Un hilo que acabo de empezar: el buzón todavía no lo encuentra, y eso no es un error. Se ve lo que envié y se vuelve a pedir.
  catch (error) { if (last()) set(kind === 'threads' && now().out.some((l) => threadKey(l.th) === key && isNew(l)) ? { busy: false, at: 0 } : { error, busy: false, at: Date.now() }); }
}

// ---------- Correo ----------
export function loadList(where: Where, id: string, again = false) {
  const key = listKey(where, id);
  if (again || !recent(have('lists', key))) void load('lists', key, () => client.mailThreads(where, id));
}
const newest = (a: MailThreadDTO, b: MailThreadDTO) => b.last.at.localeCompare(a.last.at);
/** El mismo hilo en otra cuenta mía: el servidor ya los junta, menos cuando caen en páginas distintas. */
const twin = (x: MailThreadDTO, y: MailThreadDTO) => `${x.provider}${x.accountEmail}` !== `${y.provider}${y.accountEmail}` && bare(x.subject) === bare(y.subject) && !!x.last.from && !!y.last.from && sameMail({ ...x.last, email: x.last.from.email }, { ...y.last, email: y.last.from.email });
export const joinThreads = (a: MailThreadDTO[], b: MailThreadDTO[]) => { const has = new Set(a.map(threadKey)); return [...a, ...b.filter((x) => !has.has(threadKey(x)) && !a.some((y) => twin(x, y)))].sort(newest); };
export async function loadMore(where: Where, id: string) {
  const key = listKey(where, id), x = have('lists', key), before = x?.data;
  if (!before?.next || x!.busy) return;
  await load('lists', key, async () => { const r = await client.mailThreads(where, id, before.next!); return { ...r, threads: joinThreads(before.threads, r.threads) }; });
}
export function loadThread(r: ThreadRef, again = false) {
  if (unsaved(r)) return Promise.resolve();
  const key = threadKey(r), x = have('threads', key);
  // De un correo largo la lista solo trae el comienzo: al abrirlo se sabe si de verdad pedía algo, y todo queda diciendo lo mismo.
  return !again && recent(x) ? Promise.resolve() : load('threads', key, () => client.mailThread(r.provider, r.id, again || !!x).then((th) => { if (th.met) void loadBook(true); return th; })).then(() => {
    const th = have('threads', key)?.data, s = now(), fix = <T extends { threads: MailThreadDTO[] }>(d: T): T => (d.threads.some((x) => threadKey(x) === key) ? { ...d, threads: d.threads.map((x) => (threadKey(x) === key ? rowOf(x, th!) : x)).sort(newest) } : d);
    if (th) put({ lists: each(s.lists, fix), mailAround: each(s.mailAround, fix) });
  });
}
/**
 * Un correo nuevo que acabo de enviar. El buzón tarda unos segundos en mostrarlo, y a veces no dice en cuál hilo quedó: sin esto parecería
 * que no salió. Se ve completo desde el primer momento, en su hilo y en lo hablado con esa persona, hasta que llegue el de verdad.
 */
export interface Letter { /** En qué listas va. */ keys: string[]; th: MailThreadDTO }
/** Todavía no se sabe cuál es en el buzón: se puede leer, no contestar ni llevar a un chat. */
export const unsaved = (r: ThreadRef) => r.id.startsWith('new:');
const bare = (s: string) => cleanSubject(s).toLowerCase(), LASTS = 10 * 60_000;
const isNew = (l: Letter) => Date.now() - Date.parse(l.th.last.at) < LASTS;
const arrived = (x: MailThreadDTO, th: MailThreadDTO) => (unsaved(th) ? x.provider === th.provider && bare(x.subject) === bare(th.subject) && Date.parse(x.last.at) > Date.parse(th.last.at) - 5 * 60_000 : threadKey(x) === threadKey(th));
export function withLetters<T extends MailThreadListDTO & Partial<Pick<MailAroundDTO, 'people' | 'domains'>>>(kind: 'lists' | 'mailAround', key: string, d: T, out: readonly Letter[] = now().out): T {
  const rows = d.threads.filter((x) => !unsaved(x)), here = (l: Letter) => (kind === 'lists' ? l.keys.includes(key) : l.th.people.some((p) => d.people?.some((x) => x.email === p.email) || d.domains?.includes(p.email.split('@')[1]!)));
  const add = out.filter((l) => here(l) && isNew(l) && !rows.some((x) => arrived(x, l.th)));
  return add.length || rows.length < d.threads.length ? { ...d, threads: joinThreads(add.map((l) => l.th), rows) } : d;
}
/** De los que no se sabía cuál era, cuáles ya aparecieron. Quien tenga uno abierto sigue en el de verdad (`useReal`). */
export const foundIn = (threads: readonly MailThreadDTO[], out: readonly Letter[]): Record<string, ThreadRef> => Object.fromEntries(out.flatMap((l) => { const x = unsaved(l.th) && threads.find((y) => !unsaved(y) && arrived(y, l.th)); return x ? [[threadKey(l.th), { provider: x.provider, id: x.id }]] : []; }));
let letterNo = 0;
/** Devuelve el hilo donde quedó, para abrirlo. */
export function justSent(x: { provider: MailProvider; from: string | null; threadId?: string; to: (MailAddressDTO & { personId?: string })[]; cc: MailAddressDTO[]; bcc?: MailAddressDTO[]; subject: string; body: string; files?: readonly Staged[]; /** El chat desde donde se escribió. */ chat?: string }): ThreadRef | undefined {
  const d = client.getState().data, at = new Date().toISOString();
  if (!d) return;
  const plain = (l: readonly MailAddressDTO[]) => l.map((p) => ({ name: p.name, email: p.email })), to = plain(x.to), cc = plain(x.cc), from = { name: d.me.name, email: x.from ?? '' };
  const base = { provider: x.provider, id: x.threadId ?? `new:${++letterNo}`, accountEmail: x.from, subject: x.subject, people: [...to, ...cc], owed: false };
  const th: MailThreadDTO = { ...base, mails: 1, last: { from, mine: true, ours: true, snippet: x.body.replace(/\s+/g, ' ').slice(0, 200) || (x.files ?? []).map((f) => f.name).join(', '), at }, unread: false };
  const item: MailThreadItemDTO = { id: th.id, at, from, to, cc, ...(x.bcc?.length ? { bcc: plain(x.bcc) } : {}), text: x.body, trimmed: false, files: (x.files ?? []).map((f, n) => ({ id: String(n), n, name: f.name, size: f.size, contentType: f.type })), reactions: [], added: [], mine: true, ours: true };
  // Si se sabe en cuál hilo quedó, ya se le puede seguir escribiendo. `lastId` vacío: todavía no se leyó del buzón.
  const full: MailThreadFullDTO = { ...base, mails: 1, items: [item], cut: false, reply: x.threadId ? { to, cc, subject: reSubject(x.subject) } : null, lastId: '' }, key = threadKey(th);
  const keys = [...(x.chat ? [listKey('chat', x.chat)] : []), ...x.to.flatMap((p) => { if (!p.personId) return []; const chat = d.conversations.find((c) => c.kind === 'direct' && c.memberIds.includes(p.personId!))?.id; return [listKey('person', p.personId), ...(chat ? [listKey('chat', chat)] : [])]; })];
  put({ out: [...now().out.filter(isNew), { keys, th }] });
  const show = <T extends MailThreadListDTO>(kind: 'lists' | 'mailAround', all: Record<string, Loaded<T>>) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, v.data ? { ...v, data: withLetters(kind, k, v.data) } : v]));
  for (const f of x.files ?? []) local.set(`${th.id}/${f.name}/${f.size}`, f.blob);
  put({ lists: show('lists', now().lists), mailAround: show('mailAround', now().mailAround), threads: { ...now().threads, [key]: { data: full, error: null, busy: false, at: Date.now() } } });
  // Mientras no aparezca se vuelve a pedir unas pocas veces: el hilo, si se sabe cuál es, o las listas donde debería salir.
  for (const wait of [3_000, 10_000, 25_000, 50_000, 90_000, 180_000]) setTimeout(() => {
    const s = now();
    if (!unsaved(th)) { if (s.threads[key]?.data === full) void loadThread(th, true); }
    else if (s.out.some((l) => l.th === th)) put({ lists: old(s.lists, (d) => d.threads.includes(th)), mailAround: old(s.mailAround, (d) => d.threads.includes(th)) });
  }, wait);
  return { provider: th.provider, id: th.id };
}
/** Los archivos que acabo de mandar, para verlos sin esperar a que el buzón los tenga. Se van solos con la app. */
const local = new Map<string, Blob>();
/** Se vuelve a pedir cuando se mire; mientras tanto se ve lo que había. */
const old = <T,>(all: Record<string, Loaded<T>>, which: (d: T) => boolean = () => true) => Object.fromEntries(Object.entries(all).map(([k, v]) => [k, !v.data || which(v.data) ? { ...v, at: 0 } : v]));
/** El renglón de un hilo recién abierto: si adentro hay algo más nuevo (lo que acabo de contestar), la lista también lo dice. */
export function rowOf(row: MailThreadDTO, th: MailThreadFullDTO): MailThreadDTO {
  // Con apartes, el renglón es de los que tocan en esa lista: lo que le reenvié a otra persona no es lo último que hablé con esta.
  const here = th.circles && (hereOf(row, th) ?? [null]), i = th.items.findLast((x) => !here || here.includes(x.aside ?? null)), said = (x: MailThreadItemDTO) => squash(x.text).slice(0, 200);
  const last = i && i.at > row.last.at ? { from: i.from, mine: i.mine, ours: i.ours, at: i.at, snippet: said(i) } : row.last, waits = here && asksIn(th, here)[0]?.item, owed = here ? !!waits : th.owed, ask = waits && waits.at !== last.at ? { from: waits.from, snippet: said(waits), at: waits.at } : undefined;
  if (last === row.last && row.owed === owed && row.ask?.at === ask?.at && (!row.near || `${row.here}` === `${here}`)) return row;
  const { ask: _was, here: _in, ...x } = row;
  return { ...x, owed, ...(here && (row.near || row.here) ? { here } : {}), ...(ask ? { ask } : {}), ...(last === row.last ? {} : { mails: th.mails, unread: row.unread && !last.mine, last }) };
}

// ---------- Lo que va saliendo ----------
/** Un archivo escogido y todavía sin mandar. */
export interface Staged { key: string; name: string; type: string; size: number; blob: Blob }
/**
 * Lo que contesto por otro canal se ve en el momento, como en chaggu: enviando, enviado o que no salió. Vive aquí hasta que el de verdad
 * aparece en mi buzón o en mi WhatsApp. Si no salió se queda, con su texto y sus archivos, para volver a intentar o corregirlo.
 */
export interface Going {
  key: string; /** Dónde: la clave del hilo o del chat. */ place: string; at: string; text: string; files: readonly Staged[]; /** Copia oculta: nada más la veo yo. */ bcc?: readonly MailAddressDTO[];
  /** En un hilo: en cuál aparte (vacío, uno que empieza con esto) y a quiénes, si no va para todos. */ aside?: string; only?: readonly MailAddressDTO[];
  state: 'sending' | 'sent' | 'queued' | 'failed'; /** Cuánto ha subido, de 0 a 1. */ part?: number; error?: unknown;
  /** Cuál quedó siendo, si lo dijeron. Si no, es el mío que no estaba (`had`). */
  real?: string; had: ReadonlySet<string>;
  /** Volver a intentar. */ again: () => void; /** Volver a la caja para corregirlo. */ edit: () => void; /** Cómo lo ve quien lo recibe. */ look: () => void;
}
interface Mine { id: string; at: string; text: string }
const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
/** De lo que va saliendo, qué ya apareció entre lo mío. Uno por uno y en orden: dos seguidos no se confunden. */
export function arrivedAmong(going: readonly Pick<Going, 'key' | 'at' | 'text' | 'state' | 'real' | 'had'>[], mine: readonly Mine[]): Set<string> {
  const used = new Set<string>(), out = new Set<string>();
  for (const g of going) {
    const since = Date.parse(g.at) - 2 * 60_000, news = mine.filter((m) => !used.has(m.id) && !g.had.has(m.id) && Date.parse(m.at) >= since);
    // De lo que «no salió» hay que estar seguro: a veces sí salió y no alcanzaron a decirlo, pero lo que se perdería es lo escrito.
    const it = (g.real && mine.find((m) => m.id === g.real)) || (g.state === 'failed' ? news.find((m) => m.text && squash(g.text).startsWith(squash(m.text))) : news[0]);
    if (it) { used.add(it.id); out.add(g.key); }
  }
  return out;
}
const mineAt = (place: string): Mine[] => [
  ...(now().threads[place]?.data?.items ?? []).flatMap((i) => (i.mine ? [{ id: i.id, at: i.at, text: i.text }] : [])),
  ...(now().talks[place]?.data?.messages ?? []).flatMap((m) => (m.fromMe ? [{ id: m.id, at: m.sentAt, text: m.body }] : [])),
];
function landed(place: string) {
  const here = now().going.filter((g) => g.place === place); if (!here.length) return;
  const gone = arrivedAmong(here, mineAt(place)); if (gone.size) put({ going: now().going.filter((g) => !gone.has(g.key)) });
}
let goNo = 0;
export const forget = (key: string) => put({ going: now().going.filter((g) => g.key !== key) });
/**
 * Manda algo y lo va mostrando. `run` dice cuál quedó siendo, si se sabe. `lost`: no salió; si devuelve `true` vuelve a la caja en vez de
 * quedarse ahí (antes de reintentar hay que mirar algo).
 */
export function goOut(x: Pick<Going, 'place' | 'text' | 'files' | 'bcc' | 'aside' | 'only' | 'edit' | 'look'>, run: (part: (p: number) => void) => Promise<{ id?: string; queued?: boolean } | void>, on: { done: () => void; lost: (e: unknown) => boolean }) {
  const key = `go${++goNo}`, keep = (p: Partial<Going>) => put({ going: now().going.map((g) => (g.key === key ? { ...g, ...p } : g)) });
  const go = async () => {
    keep({ state: 'sending', error: undefined, part: undefined, at: new Date().toISOString(), had: new Set(mineAt(x.place).map((m) => m.id)) });
    try { const r = await run((part) => keep({ part })); keep({ state: r?.queued ? 'queued' : 'sent', real: r?.id, part: undefined }); landed(x.place); on.done(); }
    catch (error) { if (on.lost(error)) { forget(key); x.edit(); } else keep({ state: 'failed', error, part: undefined }); }
  };
  put({ going: [...now().going.filter((g) => g.state === 'sending' || g.state === 'failed' || Date.now() - Date.parse(g.at) < LASTS), { ...x, key, at: '', state: 'sending', had: new Set(), again: () => void go(), edit: () => { forget(key); x.edit(); } }] });
  void go();
}
// Mientras algo va saliendo, o no salió, cerrar la app lo perdería.
leaving.add(() => canales().going.some((g) => g.state === 'sending' || g.state === 'failed'));
/** El renglón de un hilo dice también lo que voy mandando ahí. */
export type ThreadLine = MailThreadDTO & { going?: Going['state'] };
export function withGoing(rows: readonly MailThreadDTO[], going: readonly Going[]): ThreadLine[] {
  if (!going.length) return rows as ThreadLine[];
  return rows.map((th): ThreadLine => {
    const g = going.findLast((x) => x.place === threadKey(th)), bad = g?.state === 'failed';
    // Escribieron después de lo que no salió: el renglón es de ellos, y sigue diciendo que falta lo mío.
    if (!g || (th.here && g.aside && !th.here.includes(g.aside)) || (bad && g.at < th.last.at)) return bad ? { ...th, going: 'failed' } : th;
    return { ...th, going: g.state, owed: bad && th.owed, last: { ...th.last, mine: true, ours: true, at: g.at > th.last.at ? g.at : th.last.at, snippet: g.text || g.files.map((f) => f.name).join(', ') } };
  }).sort(newest);
}

/** En «Todo» un hilo de correo es un solo renglón, con lo último que se dijo: veinte respuestas no tapan lo demás. */
export const rowItems = (rows: readonly ThreadLine[]): Item[] => rows.map((row) => ({ id: threadKey(row), channel: 'mail', at: row.last.at, mine: false, ours: false, author: { key: '', name: '' }, text: '', files: [], reactions: [], row }));
/** De varios hilos seguidos se ven los dos más recientes y los que piden algo; los demás quedan a un toque. */
export function foldRows(rows: readonly ThreadLine[]): { shown: readonly ThreadLine[]; more: number } {
  const shown = rows.filter((th, n) => n >= rows.length - 2 || th.owed || (th.going && th.going !== 'sent')), more = rows.length - shown.length;
  return more > 1 ? { shown, more } : { shown: rows, more: 0 };
}

// ---------- WhatsApp y Teams ----------
/** Los chats de WhatsApp de alguien o de un grupo. Mirarlos no los marca como leídos. */
export function loadWa(where: Where, id: string, again = false) {
  const key = listKey(where, id);
  if (again || !recent(have('wa', key))) void load('wa', key, () => client.waWith(where, id));
}
/** Los de Teams. Microsoft no deja preguntar cada tantos segundos: se pide al abrir algo, al volver a la ventana o al tocar «Actualizar». */
export function loadTeams(where: Where, id: string, again = false) {
  const key = listKey(where, id);
  if (again || !recent(have('teams', key))) void load('teams', key, () => client.teamsWith(where, id));
}
/** Se desconectó, o ahora es otra cuenta: lo que se había traído no se queda a la vista. */
export function dropTeams(): Promise<void> {
  const s = now(), other = <T,>(all: Record<string, T>, at: string) => Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(at)));
  put({ teams: {}, teamsAround: {}, talks: other(s.talks, `${TEAMS}|`), maybe: other(s.maybe, 'teams/') });
  return loadTeamsBook(true);
}
const page = (r: TalkRef, before?: string) => (isTeams(r) ? client.teamsMessages(r.jid, before) : client.waMessages(r.accountId, r.jid, before));
/** Los mensajes de uno: aquí sí queda leído. Lo anterior que ya se había traído se conserva mientras empate con lo nuevo. */
export function loadTalk(r: TalkRef, again = false): Promise<void> {
  const key = talkKey(r);
  if (!again && recent(have('talks', key), isTeams(r) ? 20_000 : 5_000)) return Promise.resolve();
  return load('talks', key, async () => {
    const got = await page(r), old = have('talks', key)?.data, first = got.messages[0], at = first && old ? old.messages.findIndex((m) => m.id === first.id) : -1;
    return at > 0 ? { messages: [...old!.messages.slice(0, at), ...got.messages], hasMore: old!.hasMore } : got;
  });
}
export async function olderTalk(r: TalkRef) {
  const key = talkKey(r), x = have('talks', key), first = x?.data?.messages[0];
  if (!first || !x!.data!.hasMore || x!.busy) return;
  await load('talks', key, async () => { const got = await page(r, first.sentAt), rest = have('talks', key)?.data?.messages ?? [], has = new Set(rest.map((m) => m.id)); return { messages: [...got.messages.filter((m) => !has.has(m.id)), ...rest], hasMore: got.hasMore }; });
}

/** Un número y su chat. Un número puede tener chat en varias de mis cuentas, o en ninguna; y un chat puede no tener número a la vista. */
export interface PhoneLine { number: WaNumberDTO | null; talk: WaTalkDTO | null }
export function phoneLines(w: Pick<WaWithDTO, 'numbers' | 'chats'>): PhoneLine[] {
  const rest = new Set(w.chats), out: PhoneLine[] = [];
  for (const number of w.numbers) {
    const same = new Set(waSame(number.address)), mine = w.chats.filter((x) => x.phone && same.has(x.phone) && rest.delete(x));
    if (mine.length) out.push(...mine.map((talk) => ({ number, talk }))); else out.push({ number, talk: null });
  }
  for (const talk of rest) out.push({ number: null, talk });
  return out.sort((a, b) => (b.talk?.last?.at ?? '').localeCompare(a.talk?.last?.at ?? ''));
}

// ---------- La gente de una relación ----------
const asked = new Map<string, string>();
/** Hay que pedirlo: ya pasó un rato, o ya no se trata de la misma gente. */
function stale(kind: 'said' | 'waAround' | 'teamsAround' | 'mailAround', key: string, q: AroundQuery, again: boolean) {
  const slot = `${kind}/${key}`, who = JSON.stringify(q), same = asked.get(slot) === who;
  asked.set(slot, who);
  // chaggu y WhatsApp están en casa: al volver de contestar se piden otra vez. El correo y Teams hay que ir a buscarlos.
  return again || !same || !recent(have(kind, key), kind === 'mailAround' || kind === 'teamsAround' ? FRESH : 5_000);
}
/** Lo último que dijo cada quien en chaggu. */
export function loadSaid(key: string, q: AroundQuery, again = false) { if (stale('said', key, q, again)) void load('said', key, () => client.peopleSaid(q)); }
export function loadWaAround(key: string, q: AroundQuery, again = false) { if (now().waBook?.accounts && stale('waAround', key, q, again)) void load('waAround', key, () => client.waAround(q)); }
export function loadTeamsAround(key: string, q: AroundQuery, again = false) { if (now().teamsBook?.status === 'active' && stale('teamsAround', key, q, again)) void load('teamsAround', key, () => client.teamsAround(q)); }
/** El correo hay que ir a buscarlo; chaggu y WhatsApp están en casa y llegan primero. */
export function loadMailAround(key: string, q: AroundQuery, again = false) { if (now().book?.accounts && stale('mailAround', key, q, again)) void load('mailAround', key, () => client.mailAround(q)); }
export async function moreAround(key: string, q: AroundQuery) {
  const x = have('mailAround', key), before = x?.data;
  if (!before?.next || x!.busy) return;
  await load('mailAround', key, async () => {
    const r = await client.mailAround({ ...q, page: before.next! }), by = new Map(before.people.map((p) => [p.email, p]));
    for (const p of r.people) { const had = by.get(p.email); by.set(p.email, had ? { ...had, name: had.name ?? p.name, threads: had.threads + p.threads, said: !had.said || (p.said && p.said.at > had.said.at) ? p.said : had.said } : p); }
    return { ...r, threads: joinThreads(before.threads, r.threads), people: [...by.values()] };
  });
}

/** Cambió algo de lo que sé de alguien: las listas se vuelven a pedir cuando se miren, y mientras tanto se ve lo que había. */
export async function changed(run: Promise<unknown>) {
  await run;
  const s = now();
  put({ lists: old(s.lists), wa: old(s.wa), teams: old(s.teams), waAround: old(s.waAround), teamsAround: old(s.teamsAround), mailAround: old(s.mailAround) });
  await Promise.all([loadBook(true), loadWaBook(true), ...(now().teamsBook?.status === 'active' ? [loadTeamsBook(true)] : [])]);
}

const ASKED = 10 * 60_000;
type From = 'mail' | 'whatsapp' | 'teams';
const looksLike: Record<From, (personId: string) => Promise<readonly Maybe[]>> = {
  mail: (id) => client.suggestMailContacts(id).then((r) => { if (r.added.length) void changed(Promise.resolve()); return r.suggestions.map((x) => ({ address: x.email, name: x.name })); }),
  whatsapp: (id) => client.waSuggest(id).then((l) => l.map((x) => ({ address: x.phone, name: x.name }))),
  teams: (id) => client.teamsSuggest(id).then((l) => l.map((x) => ({ address: x.id, name: x.name, email: x.email, loose: x.loose }))),
};
/** Qué correos, números o cuentas de Teams de los míos parecen de esa persona. Para el correo y Teams hay que ir a buscarlo: se pregunta de vez en cuando, no cada vez que se ve su ficha. */
export function loadMaybe(kind: From, personId: string) {
  const key = `${kind}/${personId}`, had = now().maybe[key], who = client.getSessionIdentity();
  if (had && Date.now() - had.at < ASKED) return;
  const set = (list: readonly Maybe[], at = Date.now()) => { if (client.getSessionIdentity() === who) put({ maybe: { ...now().maybe, [key]: { at, list } } }); };
  set(had?.list ?? []);
  looksLike[kind](personId).then((l) => set(l), () => set(had?.list ?? [], 0));
}
/** Ya dije si era o no. */
export const settleMaybe = (kind: From, personId: string, address: string) => { const key = `${kind}/${personId}`, had = now().maybe[key]; if (had) put({ maybe: { ...now().maybe, [key]: { ...had, list: had.list.filter((x) => x.address !== address) } } }); };

/** Un contacto o un grupo de mi WhatsApp es de esa empresa, no lo es, o queda como estaba. Se deja de preguntar en el momento. */
export async function setWaOrg(orgId: string, ref: string, state: 'in' | 'out' | null) {
  const each = (fix: (x: Loaded<WaAroundDTO>) => Loaded<WaAroundDTO>) => put({ waAround: Object.fromEntries(Object.entries(now().waAround).map(([k, v]) => [k, fix(v)])) });
  each((x) => (x.data?.maybe ? { ...x, data: { ...x.data, maybe: x.data.maybe.filter((m) => m.ref !== ref) } } : x));
  try { await client.setWaOrg({ orgId, ref, state }); } finally { each((x) => ({ ...x, at: 0 })); }
}

// ---------- Ya está ----------
/** Lo que alguien espera de mí: en su chat de WhatsApp o de Teams, en un correo o en nuestro directo. `at`: de cuándo es. */
export type Due = { at: string } & ({ via: 'whatsapp' | 'teams'; talk: TalkRef; owed: NonNullable<WaTalkDTO['owed']> } | { via: 'mail'; thread: ThreadRef } | { via: 'chaggu'; personId: string; owed: SaidDTO });
const dueOf = (x: Due) => (x.via === 'mail' ? { channel: 'mail' as const, provider: x.thread.provider, threadId: x.thread.id } : x.via === 'chaggu' ? { channel: 'chaggu' as const, conversationId: x.owed.conversationId } : x.via === 'teams' ? { channel: 'teams' as const, chatId: x.talk.jid } : { channel: 'whatsapp' as const, accountId: x.talk.accountId, jid: x.talk.jid });
/** Cambia algo en todo lo que ya se cargó, sin tocar lo que queda igual. */
function each<T>(all: Record<string, Loaded<T>>, fix: (d: T) => T): Record<string, Loaded<T>> {
  let some = false;
  const next = Object.fromEntries(Object.entries(all).map(([k, v]) => { const data = v.data && fix(v.data); if (data === v.data) return [k, v]; some = true; return [k, { ...v, data }]; }));
  return some ? next : all;
}
/** Lo marca o lo desmarca en todo lo que ya se cargó: la ficha, el chat y la relación dicen lo mismo en el momento. */
function flag(x: Due, on: boolean) {
  const s = now();
  if (x.via === 'mail') {
    const key = threadKey(x.thread), fix = <T extends { threads: MailThreadDTO[] }>(d: T): T => (d.threads.some((t) => threadKey(t) === key && t.owed !== on) ? { ...d, threads: d.threads.map((t) => (threadKey(t) === key ? { ...t, owed: on } : t)) } : d);
    return put({ lists: each(s.lists, fix), mailAround: each(s.mailAround, fix), threads: each(s.threads, (t) => (threadKey(t) === key && t.owed !== on ? owedIs(t, on) : t)) });
  }
  if (x.via === 'chaggu') return put({ said: each(s.said, (l) => (l.some((p) => p.personId === x.personId) ? l.map((p) => (p.personId === x.personId ? { ...p, owed: on ? x.owed : null } : p)) : l)) });
  const key = talkKey(x.talk), fix = <T extends { chats: WaTalkDTO[] }>(d: T): T => (d.chats.some((t) => talkKey(t) === key && (on || t.owed)) ? { ...d, chats: d.chats.map((t) => (talkKey(t) === key ? { ...t, owed: on ? x.owed : null } : t)) } : d);
  put(x.via === 'teams' ? { teams: each(s.teams, fix), teamsAround: each(s.teamsAround, fix) } : { wa: each(s.wa, fix), waAround: each(s.waAround, fix) });
}
/**
 * Por dónde sale lo que se escribe en «Todo»: por chaggu, siempre. La idea es que todos terminen hablando ahí. Otro canal solo si uno lo
 * escoge a mano, solo para ese envío y mientras siga existiendo.
 */
export const routeOf = (picked: string | null, there: readonly string[]): string => (picked && there.includes(picked) ? picked : 'chaggu');
/**
 * Con lo que se llega a un chat para contestarlo (desde su ficha, desde su empresa o desde el correo) ya se trajo allá: el chat abre con
 * eso a la vista y sin volver a buscarlo. De dos copias, la más nueva.
 */
function held<T, L>(all: Record<string, Loaded<L>>[], of: (d: L) => readonly T[], is: (x: T) => boolean): T | undefined {
  let best: T | undefined, at = -1;
  for (const slots of all) for (const v of Object.values(slots)) if (v.data && v.at > at) { const x = of(v.data).find(is); if (x) { best = x; at = v.at; } }
  return best;
}
export const talkAt = (s: Pick<State, 'wa' | 'waAround' | 'teams' | 'teamsAround'>, r: TalkRef): WaTalkDTO | undefined => { const key = talkKey(r); return held<WaTalkDTO, WaWithDTO | WaAroundDTO | TeamsAroundDTO>([s.wa, s.waAround, s.teams, s.teamsAround], (d) => [...d.chats, ...d.groups, ...('outside' in d && d.outside ? d.outside : [])], (x) => talkKey(x) === key); };
export const threadAt = (s: Pick<State, 'lists' | 'mailAround'>, r: ThreadRef): MailThreadDTO | undefined => { const key = threadKey(r); return held<MailThreadDTO, MailThreadListDTO | MailAroundDTO>([s.lists, s.mailAround], (d) => d.threads, (x) => threadKey(x) === key); };
export const viaOf = (r: TalkRef) => (isTeams(r) ? 'teams' as const : 'whatsapp' as const);
/** Acabo de contestarle: deja de faltar y su renglón dice lo último mío, sin esperar a que se vuelva a pedir. */
export function answered(talk: TalkRef, text?: string) {
  const via = viaOf(talk), key = talkKey(talk);
  flag({ via, at: '', talk, owed: { at: '', text: '' } }, false);
  if (text === undefined) return;
  const s = now(), last = { mine: true, author: null, kind: 'text', text, at: new Date().toISOString() };
  const fresh = (l: WaTalkDTO[]) => (l.some((t) => talkKey(t) === key) ? l.map((t) => (talkKey(t) === key ? { ...t, last } : t)) : l);
  const fix = <T extends { chats: WaTalkDTO[]; groups: WaTalkDTO[] }>(d: T): T => { const chats = fresh(d.chats), groups = fresh(d.groups); return chats === d.chats && groups === d.groups ? d : { ...d, chats, groups }; };
  put(via === 'teams' ? { teams: each(s.teams, fix), teamsAround: each(s.teamsAround, fix) } : { wa: each(s.wa, fix), waAround: each(s.waAround, fix) });
}
/** «Ya está»: se resolvió por otro lado y deja de faltar, aquí y en mis otros equipos. Si no se pudo guardar, vuelve a salir. */
export async function settle(list: readonly Due[], undo = false) {
  list.forEach((x) => flag(x, undo));
  const got = await Promise.allSettled(list.map((x) => client.owedDone({ of: dueOf(x), at: x.at, undo }))), bad = got.findIndex((r) => r.status === 'rejected');
  got.forEach((r, n) => { if (r.status === 'rejected') flag(list[n]!, !undo); });
  if (bad >= 0) throw (got[bad] as PromiseRejectedResult).reason;
}

// ---------- Quién es quién ----------
export const personOf = (book: MailBookDTO | null, email: string) => book?.contacts.find((c) => c.channel === 'mail' && c.address === email)?.personId ?? undefined;
/** Alguien de chaggu, también si su empresa ya le cerró la cuenta. */
const someone = (d: Pick<BootstrapDTO, 'people' | 'former'>, id: string) => d.people.find((p) => p.id === id) ?? d.former?.find((p) => p.id === id);
/** A qué correo escribirle: por el que hablamos de último; si no se sabe, el del trabajo. */
export function mailOf(d: Pick<BootstrapDTO, 'people' | 'former'>, book: MailBookDTO | null, personId: string): Addr | null {
  const all = (book?.contacts ?? []).filter((c) => c.channel === 'mail' && c.personId === personId), name = someone(d, personId)?.name ?? null;
  if (!all.length) return null;
  const mine = new Set(all.map((c) => c.address)), last = all.length < 2 ? undefined : Object.values(now().lists).flatMap((x) => x.data?.threads ?? []).sort(newest).flatMap((th) => [th.last.from?.email, ...th.people.map((p) => p.email)]).find((e) => !!e && mine.has(e));
  return { name, email: last ?? (all.find((c) => c.label === 'work') ?? all[0]!).address, personId };
}
/** Los de un chat, de quienes sé el correo. */
export const mailsOf = (d: BootstrapDTO, book: MailBookDTO | null, conv: ConversationDTO): Addr[] => (conv.kind === 'direct' ? humans(d, conv) : conv.anonAllowed ? [] : humans(d, conv).filter((id) => !someone(d, id)?.left)).flatMap((id) => mailOf(d, book, id) ?? []);
/** El hilo más reciente con alguna de estas direcciones, de lo que ya se cargó. */
export const lastWith = (list: readonly string[]) => [...Object.values(now().lists), ...Object.values(now().mailAround)].flatMap((x) => x.data?.threads ?? []).sort(newest).find((th) => th.people.some((p) => list.includes(p.email)));

// ---------- La bandeja, por conversación ----------
export interface MailRow { m: MailListItemDTO; /** Cuántos de esa conversación hay en la lista. */ n: number; unread: boolean; /** Quiénes escribieron, sin mí ni el aviso de un rebote, el más reciente primero. */ who: MailPerson[] }
/** Un renglón por conversación, con lo último que llegó: diez respuestas al mismo correo no son diez correos. */
export function byThread(items: readonly MailListItemDTO[]): MailRow[] {
  const rows = new Map<string, MailRow>();
  for (const m of items) {
    const key = m.threadId ? `t:${m.threadId}` : `m:${m.id}`, row = rows.get(key) ?? { m, n: 0, unread: false, who: [] };
    row.n++; row.unread ||= m.unread;
    if (m.box !== 'sent' && m.from && !isMailer(m.from.email) && !row.who.some((p) => p.email === m.from!.email)) row.who.push(m.from);
    rows.set(key, row);
  }
  return [...rows.values()];
}

// ---------- Lo que se pinta ----------
export interface Item {
  id: string; channel: 'chaggu' | 'mail' | 'whatsapp' | 'teams'; at: string; mine: boolean; /** De mi lado (yo o alguien de mi empresa). */ ours: boolean; author: { key: string; name: string; personId?: string; /** De qué empresa, si es de afuera. */ from?: string; /** Su número, si no se sabe quién es en chaggu. */ phone?: string };
  text: string; files: { name: string; type: string; size?: number; path: string | null; /** Lo tengo aquí: lo acabo de mandar. */ blob?: Blob; /** Vive en otra parte (los de Teams, en SharePoint) y allá se abre. */ url?: string }[]; reactions: { emoji: string; by: string }[]; added?: MailPerson[]; /** Ya estaba en el hilo, con otra dirección. */ again?: MailPerson[];
  /** Copia oculta: a quién se la mandé. Nada más lo veo yo. */
  bcc?: readonly MailAddressDTO[];
  /** Va saliendo por otro canal, o no salió. */
  going?: Going;
  /** De un hilo que se abrió en varios (correo-ramas.ts): en cuál aparte va, y a quiénes les llegó además de quien lo escribió y de mí. */ aside?: string; only?: readonly MailAddressDTO[];
  /** Desde este correo siguen sin ellos. */ left?: readonly MailAddressDTO[]; /** El correo del hilo al que contesta. */ re?: string;
  /** Lo que trae adentro: el correo que reenvía (`fwd`) o lo que venían hablando antes de que me llegara. */ quoted?: readonly QuotedMail[]; fwd?: boolean;
  /** El aviso de que un correo no llegó, y a qué direcciones (vacío: no se sabe). */
  failed?: string[];
  thread?: ThreadRef & { subject: string; lastId: string }; talk?: TalkRef & { name: string; isGroup: boolean };
  /** De Teams: una tarjeta de una app, sin texto. Se ve allá. */ card?: boolean;
  /** Lo que venía en un mensaje de WhatsApp: se ve ahí mismo. `media`: todavía no está, o no se pudo traer. */
  attachments?: AttachmentDTO[]; media?: 'pending' | 'failed' | 'unavailable' | 'restricted';
  /** En «Todo», un hilo de correo completo en un renglón (`rowItems`). */
  row?: ThreadLine;
  /** De chaggu: su número en el chat, para saber qué se vio. `note`: no lo dijo nadie, es un aviso (una llamada, alguien que entró). */
  seq?: number; note?: boolean; /** De chaggu: en qué chat y en qué tema se dijo. */ conv?: string; topicId?: string | null;
}
/** Lo que va saliendo de un sitio, como si ya estuviera. */
export const goingItems = (going: readonly Going[], place: string, me: { id: string; name: string }, of: Pick<Item, 'channel' | 'thread' | 'talk'>): Item[] => going.flatMap((g) => (g.place !== place ? [] : [{
  id: g.key, at: g.at, mine: true, ours: true, author: { key: me.id, name: me.name, personId: me.id }, text: g.text, files: g.files.map((f) => ({ name: f.name, type: f.type, size: f.size, path: null, blob: f.blob })), reactions: [], bcc: g.bcc, going: g, ...(g.aside === undefined ? {} : { aside: g.aside || g.key, only: g.only }), ...of }]));
export interface Attendee { key: string; name: string; personId?: string; /** Más de una: es quien aparece con dos direcciones. */ emails: string[]; firm: Firm | null; mine: boolean }
/** `ends`: en qué terminan los dominios de esa empresa. Con más de uno se dicen: «Andina .co .pe». Sin `name`, no se sabe de qué empresa son. */
export interface Side { /** Dónde se ve a toda su gente (`peoplePath`). null: son los míos, o no se sabe de qué empresa. */ key: string | null; name: string; mine: boolean; ends: string[]; list: Attendee[] }
/**
 * Quiénes están en un hilo, por empresa y los míos al final. Cada quien sale una vez aunque aparezca con dos direcciones (`personKey`), en la
 * empresa de la más reciente; una empresa con dominio en dos países es una sola. Yo voy en mi empresa, sin nombrarme.
 */
export function sidesOf(d: Pick<BootstrapDTO, 'me' | 'people' | 'organizations'>, book: MailBookDTO | null, t: Pick<MailThreadFullDTO, 'people' | 'items'>): Side[] {
  const who = new Map<string, Attendee>(), by = new Map<string, Side & { at: string[] }>(), ours = new Set(t.items.flatMap((i) => (i.ours || i.mine ? [i.from.email] : [])));
  for (const p of t.people) {
    const id = personOf(book, p.email), person = id ? d.people.find((x) => x.id === id) : undefined, org = person?.orgId ? d.organizations.find((o) => o.id === person.orgId && !o.personId) : undefined, firm = org ? { key: `org:${org.id}`, name: org.name, org } : firmOfMail(d, p.email);
    const same = personKey({ email: p.email, name: person?.name ?? p.name }), key = person && (who.get(same)?.personId ?? person.id) !== person.id ? person.id : same, was = who.get(key);
    who.set(key, { key, name: person?.name ?? p.name ?? was?.name ?? p.email, personId: person?.id ?? was?.personId, emails: [...(was?.emails ?? []), p.email], firm: firm ?? was?.firm ?? null, mine: ours.has(p.email) || !!firm?.org?.myRole || !!was?.mine });
  }
  by.set('me', { key: null, at: [], name: d.organizations.find((o) => o.id === d.me.primaryOrgId && !o.personId)?.name ?? '', mine: true, ends: [], list: [] });
  for (const w of who.values()) {
    const key = w.mine ? 'me' : wordsOf(w.firm?.name ?? '').join(''), side = by.get(key) ?? { key: null, at: [], name: w.firm?.name ?? '', mine: false, ends: [], list: [] }, at = w.firm && !w.firm.org && !w.mine ? w.firm.key.slice(3) : null, end = at?.slice(at.indexOf('.'));
    side.list.push(w); if (at && !side.at.includes(at)) side.at.push(at); if (end && !side.ends.includes(end)) side.ends.push(end); if (w.firm?.org && !w.mine) { side.name = w.firm.name; side.key = w.firm.key; }
    by.set(key, side);
  }
  return [...by.values()].map(({ at, ...x }): Side => ({ ...x, key: x.key ?? (at.length ? `at:${at.join()}` : null) })).sort((a, b) => Number(a.mine) - Number(b.mine) || b.list.length - a.list.length);
}
/** Qué ha hecho alguien en un hilo: con eso se sabe quién lleva la conversación y quién solo está en copia. */
export interface Part {
  /** Cuántas veces ha escrito, y la última. */ wrote: number; last: string | null; /** Siempre en copia: ni le han escrito ni ha escrito. */ copied: boolean;
  /** No venía desde el comienzo: quién le sumó (null: yo) y cuándo. */ added: { by: MailPerson | null; at: string } | null;
  /** Ahora aparece con una dirección de otro dominio: puede ser que cambió de empresa, o que no es quien dice. */ moved: { email: string; at: string } | null;
  /** Lo que se les conteste a todos no le llega: ya no está, o solo está en un aparte (`apart`). */ out: boolean; apart: boolean; sign: MailSign | null;
}
const domainOf = (email: string) => mainDomain(emailDomain(email));
export function partOf(t: Pick<MailThreadFullDTO, 'items' | 'reply' | 'cut' | 'signs' | 'circles'>, emails: readonly string[]): Part {
  const is = (p: MailPerson) => emails.includes(p.email), wrote = t.items.filter((i) => is(i.from)), turn = t.items.findLast((i) => i.again?.some(is)), now = turn?.again!.find(is)!.email;
  // De un hilo cortado no se sabe quién estaba antes.
  const came = t.cut ? undefined : t.items.find((i) => i.added.some(is)), reply = t.circles ? t.circles[0]!.reply : t.reply, side = apartIn(t), apart = emails.every((e) => side.has(e));
  return {
    wrote: wrote.length, last: wrote.at(-1)?.at ?? null, copied: !wrote.length && !t.items.some((i) => i.to.some(is)) && t.items.some((i) => i.cc.some(is)),
    added: came ? { by: came.mine ? null : came.from, at: came.at } : null, moved: now && emails.length > 1 && emails.every((e) => e === now || domainOf(e) !== domainOf(now)) ? { email: now, at: turn!.at } : null,
    out: !apart && t.items.length > 1 && !!reply && ![...reply.to, ...reply.cc].some(is), apart, sign: signOf(t.signs, emails),
  };
}
/** Las firmas de los hilos que ya se abrieron: de ahí sale el cargo de quien no está en chaggu. De dos, la del más reciente. */
export function signsRead(threads: Record<string, Loaded<MailThreadFullDTO>>): Record<string, MailSign> {
  const end = (t: MailThreadFullDTO) => t.items.at(-1)?.at ?? '', all = Object.values(threads).flatMap((x) => (x.data?.signs ? [x.data] : [])).sort((a, b) => end(a).localeCompare(end(b)));
  return Object.assign({}, ...all.map((t) => t.signs));
}
export function mailItems(t: MailThreadFullDTO, book: MailBookDTO | null, d: Pick<BootstrapDTO, 'me' | 'organizations'>): Item[] {
  const firms = new Map<string, string | undefined>(), from = (email: string) => { if (!firms.has(email)) firms.set(email, firmOfMail(d, email)?.name); return firms.get(email); }, who = new Map((t.circles ?? []).map((c) => [c.id, c.people]));
  return t.items.map((i): Item => ({
    // Un reenvío sin nada escrito trae todo adentro: eso es lo que se lee.
    id: i.id, channel: 'mail', at: i.at, mine: i.mine, ours: i.mine || i.ours, text: i.bare ? '' : i.text, reactions: i.reactions, ...(isMailer(i.from.email) ? {} : { added: i.added, again: i.again }),
    ...(isMailer(i.from.email) ? { failed: bouncedIn(i.from.email, i.text) } : {}),
    author: i.mine ? { key: i.from.email, name: d.me.name, personId: d.me.id } : { key: i.from.email, name: i.from.name ?? i.from.email, personId: personOf(book, i.from.email), ...(i.ours ? {} : { from: from(i.from.email) }) },
    // Lo que acabo de mandar todavía no está en el buzón: se ve el archivo de aquí.
    files: i.files.map((f, k) => { const blob = i.id === t.id ? local.get(`${t.id}/${f.name}/${f.size}`) : undefined; return { name: f.name, type: f.contentType, size: f.size, path: blob ? null : client.mailFilePath(t.provider, i.id, f.n ?? k), ...(blob ? { blob } : {}) }; }),
    ...(i.bcc?.length ? { bcc: i.bcc } : {}), ...(i.aside ? { aside: i.aside, only: toName(t, who.get(i.aside) ?? []).filter((p) => personKey(p) !== personKey(i.from)) } : {}), ...(i.left ? { left: i.left } : {}), ...(i.re ? { re: i.re } : {}), ...(i.quoted ? { quoted: i.quoted, fwd: !!i.fwd } : {}),
    thread: { provider: t.provider, id: t.id, subject: t.subject, lastId: t.lastId },
  }));
}
/** «📷 Foto» sobra cuando la foto ya se ve; si traía texto, queda el texto. */
export function waText(m: Pick<WaMessageDTO, 'kind' | 'body' | 'media'>): string {
  if (m.media?.status !== 'ready' || !m.media.attachment) return m.body;
  if (m.kind === 'document') return m.body.split(' — ').slice(1).join(' — ');
  return ['image', 'video', 'audio', 'sticker'].includes(m.kind) ? m.body.replace(/^(?:📷|🎥|🎤|🎵|💟)\s?/u, '').replace(/^(?:Foto|Video|Nota de voz|Audio|Sticker)$/, '') : m.body;
}
export function waItems(talk: Pick<WaTalkDTO, 'accountId' | 'jid' | 'name' | 'isGroup' | 'personId'> & Partial<Pick<WaTalkDTO, 'phone'>>, data: Talk, { me, people }: Pick<BootstrapDTO, 'me' | 'people'>, someone: string, other?: string, numbers: readonly Pick<WaNumberDTO, 'address' | 'personId'>[] = []): Item[] {
  const at = { accountId: talk.accountId, jid: talk.jid, name: talk.name, isGroup: talk.isGroup };
  // En un grupo, quien ya tiene su número en mi libreta sale con su nombre y su cara de chaggu.
  const whose = new Map(talk.isGroup ? numbers.flatMap((n) => waSame(n.address).map((x) => [x, n.personId] as const)) : []), known = (phone?: string) => { const id = phone && whose.get(phone); return id ? people.find((p) => p.id === id) : undefined; };
  return data.messages.map((m): Item => {
    const ready = m.media?.status === 'ready' && m.media.attachment, person = m.personId ? people.find((p) => p.id === m.personId) : known(m.authorPhone);
    return {
      id: m.id, channel: viaOf(talk), at: m.sentAt, mine: m.fromMe, ours: m.fromMe, text: waText(m), files: (m.files ?? []).map((f) => ({ name: f.name, type: '', path: null, ...(f.url ? { url: f.url } : {}) })), ...(m.kind === 'card' ? { card: true } : {}), reactions: (m.reactions ?? []).map((r) => ({ emoji: r.emoji, by: r.name })), talk: at,
      author: m.fromMe ? { key: me.id, name: me.name, personId: me.id } : talk.isGroup ? { key: person?.id ?? m.author ?? '?', name: person?.name ?? m.author ?? someone, personId: person?.id, ...(!person && m.authorPhone ? { phone: m.authorPhone } : {}) } : { key: talk.jid, name: other ?? talk.name, personId: talk.personId ?? undefined, ...(!talk.personId && talk.phone ? { phone: talk.phone } : {}) },
      ...(ready ? { attachments: [ready] } : m.media ? { media: m.media.status === 'ready' ? 'unavailable' : m.media.status } : {}),
    };
  });
}
/** Lo escrito en chaggu, para «Todo». Los hilos, las tarjetas y las llamadas se ven en la pestaña de chaggu. */
export function chagguItems(conv: string, nameOf: (m: MessageDTO) => string, /** Cómo se dice lo que no es texto: un aviso, o algo de una sola vista. Nada: no se muestra. */ say: (m: MessageDTO) => string | null = () => null): Item[] {
  const s = client.getState(), d = s.data; if (!d) return [];
  return (s.conversations[conv]?.messages ?? []).filter((m) => !m.deletedAt).flatMap((m): Item[] => {
    const mine = m.authorId === d.me.id, note = m.kind === 'system', text = note || m.viewOnce ? say(m) ?? '' : m.body, files = note || m.viewOnce ? [] : m.attachments ?? [];
    if (!text && !files.length) return [];
    return [{ id: m.id, channel: 'chaggu' as const, at: m.createdAt, mine, ours: mine, author: { key: m.anon?.key ?? m.authorId ?? '?', name: nameOf(m), personId: m.anon ? undefined : m.authorId ?? undefined }, text, files: [], ...(files.length ? { attachments: files } : {}), reactions: [], seq: m.seq, conv, topicId: m.topicId, ...(note ? { note } : {}) }];
  });
}
/**
 * Todo junto, por fecha. De cada parte se dice desde cuándo está completa (`since`: lo más viejo que se cargó, si queda más atrás), y solo
 * se muestra desde donde lo están todas: si no, un correo de hace un mes saldría pegado a un mensaje de hoy, como si en medio no se
 * hubiera hablado nada.
 */
export function together(parts: { items: Item[]; since: string | null }[]): Item[] {
  const from = parts.reduce((m, p) => (p.since && p.since > m ? p.since : m), '');
  return parts.flatMap((p) => p.items).filter((i) => i.at >= from).sort((a, b) => a.at.localeCompare(b.at));
}
/** Cuál parte frena a «Todo»: la que hay que seguir cargando para ver lo anterior. */
export const holding = <T extends { since: string | null }>(parts: T[]): T | null => parts.reduce<T | null>((m, p) => (p.since && (!m || p.since > m.since!) ? p : m), null);
export type { MailThreadDTO };
