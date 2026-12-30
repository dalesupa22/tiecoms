/**
 * Las ramas de un hilo de correo en pantalla (CH140, docs/CORREO.md › Un hilo es un árbol). Quién vio cada correo lo decide el servidor
 * (contracts/mail-tree.ts). Aquí, dónde se muestra lo que va aparte, quién espera respuesta y a quiénes les llega lo que se está escribiendo.
 */
import { isMailer, isRobot, personKey, type MailAddressDTO, type MailCircleDTO, type MailThreadDTO, type MailThreadFullDTO, type MailThreadItemDTO } from '@tiecoms/contracts';
import { NO_EDITS, editList, listsOf, sameEdits, type Edits } from './correo-nuevo.ts';
import type { Item } from './canales.ts';

type Here = MailThreadDTO['here'];
type Full = MailThreadFullDTO;
const inside = (i: { aside?: string }) => i.aside ?? null, emailsOf = (l: readonly MailAddressDTO[]) => l.map((p) => p.email), key = (l: readonly string[]) => [...new Set(l.map((e) => e.toLowerCase()))].sort().join(' ');
/** Todos a los que les llega la respuesta de ese círculo. */
export const everyoneIn = (c: Pick<MailCircleDTO, 'reply'> | undefined): MailAddressDTO[] => (c?.reply ? [...c.reply.to, ...c.reply.cc] : []);
/** Lo de todos y, después, cada aparte. Un hilo que no se ha abierto en varios solo tiene lo de todos. */
export const circlesOf = (t: Full): MailCircleDTO[] => t.circles ?? [{ id: null, people: t.people, of: null, reply: t.reply, owed: t.owed, ...(t.ask ? { ask: t.ask } : {}), lastId: t.lastId }];
/** Otra dirección con mi nombre también soy yo: le llega, pero no se nombra. */
export function notMe<P extends MailAddressDTO>(t: Pick<Full, 'items'>, list: readonly P[]): P[] {
  const self = new Set(t.items.flatMap((i) => (i.mine ? [personKey(i.from)] : [])));
  return list.filter((p) => !self.has(personKey(p)));
}
/** Los que solo están en un aparte: lo que se les conteste a todos no les llega. */
export function apartIn(t: Pick<Full, 'circles' | 'items'>): Set<string> {
  const [main, ...asides] = t.circles ?? [], all = new Set([...(main?.people ?? []), ...t.items.flatMap((i) => (i.aside ? [] : [i.from, ...i.to, ...i.cc]))].map((p) => p.email));
  return new Set(asides.flatMap((c) => emailsOf(c.people)).filter((e) => !all.has(e)));
}

// ---------- Quién espera respuesta ----------
/** Lo que alguien está esperando que le conteste en un hilo abierto, de lo más reciente a lo más viejo. `here`: solo en esos círculos. */
export const asksIn = (t: Full, here?: Here): { on: string | null; item: MailThreadItemDTO }[] => circlesOf(t).filter((c) => c.owed && (!here || here.includes(c.id))).flatMap((c) => {
  const item = t.items.find((i) => i.id === c.ask) ?? t.items.findLast((i) => inside(i) === c.id && !i.mine && !isRobot(i.from.email) && !isMailer(i.from.email));
  return item ? [{ on: c.id, item }] : [];
}).sort((a, b) => b.item.at.localeCompare(a.item.at));
/** Marcar o desmarcar «Ya está» en todo el hilo. */
export const owedIs = (t: Full, on: boolean): Full => ({ ...t, owed: on, ...(t.circles ? { circles: t.circles.map((c) => ({ ...c, owed: on && !!c.ask })) } : {}) });

// ---------- Dónde va cada cosa ----------
/** Una conversación aparte. `tail`: de ahí en adelante el hilo siguió solo entre ellos. */
export interface Branch { branch: string; items: Item[]; tail: boolean }
/**
 * Un correo aparte se queda en su sitio y dice a quién le llegó. Si el hilo siguió solo así, se dice una vez y se lee igual. Y cuando mientras
 * tanto los demás seguían con lo suyo, lo aparte va junto, donde quedó: mezcladas, no se entiende ninguna de las dos.
 */
