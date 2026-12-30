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
import { isNoReply, isRobot } from './people.ts';

export interface TreeMail {
  id: string; at: string; from: MailPerson | null; to: readonly MailPerson[]; cc: readonly MailPerson[]; subject: string;
  /** El correo del hilo al que contesta, si el buzón lo dice. Sin él se busca el que más se le parece en quiénes están. */ parent?: string | null;
  /** Contesta a uno que no está aquí, porque no me lo mandaron o ya lo borré: ya venían hablando. */ orphan?: boolean;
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
  /** Todo lo que se ha dicho ahí, con lo de antes de apartarse. */ line: M[];
}
export interface MailPlace { /** El aparte donde va, o null. */ aside: string | null; added: MailPerson[]; left: MailPerson[]; /** Reenvía uno. */ fwd: boolean }
export interface MailTree<M> { /** Todos, del más viejo al más nuevo. */ mails: M[]; main: MailCircle<M>; asides: MailCircle<M>[]; place: Map<string, MailPlace>; /** Con quiénes sigo hablando si no escojo: el aparte, o null si es con todos. */ front: string | null; /** ¿Esa persona recibió ese correo, o lo escribió? */ got: (id: string, p: MailPerson) => boolean }

const norm = (s: string) => s.toLowerCase().trim();
const AUTO = /^\s{0,20}(?:(?:respuesta|resposta) autom[aá]tica|r[eé]ponse automatique|automatic reply|auto[ -]?reply|out of (?:the )?office|fuera de (?:la )?oficina|(?:tentatively )?accepted|aceptad[oa]|aceito|declined|rechazad[oa]|recusad[oa]|tentative|provisional)(?:\s{1,3}re)?\s{0,3}:/i;
/** Nadie lo escribió para el hilo (un aviso de que no está, un rebote, una reacción): ni cambia quiénes están ni espera respuesta. */
export const isAutoMail = (m: Pick<TreeMail, 'from' | 'subject' | 'body'>, robot: (email: string) => boolean = (e) => isMailer(e) || isRobot(e)): boolean => (!!m.from && robot(m.from.email)) || AUTO.test(m.subject) || REACTION.test((m.body ?? '').slice(0, 600));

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
  // Un robot no es alguien a quien se deje por fuera, salvo que en el hilo no haya nadie más. El buzón de un área al que le escriben sí es alguien.
  const written = new Set(list.flatMap((m) => [...m.to, ...m.cc].map((p) => norm(p.email)))), robot = (e: string) => isMailer(e) || isNoReply(e) || (isRobot(e) && !written.has(norm(e)));
  const human = all.flat().some((p) => !me(p) && !robot(p.email)), auto = list.map((m) => isAutoMail(m, robot)), quiet = (i: number) => human && auto[i]!;
  const who = all.map((people): Who => {
    const out: Who = new Map();
    for (const p of people) {
      if (me(p) || isMailer(p.email) || (human && robot(p.email))) continue;
      const k = keyOf(p), was = out.get(k) ?? [];
      if (!was.some((x) => norm(x.email) === norm(p.email))) out.set(k, [...was, called(p) ? p : { ...p, name: names.get(norm(p.email)) ?? null }]);
    }
    return out;
  });
  // Las direcciones que ya no existen, desde que les rebotó un correo y si no volvieron a escribir. A quien solo tiene de esas nadie lo deja por fuera; antes de que rebotara (`at`), sí.
  const gone = new Map<string, number>();
  list.forEach((m, i) => { if (!m.from) return; gone.delete(norm(m.from.email)); for (const e of bouncedIn(m.from.email, m.body ?? '')) if (!gone.has(e)) gone.set(e, i); });
  const alive = (l: readonly MailPerson[] = [], at = list.length) => l.some((x) => (gone.get(norm(x.email)) ?? at) >= at), covers = (a: Who, b: Who, at?: number) => [...b].every(([k, l]) => a.has(k) || !alive(l, at));
  const author = (i: number) => { const f = list[i]!.from; return f?.email && !me(f) ? keyOf(f) : null; };

  // A cuál contesta cada uno, y si eso lo dice el buzón o se dedujo: a Outlook no le llega cuando la otra persona escribe desde otro programa.
  const up: number[] = [], sure: boolean[] = [];
  list.forEach((m, i) => {
    let p = m.parent ? index.get(m.parent) ?? -1 : -1, told = p >= 0 && p < i;
    if (!told) {
      const by = author(i), before = list.map((_, j) => j).slice(0, i).filter((j) => !quiet(j)), saw = by ? before.filter((j) => who[j]!.has(by)) : before;
      let best = -1; p = -1;
      for (const j of saw.length ? saw : before) {
        const both = [...who[i]!.keys()].filter((k) => who[j]!.has(k)).length, alike = (both + 1) / (who[i]!.size + who[j]!.size - both + 1);
        if (alike >= best) { best = alike; p = j; }
      }
      // Antes solo hay avisos automáticos: el primero dice con quiénes se empezó.
      if (p < 0 && i) p = 0;
    }
    while (p >= 0 && quiet(p) && up[p]! >= 0) { told &&= sure[p]!; p = up[p]!; }
    up.push(p); sure.push(told);
  });
  // «RV: …» al contestar uno que ya decía «RV: …» no es reenviarlo otra vez, salvo que vaya solo a gente nueva.
  const fwd = list.map((m, i) => isForward('', m.body) || (isForward(m.subject) && !(up[i]! >= 0 && isForward(list[up[i]!]!.subject) && [...who[i]!.keys()].some((k) => who[up[i]!]!.has(k)))));
  /** Un grupo que sigue sin alguien, y no un comentario a sus espaldas: siguen casi todos, y ninguno de ellos le vuelve a escribir por otro lado. Lo que solo es entre esa persona y yo no cuenta. */
  const goesOn = (i: number, p: number, lost: string[]) => {
    const kept = [...who[p]!.keys()].filter((k) => who[i]!.has(k)).length, by = author(p);
    if (kept < 2 || kept * 2 < who[p]!.size || (by && !who[i]!.has(by))) return false;
    const mine = new Set([i]);
    for (let j = i + 1; j < list.length; j++) { if (mine.has(up[j]!)) mine.add(j); else if (!quiet(j) && lost.some((k) => who[j]!.has(k)) && [...who[j]!.keys()].some((k) => !lost.includes(k) && who[p]!.has(k))) return false; }
    return true;
  };

  const main: Ring = { mails: [], people: new Map(), of: -1, fwd: false }, rings = [main], where: Ring[] = [], news: Omit<MailPlace, 'aside'>[] = [];
  list.forEach((_, i) => {
    const p = up[i]!, has = who[i]!, by = author(i);
    let ring = p < 0 ? main : where[p]!, left: MailPerson[] = [];
    // Contesta algo que yo no tengo y trae a alguien que no estaba: nadie le mandó lo de antes, y eso queda aparte.
    if (p >= 0 && !quiet(i) && !sure[i] && list[i]!.orphan && main.people.size && covers(has, main.people, i) && [...has.keys()].some((k) => !main.people.has(k))) {
      const early: Ring = { mails: main.mails, people: main.people, of: -1, fwd: fwd[main.mails[0]!]! };
      for (const j of early.mails) where[j] = early;
      rings.push(early); main.mails = []; main.people = new Map(); ring = main;
    }
    if (p >= 0 && !quiet(i) && !covers(has, ring.people, i)) {
      // Sin saber a cuál contesta, cuentan todos los que ya estaban: suponer que contestó uno viejo le mandaría la respuesta a quien acaban de dejar por fuera.
      const lost = [...(sure[i] ? who[p]! : ring.people)].filter(([k, l]) => !has.has(k) && alive(l, i)).map(([k]) => k);
      if (covers(has, main.people, i)) ring = main;
      // Contestó uno de antes de que sumaran a alguien: sigue siendo de todos. Pero si solo lo vi yo, es un aparte.
      else if (lost.length || has.size < 2) {
        const same = rings.find((r) => r !== main && r.people.size === has.size && covers(has, r.people, i));
        if (same) ring = same;
        else if (lost.length && goesOn(i, p, lost)) { left = lost.flatMap((k) => ring.people.get(k)?.slice(0, 1) ?? []); for (const k of lost) ring.people.delete(k); }
        else { ring = { mails: [], people: new Map(), of: p, fwd: fwd[i]! && [...has.keys()].some((k) => !who[p]!.has(k)) }; rings.push(ring); }
      }
    } else if (p >= 0 && !quiet(i) && ring !== main && covers(has, main.people, i)) ring = main;
    const added = ring.mails.length && !quiet(i) ? [...has].filter(([k]) => k !== by && !ring.people.has(k)).map(([, l]) => l[0]!) : [];
    // El primero, aunque lo mande un robot, dice con quiénes se empezó.
    if (!quiet(i) || !ring.mails.length) for (const [k, l] of has) ring.people.set(k, l);
    ring.mails.push(i); where.push(ring); news.push({ added, left, fwd: fwd[i]! });
  });

  // Sumaron a dos por separado y no hay un correo que tengan los dos: se sigue con los del último, como en cualquier buzón. Con todos, a uno le llegaría citado lo que no le mandaron.
  for (const r of rings) {
    const said = r.mails.filter((i) => !quiet(i)), last = said.findLast((i) => who[i]!.size);
    if (last === undefined || said.some((i) => covers(who[i]!, r.people))) continue;
    for (const [k, l] of [...r.people]) if (!who[last]!.has(k)) {
      if (alive(l)) news[said[said.findLastIndex((i) => who[i]!.has(k)) + 1]!]!.left.push(l[0]!);
      r.people.delete(k);
    }
  }

  const idOf = (r: Ring) => (r === main ? null : list[r.mails[0]!]!.id), line = (r: Ring): number[] => [...(r.of < 0 ? [] : line(where[r.of]!).filter((i) => i <= r.of)), ...r.mails];
  const circle = (r: Ring): MailCircle<M> => {
    const said = r.mails.filter((i) => !quiet(i)), last = said.at(-1) ?? r.mails.at(-1), base = [...said].reverse().find((i) => covers(who[i]!, r.people)) ?? last, path = line(r);
    const both = path.filter((i) => !quiet(i) && covers(who[i]!, r.people)), known = both.length || base === undefined ? both : [base];
    // Mi otra dirección sigue recibiendo solo si estaba en el que se contesta: con mi nombre puede haber alguien más, y no se le manda lo que me dijeron a mí.
    const here = [...r.people.values()].filter((l) => alive(l)), also = new Map((base === undefined ? [] : all[base]!).filter((p) => me(p) && !isMine(p.email)).map((p) => [norm(p.email), p] as const));
    return { id: idOf(r), mails: r.mails.map((i) => list[i]!), people: [...(here.length ? here : [...r.people.values()]).flat(), ...also.values()], of: r.of < 0 ? null : list[r.of]!.id, fwd: r.fwd, last: last === undefined ? null : list[last]!, base: base === undefined ? null : list[base]!, known: known.map((i) => list[i]!), line: path.map((i) => list[i]!) };
  };
  // Lo que yo le mandé aparte a alguien no cambia con quién hablo: sigue siendo con quien me escribió de último.
  const said = list.map((_, i) => i).filter((i) => !quiet(i)), mine = (i: number) => !!list[i]!.from && isMine(list[i]!.from!.email), last = said.at(-1);
  const front = last === undefined ? main : mine(last) && where[last] !== main ? where[[...said].reverse().find((i) => !mine(i)) ?? -1] ?? main : where[last]!;
  return { mails: list, main: circle(main), asides: rings.slice(1).map(circle), place: new Map(list.map((m, i) => [m.id, { aside: idOf(where[i]!), ...news[i]! }])), front: idOf(front),
    got: (id, p) => { const i = index.get(id)!; return who[i]!.has(keyOf(p)) || all[i]!.some((x) => norm(x.email) === norm(p.email)); } };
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
/**
 * Qué se les cita a quienes va la respuesta. A quien nunca estuvo en la charla (`fresh`), lo que ya tienen todos los que están. A quien estuvo y
 * dejaron por fuera, solo lo que alcanzó a recibir: el resto se escribió sin esa persona. `base` es el último que tienen todos los que van (null si
 * no hay): si no es el mismo que se contesta, ese no se les puede mostrar. Se contesta siempre el último de la charla, aunque no se cite: contestar uno
 * viejo dejaría lo demás sin responder.
 */
