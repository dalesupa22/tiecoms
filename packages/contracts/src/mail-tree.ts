/**
 * Un hilo de correo leído como conversación (CH140, docs/CORREO.md › Hilos como chat). Un hilo no es una fila, es un árbol: alguien
 * reenvía un correo a otra persona, suma gente en la respuesta o le contesta a uno solo, y al buzón todo llega revuelto.
 *
 * Se separa por quién recibió cada correo. Lo que vieron todos es el hilo; lo que vieron menos personas (me escribieron solo a mí) u otras
 * (se lo reenvié a alguien) es un aparte. Se decide por los destinatarios y por a cuál contesta, nunca por lo que dice el texto, que lo
 * escribe cualquiera. Ante la duda es un aparte: al revés, lo que alguien me dijo a solas terminaría en un chat o en la respuesta de todos.
 */
import { bouncedIn, isMailer } from './left.ts';
import { isForward, lettersIn, personKey, REACTION, whatTheySaid, type MailPerson } from './mail-chat.ts';
import { quotedIn, type QuotedMail } from './mail-quote.ts';
import { isRobot } from './people.ts';

export interface TreeMail {
  id: string; at: string; from: MailPerson | null; to: readonly MailPerson[]; cc: readonly MailPerson[]; subject: string;
  /** El correo del hilo al que contesta, si el buzón lo dice. Sin él se busca el que más se le parece en quiénes están. */ parent?: string | null;
  /** Lo que dice, o su comienzo: por ahí se reconoce una reacción y un correo rebotado. */ body?: string;
}
/** Quienes van juntos en un hilo: lo de todos, o un aparte. */
export interface MailCircle<M> {
  /** null: lo de todos. Un aparte se llama como su primer correo. */ id: string | null; mails: M[];
  /** Quiénes están, sin contarme, con la dirección que usaron de última. */ people: MailPerson[];
  /** El correo del hilo del que salió el aparte. */ of: string | null;
  /** El aparte empezó porque alguien le reenvió un correo a quien no estaba. */ fwd: boolean;
  /** Lo último que alguien escribió: por eso se sabe si espera respuesta. Un aviso automático no cuenta. */ last: M | null;
  /** El correo que se contesta: el último que recibieron todos los que están. El buzón cita ese debajo de la respuesta, y así nadie recibe algo que no era para él. */ base: M | null;
  /** Lo que ya tienen todos los que están, también de antes de apartarse. A quien entra se le cita solo esto: con lo demás, alguien se enteraría de lo que no le mandaron. */ known: M[];
}
export interface MailPlace { /** El aparte donde va, o null. */ aside: string | null; added: MailPerson[]; left: MailPerson[]; /** Reenvía uno. */ fwd: boolean }
export interface MailTree<M> { /** Todos, del más viejo al más nuevo. */ mails: M[]; main: MailCircle<M>; asides: MailCircle<M>[]; place: Map<string, MailPlace>; /** Con quiénes sigo hablando si no escojo: el aparte, o null si es con todos. */ front: string | null }

const norm = (s: string) => s.toLowerCase().trim();
const AUTO = /^\s{0,20}(?:(?:respuesta|resposta) autom[aá]tica|r[eé]ponse automatique|automatic reply|auto[ -]?reply|out of (?:the )?office|fuera de (?:la )?oficina|(?:tentatively )?accepted|aceptad[oa]|aceito|declined|rechazad[oa]|recusad[oa]|tentative|provisional)(?:\s{1,3}re)?\s{0,3}:/i;
/** Nadie lo escribió para el hilo (un aviso de que no está, un rebote, una reacción): ni cambia quiénes están ni espera respuesta. */
export const isAutoMail = (m: Pick<TreeMail, 'from' | 'subject' | 'body'>): boolean => (!!m.from && (isMailer(m.from.email) || isRobot(m.from.email))) || AUTO.test(m.subject) || REACTION.test((m.body ?? '').slice(0, 600));

type Who = Map<string, MailPerson[]>;
interface Ring { mails: number[]; people: Who; of: number; fwd: boolean }