export function branches(items: readonly Item[], front: string | null): (Item | Branch)[] {
  const by = new Map<string, Item[]>();
  for (const i of items) if (i.aside) { const l = by.get(i.aside); if (l) l.push(i); else by.set(i.aside, [i]); }
  if (!by.size) return [...items];
  return items.flatMap((i): (Item | Branch)[] => {
    const l = i.aside ? by.get(i.aside)! : null;
    if (!l) return [i];
    if (i.aside === front && items.at(-l.length) === l[0]) return i === l[0] ? [{ branch: i.aside!, items: l, tail: true }] : [];
    return l.length === 1 ? [i] : i === l.at(-1) ? [{ branch: i.aside!, items: l, tail: false }] : [];
  });
}
/** Contesta a uno de más atrás, y sin decirlo no se entendería. Varios que contestan lo mismo uno tras otro son una sola charla. */
export const answersBack = (i: Item, prev: Item | undefined): string | null => (i.re && prev && i.re !== prev.id && i.re !== prev.re && !i.quoted?.some((q) => q.id === i.re) ? i.re : null);

// ---------- A quiénes les llega ----------
/** El círculo donde se escribe y lo que cambié de quiénes están. */
export interface Aim { on: string | null; edits: Edits }
/** Lo que se escogió, o a quiénes se les acaba de escribir (`to`), y lo que ya se había leído entonces. */
export interface Aimed extends Aim { to: readonly string[]; had: ReadonlySet<string> }
/** Quiénes van a ver lo que se escriba. `only`: alguien del hilo se queda por fuera. `fresh`: quienes no estaban, con todo lo que se cita debajo. */
export function reaches(t: Full, a: Aim): { list: MailAddressDTO[]; only: boolean; fresh: MailAddressDTO[] } {
  const all = circlesOf(t), c = all.find((x) => x.id === a.on), l = listsOf(c?.reply ?? null, a.edits), list = [...l.to, ...l.cc], has = new Set(emailsOf(list)), was = new Set(emailsOf(c?.people ?? []));
  return { list, only: everyoneIn(all[0]).some((p) => !has.has(p.email)), fresh: [...list, ...l.bcc].filter((p) => !was.has(p.email)) };
}
export const aimed = (t: Full, a: Aim): Aimed => ({ ...a, to: emailsOf(reaches(t, a).list), had: new Set(t.items.map((i) => i.id)) });
/** Solo a esas personas: donde ya se habla aparte con ellas o, si no, desde donde están y sin los demás. */
export function justTo(t: Full, list: readonly MailAddressDTO[]): Aim {
  const all = circlesOf(t), same = all.find((c) => c.reply && key(emailsOf(everyoneIn(c))) === key(emailsOf(list)));
  if (same) return { on: same.id, edits: NO_EDITS };
  const c = all.find((x) => list.every((p) => everyoneIn(x).some((y) => y.email === p.email))) ?? all[0]!;
  return { on: c.id, edits: editList(c.reply, editList(c.reply, NO_EDITS, 'cc', []), 'to', list) };
}
/** Después alguien escribió en otra parte del hilo: con quién se hablaba antes ya no dice con quién se habla. */
function turned(t: Full, x: Aimed): boolean {
  const same = new Set(circlesOf(t).filter((c) => (c.id === x.on && sameEdits(x.edits)) || (c.reply && key(emailsOf(everyoneIn(c))) === key(x.to))).map((c) => c.id));
  return t.items.some((i) => !i.mine && !x.had.has(i.id) && !same.has(inside(i)));
}
/**
 * A quiénes les llega lo que se escriba, si no se escoge: a quien me escribió de último, sea a todos o aparte; y en el chat con alguien
 * (`here`), a donde está esa persona. Con algo escrito ya no cambia aunque lleguen más correos, y lo que siga después de enviar va para los
 * mismos. Si el aparte ya no existe se guarda a las personas: nunca pasa solo a ser para todos.
 */
export function aimOf(t: Full, here?: Here, picked?: Aimed & { writing: boolean }, sent?: Aimed): Aim {
  const all = circlesOf(t), to = (x: Aimed) => justTo(t, x.to.map((email) => t.people.find((p) => p.email === email) ?? { email, name: null }));
  const again = (x: Aimed): Aim => (all.some((c) => c.id === x.on) ? { on: x.on, edits: x.edits } : { ...to(x), edits: { ...to(x).edits, bcc: x.edits.bcc } });
  if (picked && (picked.writing || !turned(t, picked))) return again(picked);
  if (sent && !turned(t, sent)) return sameEdits(sent.edits) ? again(sent) : to(sent);
  const can = all.filter((c) => c.reply), near = can.filter((c) => here?.includes(c.id)), list = near.length ? near : can, when = (c: MailCircleDTO) => t.items.findLast((i) => inside(i) === c.id)?.at ?? '';
  return { on: (list.find((c) => c.id === (t.front ?? null)) ?? [...list].sort((a, b) => when(b).localeCompare(when(a)))[0] ?? all[0]!).id, edits: NO_EDITS };
}