export function quoteFor<M extends TreeMail>(t: MailTree<M>, c: MailCircle<M>, to: readonly MailPerson[]): { base: M | null; known: M[]; fresh: boolean } {
  const been = to.filter((p) => c.line.some((m) => t.got(m.id, p))), known = c.known.filter((m) => been.every((p) => t.got(m.id, p)));
  return { base: known.at(-1) ?? null, known, fresh: been.length < to.length };
}
/**
 * ¿Ya le contestamos a quien escribió lo último de ahí? También si la respuesta quedó en otra parte del hilo, porque salió a solas o sumó a alguien:
 * cuenta que conteste un correo de ahí y que le haya llegado. Escribirles a todos de otra cosa, o reenviárselo a otra persona, no es contestarle.
 */
export function isAnswered<M extends TreeMail>(t: MailTree<M>, c: MailCircle<M>, isUs: (email: string) => boolean): boolean {
  const last = c.last, by = last?.from, here = new Set(c.mails.map((m) => m.id));
  return !!by && t.mails.some((m) => m.at > last.at && !!m.parent && here.has(m.parent) && !!m.from && isUs(m.from.email) && t.got(m.id, by));
}
/** Para preguntar si alguien estuvo en esos correos: con esa dirección, o con otra y el mismo nombre. */
export function seenIn(mails: readonly { from: MailPerson | null; to: readonly MailPerson[]; cc: readonly MailPerson[] }[]): (p: MailPerson) => boolean {
  const people = new Map(mails.flatMap((m) => [m.from, ...m.to, ...m.cc]).flatMap((p) => (p ? [[`${p.email} ${p.name}`, p] as const] : [])));
  const emails = new Set([...people.values()].map((p) => norm(p.email))), keys = new Set([...people.values()].map(personKey));
  return (p) => emails.has(norm(p.email)) || keys.has(personKey(p));
}
/** Lo que se lleva a un chat al llevar el hilo hasta ese correo: lo de su círculo y, si es un aparte, lo de todos hasta donde se separó. `of`: de dónde salió cada aparte. */
export function pathTo(items: readonly { id: string; aside?: string }[], of: ReadonlyMap<string, string | null>, id: string): string[] {
  const at = items.findIndex((x) => x.id === id), aside = items[at]?.aside, from = aside ? of.get(aside) : null;
  return [...(from ? pathTo(items, of, from) : []), ...items.slice(0, at + 1).filter((x) => x.aside === aside).map((x) => x.id)];
}

export interface RawMail<F = string> extends TreeMail {
  from: MailPerson; to: MailPerson[]; cc: MailPerson[]; body: string; files?: F[];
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