export function mailTree<M extends TreeMail>(mails: readonly M[], isMine: (email: string) => boolean = () => false): MailTree<M> {
  const list = [...mails].sort((a, b) => a.at.localeCompare(b.at)), index = new Map(list.map((m, i) => [m.id, i])), all = list.map((m) => [m.from, ...m.to, ...m.cc].filter((p): p is MailPerson => !!p?.email));
  // Una dirección sale a veces con el nombre y a veces sola: es la misma persona. Vale el nombre con que ella firma y, si no ha escrito, el que le pusieron.
  const named = new Map<string, string>(), names = new Map<string, string>(), keyOf = (p: MailPerson) => named.get(norm(p.email)) ?? personKey(p), called = (p: MailPerson) => !!p.name && !p.name.includes('@');
  for (const p of [...list.flatMap((m) => (m.from?.email ? [m.from] : [])), ...all.flat()]) {
    const e = norm(p.email), k = personKey(p);
    if (k !== e && !named.has(e)) named.set(e, k);
    if (called(p) && !names.has(e)) names.set(e, p.name!);
  }
  // Otra dirección con mi nombre también soy yo (un alias, mi correo personal): le sigue llegando, pero nadie me deja a mí por fuera.
  const self = new Set(all.flat().filter((p) => isMine(p.email)).map(keyOf)), me = (p: MailPerson) => isMine(p.email) || self.has(keyOf(p));
  // Un robot no es alguien a quien se deje por fuera, salvo que en el hilo no haya nadie más.
  const robot = (e: string) => isRobot(e) || isMailer(e), human = all.flat().some((p) => !me(p) && !robot(p.email));
  const auto = list.map(isAutoMail), quiet = (i: number) => human && auto[i]!;
  const who = all.map((people): Who => {
    const out: Who = new Map();
    for (const p of people) {
      if (me(p) || isMailer(p.email) || (human && isRobot(p.email))) continue;
      const k = keyOf(p), was = out.get(k) ?? [];
      if (!was.some((x) => norm(x.email) === norm(p.email))) out.set(k, [...was, called(p) ? p : { ...p, name: names.get(norm(p.email)) ?? null }]);
    }
    return out;
  });
  // Las direcciones que ya no existen: les rebotó un correo y no volvieron a escribir. A quien solo tiene de esas nadie lo dejó por fuera.
  const gone = new Set<string>();
  for (const m of list) if (m.from) { gone.delete(norm(m.from.email)); for (const e of bouncedIn(m.from.email, m.body ?? '')) gone.add(e); }
  const alive = (l: readonly MailPerson[] = []) => l.some((x) => !gone.has(norm(x.email))), covers = (a: Who, b: Who) => [...b].every(([k, l]) => a.has(k) || !alive(l));
  const author = (i: number) => { const f = list[i]!.from; return f?.email && !me(f) ? keyOf(f) : null; };

  // A cuál contesta cada uno.
  const up: number[] = [];
  list.forEach((m, i) => {
    let p = m.parent ? index.get(m.parent) ?? -1 : -1;
    if (p < 0 || p >= i) {
      const by = author(i), before = list.map((_, j) => j).slice(0, i).filter((j) => !quiet(j)), saw = by ? before.filter((j) => who[j]!.has(by)) : before;
      let best = -1; p = -1;
      for (const j of saw.length ? saw : before) {
        const both = [...who[i]!.keys()].filter((k) => who[j]!.has(k)).length, alike = (both + 1) / (who[i]!.size + who[j]!.size - both + 1);
        if (alike >= best) { best = alike; p = j; }
      }
    }
    while (p >= 0 && quiet(p) && up[p]! >= 0) p = up[p]!;
    up.push(p);
  });
  // «RV: …» al contestar uno que ya decía «RV: …» no es reenviarlo otra vez, salvo que vaya solo a gente nueva.
  const fwd = list.map((m, i) => isForward('', m.body) || (isForward(m.subject) && !(up[i]! >= 0 && isForward(list[up[i]!]!.subject) && [...who[i]!.keys()].some((k) => who[up[i]!]!.has(k)))));
  /** Un grupo que sigue sin alguien, y no un comentario a sus espaldas: siguen casi todos, y a quien falta nadie le vuelve a escribir por otro lado. */
  const goesOn = (i: number, p: number, lost: string[]) => {
    const kept = [...who[p]!.keys()].filter((k) => who[i]!.has(k)).length, by = author(p);
    if (kept < 2 || kept * 2 < who[p]!.size || (by && !who[i]!.has(by))) return false;
    const mine = new Set([i]);
    for (let j = i + 1; j < list.length; j++) { if (mine.has(up[j]!)) mine.add(j); else if (!quiet(j) && lost.some((k) => who[j]!.has(k))) return false; }
    return true;
  };

  const main: Ring = { mails: [], people: new Map(), of: -1, fwd: false }, rings = [main], where: Ring[] = [], news: Omit<MailPlace, 'aside'>[] = [];
  list.forEach((_, i) => {
    const p = up[i]!, has = who[i]!, by = author(i);
    let ring = p < 0 ? main : where[p]!, left: MailPerson[] = [];
    if (p >= 0 && !quiet(i) && !covers(has, ring.people)) {
      const lost = [...who[p]!].filter(([k, l]) => !has.has(k) && alive(l)).map(([k]) => k);
      if (covers(has, main.people)) ring = main;
      // Contestó uno de antes de que sumaran a alguien: sigue siendo de todos. Pero si solo lo vi yo, es un aparte.
      else if (lost.length || has.size < 2) {
        const same = rings.find((r) => r !== main && r.people.size === has.size && covers(has, r.people));
        if (same) ring = same;
        else if (lost.length && goesOn(i, p, lost)) { left = lost.flatMap((k) => ring.people.get(k)?.slice(0, 1) ?? []); for (const k of lost) ring.people.delete(k); }
        else { ring = { mails: [], people: new Map(), of: p, fwd: fwd[i]! && [...has.keys()].some((k) => !who[p]!.has(k)) }; rings.push(ring); }
      }
    } else if (p >= 0 && !quiet(i) && ring !== main && covers(has, main.people)) ring = main;
    const added = ring.mails.length && !quiet(i) ? [...has].filter(([k]) => k !== by && !ring.people.has(k)).map(([, l]) => l[0]!) : [];
    // El primero, aunque lo mande un robot, dice con quiénes se empezó.
    if (!quiet(i) || !ring.mails.length) for (const [k, l] of has) ring.people.set(k, l);
    ring.mails.push(i); where.push(ring); news.push({ added, left, fwd: fwd[i]! });
  });

  const idOf = (r: Ring) => (r === main ? null : list[r.mails[0]!]!.id), line = (r: Ring): number[] => [...(r.of < 0 ? [] : line(where[r.of]!).filter((i) => i <= r.of)), ...r.mails];
  const circle = (r: Ring): MailCircle<M> => {
    const said = r.mails.filter((i) => !quiet(i)), last = said.at(-1) ?? r.mails.at(-1), base = [...said].reverse().find((i) => covers(who[i]!, r.people)) ?? last;
    const both = line(r).filter((i) => !quiet(i) && covers(who[i]!, r.people)), known = both.length || base === undefined ? both : [base];
    const here = [...r.people.values()].filter(alive), also = new Map(r.mails.flatMap((i) => all[i]!.filter((p) => me(p) && !isMine(p.email)).map((p) => [norm(p.email), p] as const)));
    return { id: idOf(r), mails: r.mails.map((i) => list[i]!), people: [...(here.length ? here : [...r.people.values()]).flat(), ...also.values()], of: r.of < 0 ? null : list[r.of]!.id, fwd: r.fwd, last: last === undefined ? null : list[last]!, base: base === undefined ? null : list[base]!, known: known.map((i) => list[i]!) };
  };
  // Lo que yo le mandé aparte a alguien no cambia con quién hablo: sigue siendo con quien me escribió de último.
  const said = list.map((_, i) => i).filter((i) => !quiet(i)), mine = (i: number) => !!list[i]!.from && isMine(list[i]!.from!.email), last = said.at(-1);
  const front = last === undefined ? main : mine(last) && where[last] !== main ? where[[...said].reverse().find((i) => !mine(i)) ?? -1] ?? main : where[last]!;
  return { mails: list, main: circle(main), asides: rings.slice(1).map(circle), place: new Map(list.map((m, i) => [m.id, { aside: idOf(where[i]!), ...news[i]! }])), front: idOf(front) };
}

