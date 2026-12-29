/**
 * Lo mínimo de los canales (CH140) para abrir un chat: en cuáles hay algo y cuál se está viendo. Va con el arranque de la app, así que
 * aquí no entra nada más: traer mensajes, juntarlos y pintarlos está en canales.ts, que llega después, en los ratos libres (later.tsx).
 * Abrir un chat no le pide nada a WhatsApp, a Teams ni al correo: eso se busca al tocar su pestaña.
 */
import { useSyncExternalStore } from 'react';
import { TEAMS, type BootstrapDTO, type ConversationDTO, type LeftMarkDTO, type MailAroundDTO, type MailBookDTO, type MailProvider, type MailThreadFullDTO, type MailThreadListDTO, type PersonDTO, type PersonSaidDTO, type TeamsAroundDTO, type TeamsBookDTO, type WaAroundDTO, type WaBookDTO, type WaMessageDTO, type WaTalkDTO, type WaWithDTO } from '@tiecoms/contracts';
import { client } from './app-client.ts';
import type { Going, Letter } from './canales.ts';

export type Tab = 'all' | 'chaggu' | 'whatsapp' | 'teams' | 'mail';
export type Where = 'person' | 'chat';
export interface ThreadRef { provider: MailProvider; id: string }
export interface TalkRef { accountId: string; jid: string }
export interface Talk { messages: WaMessageDTO[]; hasMore: boolean }
export interface Loaded<T> { data: T | null; error: unknown; busy: boolean; at: number }
/** Cada cosa que se trae, por su clave: listas de hilos, hilos, chats de WhatsApp o de Teams de alguien, sus mensajes y la gente de una relación. */
export interface Kinds { lists: MailThreadListDTO; threads: MailThreadFullDTO; wa: WaWithDTO; teams: WaWithDTO; talks: Talk; said: PersonSaidDTO[]; waAround: WaAroundDTO; teamsAround: TeamsAroundDTO; mailAround: MailAroundDTO }
type Slots = { [K in keyof Kinds]: Record<string, Loaded<Kinds[K]>> };
/** Parece ser esa persona, pero no es seguro: se pregunta. `name`: como está en mis contactos o como firma. En Teams, `address` es su cuenta. */
export interface Maybe { address: string; name: string | null; email?: string | null; /** Nadie responde por ese nombre y ese correo. */ loose?: boolean }
export interface State extends Slots {
  who: string;
  /** Las libretas: una consulta barata, una vez por sesión, que dice en qué chats hay algo que mostrar. */
  book: MailBookDTO | null; bookError: unknown; waBook: WaBookDTO | null; waError: unknown; teamsBook: TeamsBookDTO | null; teamsError: unknown;
  /** De quién marqué que ya no trabaja en su empresa, o que sigue ahí (contracts/left.ts). */
  marks: ReadonlyMap<string, LeftMarkDTO> | null; marksError: unknown;
  /** A qué correos y números ya se les mandó una invitación a chaggu, y cuándo: así no se repite. */
  invited: ReadonlyMap<string, string>;
  /** Correos y números que parecen de alguien, por canal y persona (`loadMaybe`). */
  maybe: Record<string, { at: number; list: readonly Maybe[] }>;
  tab: Record<string, { tab: Tab; thread?: ThreadRef; talk?: TalkRef }>;
  /** Los correos nuevos que acabo de enviar (`justSent`), y cuál resultó ser cada uno en el buzón. */
  out: Letter[]; real: Record<string, ThreadRef>;
  /** Lo que contesté por otro canal y todavía no aparece en mi buzón, en mi WhatsApp o en mi Teams (`goOut`). */
  going: readonly Going[];
}

