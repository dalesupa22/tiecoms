/**
 * A quién va un correo (CH140): entender lo que se escribe o se pega en «Para», «Cc» y «Cco», y proponer a quienes ya se conocen. Sale de lo
 * que ya está cargado —mi libreta y los hilos que he visto—: aquí no se busca nada en ningún servidor.
 */
import { isRobot, type BootstrapDTO, type MailAddressDTO, type MailBookDTO, type MailThreadDTO } from '@tiecoms/contracts';

export interface Addr extends MailAddressDTO { personId?: string; /** Ya no trabaja ahí. */ gone?: boolean }
/** Con qué nombre va cada quien: el mismo que se vio antes de enviar. */
export const namesIn = (l: readonly MailAddressDTO[]): Record<string, string> => Object.fromEntries(l.flatMap((p) => (p.name ? [[p.email, p.name.slice(0, 200)]] : [])));
export const isMail = (s: string) => s.length <= 254 && /^[\w.'+%-]*[\w+%-]@(?:[a-z\d](?:[a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i.test(s) && !s.startsWith('.') && !s.includes('..');
const ONE = /(?:"([^"\n]{1,200})"|([^<>,;"\n]{0,200}))\s*<([^<>\s]{3,254})>|([^\s<>,;"()[\]]{1,71}@[^\s<>,;"()[\]]{1,253})/g;
/** Los correos que hay en un texto, como se copian de cualquier parte: «Ana Torres <ana@norte.co>, leo@norte.co». `rest`: lo que sobró. */
export function mailsIn(text: string): { list: Addr[]; rest: string } {
  const list: Addr[] = [], rest = text.slice(0, 20_000).replace(ONE, (all, quoted, plain, inside, alone) => {
    const email = String(inside ?? alone).replace(/^mailto:/i, '').replace(/[.:]+$/, '').toLowerCase(), name = String(quoted ?? plain ?? '').trim();
    if (!isMail(email)) return all;
    if (!list.some((x) => x.email === email)) list.push({ email, name: name && name.toLowerCase() !== email ? name : null });
    return ' ';
  });
  return { list, rest: rest.replace(/[\s,;]+/g, ' ').trim() };
}
/** A quiénes les podría escribir, sin repetir: primero los de mi libreta y después los de los hilos que ya vi, del más reciente al más viejo. Quien ya no trabaja ahí, al final. */
export function knownMails(d: Pick<BootstrapDTO, 'people' | 'former'>, book: MailBookDTO | null, threads: readonly Pick<MailThreadDTO, 'people' | 'last'>[], mine: readonly (string | null)[] = [], left: (p: Addr) => boolean = () => false): Addr[] {
  const out = new Map<string, Addr>(), own = new Set(mine.map((x) => x?.toLowerCase())), names = new Map([...(d.former ?? []), ...d.people].map((p) => [p.id, p.name]));
  const put = (p: Addr) => { const email = p.email.toLowerCase(), had = out.get(email); if (own.has(email) || isRobot(email)) return; if (!had) out.set(email, { ...p, email }); else if (!had.name && p.name) out.set(email, { ...had, name: p.name }); };
  for (const c of book?.contacts ?? []) if (c.channel === 'mail') put({ email: c.address, name: (c.personId && names.get(c.personId)) || null, ...(c.personId ? { personId: c.personId } : {}) });
  for (const th of [...threads].sort((a, b) => b.last.at.localeCompare(a.last.at))) for (const p of th.people) put({ email: p.email, name: p.name });
  const all = [...out.values()].map((p) => (left(p) ? { ...p, gone: true } : p));
  return [...all.filter((p) => !p.gone), ...all.filter((p) => p.gone)];
}
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Los que coinciden con lo escrito: por el comienzo de cualquiera de sus nombres o de su correo. */
export function matching(known: readonly Addr[], q: string, not: ReadonlySet<string>, max = 6): Addr[] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const fits = (p: Addr) => { const parts = [...fold(p.name ?? '').split(/\s+/), p.email, ...p.email.split(/[@._-]/)]; return words.every((w) => parts.some((x) => x.startsWith(w))); };
  return known.filter((p) => !not.has(p.email) && fits(p)).slice(0, max);
}

// ---------- Al contestar ----------
/**
 * Lo que cambié de a quién le llega una respuesta. Se guarda la diferencia y no la lista: si mientras escribo alguien entra al hilo, le
 * sigue llegando.
 */
export interface Edits { off: readonly string[]; to: readonly Addr[]; cc: readonly Addr[]; bcc: readonly Addr[] }
export const NO_EDITS: Edits = { off: [], to: [], cc: [], bcc: [] };
export interface Lists { to: Addr[]; cc: Addr[]; bcc: Addr[] }
export type Field = keyof Lists;
export function listsOf(reply: { to: readonly MailAddressDTO[]; cc: readonly MailAddressDTO[] } | null, x: Edits): Lists {
  const off = new Set(x.off), stay = (l: readonly MailAddressDTO[] = []) => l.filter((p) => !off.has(p.email));
  return { to: [...stay(reply?.to), ...x.to], cc: [...stay(reply?.cc), ...x.cc], bcc: [...x.bcc] };
}
/** Cambió la lista de uno de los renglones: qué diferencia queda con la respuesta normal. Nadie queda en dos renglones. */
export function editList(reply: { to: readonly MailAddressDTO[]; cc: readonly MailAddressDTO[] } | null, x: Edits, field: Field, next: readonly Addr[]): Edits {
  const base = field === 'bcc' ? [] : reply?.[field] ?? [], here = new Set(base.map((p) => p.email)), keep = new Set(next.map((p) => p.email));
  const off = new Set(x.off); for (const p of base) if (keep.has(p.email)) off.delete(p.email); else off.add(p.email);
  const out: Record<Field, readonly Addr[]> = { to: x.to, cc: x.cc, bcc: x.bcc, [field]: next.filter((p) => !here.has(p.email)) };
  // Quien pasa a otro renglón sale del que estaba.
  for (const f of ['to', 'cc', 'bcc'] as const) if (f !== field) { out[f] = x[f].filter((p) => !keep.has(p.email)); if (f !== 'bcc') for (const p of reply?.[f] ?? []) if (keep.has(p.email)) off.add(p.email); }
  return { ...out, off: [...off] };
}
export const sameEdits = (x: Edits) => !x.off.length && !x.to.length && !x.cc.length;