/**
 * A quién se le responde: a todos los de ese círculo. Va para el último de ellos que escribió y es de afuera; si no, para quien mandó el
 * último. Quien salió no vuelve a entrar, y quien entró de últimas no se queda por fuera.
 */
export function answerTo<M extends TreeMail>(t: MailTree<M>, c: MailCircle<M>, isOurs: (email: string) => boolean = () => false): { to: MailPerson[]; cc: MailPerson[] } | null {
  const by = new Map(c.people.map((p) => [norm(p.email), p])), wrote = [...t.mails, ...c.mails].reverse().flatMap((m) => (m.from ? [norm(m.from.email)] : [])).filter((e) => by.has(e));
  const main = by.get(wrote.find((e) => !isOurs(e)) ?? wrote[0] ?? c.last?.to.map((p) => norm(p.email)).find((e) => by.has(e)) ?? '') ?? c.people[0];
  return main ? { to: [main], cc: c.people.filter((p) => p !== main) } : null;
}
/** Lo que se lleva a un chat al llevar el hilo hasta ese correo: lo de su círculo y, si es un aparte, lo de todos hasta donde se separó. `of`: de dónde salió cada aparte. */
export function pathTo(items: readonly { id: string; aside?: string }[], of: ReadonlyMap<string, string | null>, id: string): string[] {
  const at = items.findIndex((x) => x.id === id), aside = items[at]?.aside, from = aside ? of.get(aside) : null;
  return [...(from ? pathTo(items, of, from) : []), ...items.slice(0, at + 1).filter((x) => x.aside === aside).map((x) => x.id)];
}