const fresh = (who: string): State => ({ who, book: null, bookError: null, waBook: null, waError: null, teamsBook: null, teamsError: null, marks: null, marksError: null, lists: {}, threads: {}, wa: {}, teams: {}, talks: {}, said: {}, waAround: {}, teamsAround: {}, mailAround: {}, invited: new Map(), maybe: {}, tab: {}, out: [], real: {}, going: [] });
let state: State = fresh('');
const subs = new Set<() => void>(), watch = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** Si entró otra persona en este equipo, lo de la anterior ya no existe. */
export const now = () => (state.who === client.getSessionIdentity() ? state : (state = fresh(client.getSessionIdentity())));
export const put = (patch: Partial<State>) => { state = { ...now(), ...patch }; subs.forEach((f) => f()); };
export const canales = () => now();
export const useCanales = <T,>(pick: (s: State) => T): T => useSyncExternalStore(watch, () => pick(now()), () => pick(now()));

export const listKey = (where: Where, id: string) => `${where}/${id}`;
export const threadKey = (r: ThreadRef) => `${r.provider}:${r.id}`;
export const talkKey = (r: TalkRef) => `${r.accountId}|${r.jid}`;
/** Un chat de Teams se ve y se contesta como uno de WhatsApp: lo que cambia es la cuenta. */
export const isTeams = (r: Pick<TalkRef, 'accountId'>) => r.accountId === TEAMS;
export const openTab = (conv: string, tab: Tab, at?: ThreadRef | TalkRef) => put({ tab: { ...now().tab, [conv]: { tab, ...(!at ? {} : 'jid' in at ? { talk: { accountId: at.accountId, jid: at.jid } } : { thread: { provider: at.provider, id: at.id } }) } } });
/** A lo de chaggu, que es donde abre un chat siempre; si ahí se está contestando algo que llegó por otro canal, eso no se toca. */
export const toChaggu = (conv: string) => { const at = now().tab[conv]; if (at && at.tab !== 'chaggu') openTab(conv, 'chaggu'); };
/** Un correo recién enviado no sabe todavía cuál es en el buzón: al aparecer, quien lo tenga abierto sigue en el de verdad. */
export const useReal = <T extends ThreadRef | undefined>(r: T): T => useCanales((s) => (r && (s.real[threadKey(r)] as T)) || r);

/** Si justo cambió lo privado de WhatsApp, el cliente bota la respuesta: se pide otra vez, que ya viene filtrada. */
export async function steady<T>(get: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) try { return await get(); } catch (e) { if (n > 4 || (e as { code?: string })?.code !== 'wa_privacy_changed') throw e; await new Promise((r) => setTimeout(r, 200 * n)); }
}
const asking = new Map<string, Promise<void>>();
export function loadOne<K extends 'book' | 'waBook' | 'teamsBook' | 'marks'>(slot: K, bad: 'bookError' | 'waError' | 'teamsError' | 'marksError', get: () => Promise<NonNullable<State[K]>>, again: boolean): Promise<void> {
  const on = asking.get(slot);
  if (now()[slot] && !again) return Promise.resolve();
  if (on && !again) return on;
  const who = client.getSessionIdentity(), mine = () => client.getSessionIdentity() === who && asking.get(slot) === job;
  const job: Promise<void> = steady(get).then((x) => { if (mine()) put({ [slot]: x, [bad]: null } as Partial<State>); }, (e) => { if (mine()) put({ [bad]: e } as Partial<State>); }).finally(() => { if (asking.get(slot) === job) asking.delete(slot); });
  asking.set(slot, job);
  return job;
}
/**
 * ¿Esta persona puede conectar su buzón? No es lo mismo que `features.mail`, con el que cualquiera ve los correos que alguien llevó a un chat.
 * Un servidor de antes no lo dice: ahí es para todos.
 */
export const canMail = (d: BootstrapDTO | null | undefined) => d?.features?.mail === true && d.features.mailbox !== false;
export const mailOn = () => canMail(client.getState().data);
export const loadBook = (again = false): Promise<void> => (mailOn() ? loadOne('book', 'bookError', () => client.mailBook(), again) : Promise.resolve());
export const loadWaBook = (again = false): Promise<void> => loadOne('waBook', 'waError', () => client.waBook(), again);
/** A quien no tiene Teams conectado no se le vuelve a preguntar: para esa persona Teams no existe en ningún chat. */
export const loadTeamsBook = (again = false): Promise<void> => (client.getState().data?.features?.teams ? loadOne('teamsBook', 'teamsError', () => client.teamsBook(), again) : Promise.resolve());
export const loadBooks = () => { void loadBook(); void loadWaBook(); void loadTeamsBook(); };
/** Al abrir la app, en un rato libre: así la fila de canales ya está cuando se abre el primer chat, y no aparece tarde. */
export const warmBooks = () => { const h = setTimeout(loadBooks, 1200); return () => clearTimeout(h); };

// ---------- En qué chats hay algo ----------
const once = <K extends object, V>(make: (k: K) => V) => { const had = new WeakMap<K, V>(); return (k: K): V => { let v = had.get(k); if (v === undefined) { v = make(k); had.set(k, v); } return v; }; };
const agents = once((people: readonly PersonDTO[]) => new Set(people.flatMap((p) => (p.kind === 'agent' ? [p.id] : [])))), mailed = once((book: MailBookDTO) => new Set(book.contacts.flatMap((c) => (c.channel === 'mail' && c.personId ? [c.personId] : []))));
export const humans = (d: BootstrapDTO, conv: ConversationDTO) => { const bots = agents(d.people); return conv.memberIds.filter((id) => id !== d.me.id && !bots.has(id)); };
export const withoutMail = (d: BootstrapDTO, book: MailBookDTO, conv: ConversationDTO) => { const has = mailed(book); return humans(d, conv).filter((id) => !has.has(id)); };
/** ¿Alcanza lo guardado para buscar los correos de este chat? La misma cuenta que hace el servidor. */
export function enough(d: BootstrapDTO, book: MailBookDTO, conv: ConversationDTO) {
  if (conv.kind !== 'direct' && conv.anonAllowed) return false;
  const all = humans(d, conv).length, known = all - withoutMail(d, book, conv).length;
  return known > 0 && known >= Math.min(2, all);
}
export const hasMail = (d: BootstrapDTO, book: MailBookDTO | null, conv: ConversationDTO) => !!book && book.accounts > 0 && (book.chats.includes(conv.id) || enough(d, book, conv));
/** Con esa persona tengo chat por ahí, o puse uno en este chat. */
const talksHere = (d: BootstrapDTO, book: Pick<WaBookDTO, 'people' | 'chats'>, conv: ConversationDTO) => book.chats.includes(conv.id) || (conv.kind === 'direct' && humans(d, conv).some((id) => book.people.includes(id)));
export const hasWa = (d: BootstrapDTO, book: WaBookDTO | null, conv: ConversationDTO) => !!book && book.accounts > 0 && talksHere(d, book, conv);
export const hasTeams = (d: BootstrapDTO, book: TeamsBookDTO | null, conv: ConversationDTO) => book?.status === 'active' && talksHere(d, book, conv);

// ---------- Cuál se está viendo ----------
export interface Channel { on: boolean; mail: boolean; wa: boolean; teams: boolean; tab: Tab; thread?: ThreadRef; talk?: TalkRef }
/** El hilo que se ve: el escogido, o el único que hay. */
export const opened = (ch: Channel, list?: Loaded<{ threads: readonly ThreadRef[]; next: unknown }>): ThreadRef | undefined => (ch.tab !== 'mail' ? undefined : ch.thread ?? (list?.data?.threads.length === 1 && !list.data.next ? list.data.threads[0] : undefined));
/** El chat de WhatsApp o de Teams que se ve, según la pestaña: el escogido o el más reciente. */
export const openedTalk = (ch: Channel, wa?: Loaded<Pick<WaWithDTO, 'chats'>>, teams?: Loaded<Pick<WaWithDTO, 'chats'>>): WaTalkDTO | undefined => { const all = (ch.tab === 'whatsapp' ? wa : ch.tab === 'teams' ? teams : undefined)?.data?.chats ?? []; return (ch.talk && all.find((x) => talkKey(x) === talkKey(ch.talk!))) || all[0]; };