export interface RawMail<F = string> extends TreeMail {
  from: MailPerson; to: MailPerson[]; cc: MailPerson[]; body: string; files?: F[];
  /** Contesta a un correo que no me llegó: ya venían hablando. */ orphan?: boolean;
}
export interface MailBubble<F = string> {
  id: string; at: string; from: MailPerson; to: MailPerson[]; cc: MailPerson[]; text: string; /** Se quitó algo: el correo completo se ve aparte. */ trimmed: boolean; files: F[];
  reactions: { emoji: string; by: string }[]; added: MailPerson[]; /** Ya estaba en el hilo y ahora aparece con otra dirección (`personKey`). */ again?: MailPerson[];
  /** No lo vieron todos: es de este aparte. */ aside?: string;
  /** El correo del hilo al que contesta, cuando el buzón lo dice. */ re?: string;
  /** Desde este correo siguen sin ellos. */ left?: MailPerson[];
  /** Lo que trae adentro, del más viejo al más nuevo: el correo que reenvía (`fwd`) o lo que venían hablando antes de que me llegara. */ quoted?: QuotedMail[]; fwd?: true;
  /** Lo reenvió sin escribir nada. */ bare?: true;
}
/** Lo de adentro que ya se lee en el hilo. Cada buzón parte los renglones a su modo: se comparan solo letras y números. */
function already<F>(q: QuotedMail, said: readonly MailBubble<F>[]): string | undefined {
  const x = lettersIn(q.text), by = q.from && personKey(q.from), mail = q.from?.email;
  return said.find((b) => {
    if (by && by !== personKey(b.from) && mail !== norm(b.from.email)) return false;
    const y = lettersIn(b.text), n = Math.min(x.length, y.length);
    return n >= 20 ? x.slice(0, n) === y.slice(0, n) : !!by && x === y && !!q.at && Math.abs(Date.parse(`${q.at}Z`) - Date.parse(b.at)) < 26 * 3_600_000;
  })?.id;
}
export function readThread<F = string>(mails: readonly RawMail<F>[], isMine: (email: string) => boolean = () => false): { items: MailBubble<F>[]; tree: MailTree<RawMail<F>> } {
  const list = [...mails].sort((a, b) => a.at.localeCompare(b.at)), tree = mailTree(list, isMine);
  const seen = new Set<string>(), known = new Map<string, MailPerson>(), out: MailBubble<F>[] = [];
  const late: { mail: RawMail<F>; emoji: string; by: string; quoted: string }[] = [];
  const spot = (m: RawMail<F>) => { const { aside } = tree.place.get(m.id)!; return aside ? { aside } : {}; };
  for (const m of list) {
    const people = [m.from, ...m.to, ...m.cc];
    const again = seen.size ? people.filter((p, i) => !seen.has(norm(p.email)) && people.findIndex((x) => norm(x.email) === norm(p.email)) === i).flatMap((p) => { const was = known.get(personKey(p)); return was ? [{ email: p.email, name: p.name ?? was.name }] : []; }) : [];
    for (const p of people) { const k = personKey(p); seen.add(norm(p.email)); if (!known.get(k)?.name) known.set(k, p); }
    const r = REACTION.exec(m.body.slice(0, 600));
    if (r) { late.push({ mail: m, emoji: r[1]!, by: m.from.name ?? m.from.email, quoted: m.body.slice(r[0].length) }); continue; }
    const own = whatTheySaid(m.body, m.from.name), { added, left, fwd } = tree.place.get(m.id)!;
    // Lo que cita una respuesta ya está en el hilo. Lo de un reenvío, o lo de antes de que me sumaran, no.
    const inside = fwd || m.orphan || m === list[0] ? quotedIn(m.body) : [];
    const quoted = inside.flatMap((q, i) => { const id = already(q, out); return !id ? [q] : fwd && i === inside.length - 1 ? [{ ...q, text: '', id }] : []; });
    // Un reenvío sin comentario no trae nada propio: ahí lo reenviado es el mensaje.
    const text = own || (isForward('', m.body) ? m.body.trim() : '');
    out.push({ id: m.id, at: m.at, from: m.from, to: m.to, cc: m.cc, text, trimmed: text.length < m.body.trim().length, files: m.files ?? [], reactions: [], added, ...(again.length ? { again } : {}), ...spot(m), ...(m.parent && out.some((b) => b.id === m.parent) ? { re: m.parent } : {}),
      ...(left.length ? { left } : {}), ...(quoted.length ? { quoted, ...(fwd ? { fwd: true as const } : {}), ...(own ? {} : { bare: true as const }) } : {}) });
  }
  // La reacción cita el mensaje al que responde: el primer texto citado dice cuál es.
  for (const r of late) {
    const said = r.quoted.slice(0, 20_000).replace(/^[> \t]+/gm, '').replace(/<[^>]{0,400}>|\*/g, '').replace(/\s+/g, ' ');
    let best: MailBubble<F> | null = null, where = Infinity;
    for (const b of out) {
      const key = b.text.replace(/\s+/g, ' ').slice(0, 36), i = key.length > 5 ? said.indexOf(key) : -1;
      if (i >= 0 && i < where) { best = b; where = i; }
    }
    if (best) best.reactions.push({ emoji: r.emoji, by: r.by });
    else out.push({ id: r.mail.id, at: r.mail.at, from: r.mail.from, to: r.mail.to, cc: r.mail.cc, text: r.emoji, trimmed: true, files: [], reactions: [], added: [], ...spot(r.mail) });
  }
  return { items: out.sort((a, b) => a.at.localeCompare(b.at)), tree };
}
export const mailToChat = <F = string>(mails: readonly RawMail<F>[], isMine?: (email: string) => boolean): MailBubble<F>[] => readThread(mails, isMine).items;
