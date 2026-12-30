/**
 * Lo que un correo trae adentro (CH140, docs/CORREO.md › Un hilo es un árbol): el que alguien reenvía, o lo que venían hablando antes de sumarlo a uno.
 * Cada buzón lo anota a su modo: Gmail con una raya y «De, Date, Subject»; Outlook con «De, Enviado, Para, Asunto»; Apple con «Inicio del
 * mensaje reenviado:», y las respuestas con «El mié, 2 dic 2026, Ana escribió:». Adentro puede venir otro, y dentro de ese, otro más.
 *
 * Ese encabezado lo escribe cualquiera: sirve para leer, nunca para dar por hecho que esa persona lo dijo. Y como en mail-chat.ts, nada
 * puede releer el correo entero por cada renglón.
 */
import { quoteAt, whatTheySaid, type MailPerson } from './mail-chat.ts';

export interface QuotedMail {
  from: MailPerson | null;
  /** Con la hora de quien lo citó, sin zona: «2026-12-02T10:12». Sin hora, a mediodía. null: no se entendió la fecha. */
  at: string | null;
  subject: string | null; text: string;
  /** Ese correo también está en el hilo, y ahí se lee: este es su id y no se repite el texto. */
  id?: string;
}

const MONTHS = ['ene jan', 'feb fev', 'mar', 'abr apr', 'may mai', 'jun', 'jul', 'ago aug', 'sep set', 'oct out', 'nov', 'dic dec dez'].map((x) => x.split(' '));
const monthOf = (s: string) => MONTHS.findIndex((l) => l.includes(s.slice(0, 3).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase())) + 1;
/** La fecha como la escribió ese buzón. De «02/03/2026» no se sabe cuál es el día, y entonces no se dice. */
export function whenIn(text: string): string | null {
  const s = text.slice(0, 300), named = /(\d{1,2})\.?\s(?:de\s)?(\p{L}{3,10})\.?,?\s(?:del?\s)?(\d{4})/u.exec(s), first = /(\p{L}{3,10})\.?\s(\d{1,2}),?\s(\d{4})/u.exec(s), iso = /(\d{4})-(\d{2})-(\d{2})/.exec(s), slashed = /(?:^|\D)(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?:\D|$)/.exec(s);
  const [y, m, d] = named && monthOf(named[2]!) ? [+named[3]!, monthOf(named[2]!), +named[1]!] : first && monthOf(first[1]!) ? [+first[3]!, monthOf(first[1]!), +first[2]!] : iso ? [+iso[1]!, +iso[2]!, +iso[3]!]
    : slashed && +slashed[1]! > 12 ? [+slashed[3]!, +slashed[2]!, +slashed[1]!] : slashed && +slashed[2]! > 12 ? [+slashed[3]!, +slashed[1]!, +slashed[2]!] : [0, 0, 0];
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = /(\d{1,2}):(\d{2})(?::\d{2})?(?:\s?([ap])\.?\s?m)?/i.exec(s), half = t?.[3]?.toLowerCase(), h = t ? (+t[1]! % (half ? 12 : 24)) + (half === 'p' ? 12 : 0) : 12, two = (n: number) => String(n).padStart(2, '0');
  return `${y}-${two(m)}-${two(d)}T${two(h)}:${t && +t[2]! < 60 ? t[2] : '00'}`;
}
const ADDRESS = /([^\s<>()[\]:;,"']{1,64}@[^\s<>()[\]:;,"']{1,253})/;
/** «Ana Torres <ana@norte.co>», «Ana Torres [mailto:ana@norte.co]» o solo una de las dos cosas. */
function personIn(raw: string): MailPerson | null {
  const s = raw.slice(0, 400).replace(/[*_]/g, ''), m = ADDRESS.exec(s), email = m ? m[1]!.toLowerCase().replace(/\.+$/, '') : '';
  const name = (m ? s.slice(0, m.index) : s).replace(/[<([]?\s?mailto\s?:?\s?$/i, '').replace(/^[\s"'<([,;:–-]+|[\s"'<([,;:]+$/g, '');
  return email || name ? { email, name: name && name.toLowerCase() !== email ? name.slice(0, 200) : null } : null;
}
/** «El mié, 2 dic 2026 a la(s) 12:54, Ana Torres (<ana@norte.co>) escribió:». El nombre va después de la fecha y de la hora. */
function saidBy(head: string): Pick<QuotedMail, 'from' | 'at'> {
  const s = head.replace(/\n[> \t]{0,20}/g, ' ').replace(/(?:escribió|wrote|a écrit|schrieb|ha scritto|escreveu)[^:]{0,10}:[^:]{0,10}$/, ''), mail = ADDRESS.exec(s)?.index ?? Infinity;
  const mark = [...s.matchAll(/\d{4}|\d{1,2}:\d{2}(?::\d{2})?(?:\s?[ap]\.?\s?m\b\.?)?|(?:GMT|UTC)[^\s,)]{0,8}\)?/gi)].filter((x) => x.index < mail).at(-1);
  return { from: personIn(mark ? s.slice(mark.index + mark[0].length) : s), at: whenIn(s) };
}

const MEANS: Record<string, 'from' | 'at' | 'subject' | 'skip'> = { de: 'from', from: 'from', desde: 'from', 'enviado el': 'at', enviado: 'at', sent: 'at', fecha: 'at', date: 'at', data: 'at', asunto: 'subject', subject: 'subject', assunto: 'subject',
  para: 'skip', to: 'skip', cc: 'skip', cco: 'skip', bcc: 'skip', importancia: 'skip', importance: 'skip', prioridad: 'skip', priority: 'skip', adjuntos: 'skip', attachments: 'skip', 'reply-to': 'skip', 'responder a': 'skip' };
const KEY = new RegExp(`^(${Object.keys(MEANS).sort((a, b) => b.length - a.length).join('|')})\\s{0,3}:\\s{0,5}(.*)$`, 'i');
const RULE = /^[-=_]{2,200}(?:[^\n]{3,40}[-=]{2,20})?$|^(?:Begin forwarded message|Inicio del mensaje reenviado)\s{0,3}:$/i;
const bare = (l: string) => l.replace(/^[> \t*]{1,40}/, '').replace(/^([\p{L} -]{2,14}):\*/u, '$1:').trimEnd(), depth = (l: string) => /^[> \t]{0,40}/.exec(l)![0].replace(/[^>]/g, '').length;
/** El encabezado que empieza en ese punto. Una raya sola, sin quién lo manda debajo, es un adorno: null. */
function headerAt(text: string): (Omit<QuotedMail, 'text'> & { end: number; deep: number }) | null {
  const lines = text.slice(0, 12_000).split('\n', 60), got: Partial<Record<'from' | 'at' | 'subject', string>> = {};
  let i = 0, on: 'from' | 'at' | 'subject' | 'skip' | null = null, end = 0, deep = 0, keys = 0;
  while (i < lines.length && i < 8 && (!bare(lines[i]!) || RULE.test(bare(lines[i]!)))) i++;
  for (; i < lines.length; i++) {
    const l = bare(lines[i]!), k = KEY.exec(l);
    if (k) { on = MEANS[k[1]!.toLowerCase()]!; if (!keys++) deep = depth(lines[i]!); if (on !== 'skip') got[on] ??= k[2]!; }
    // Un renglón en blanco entre dos datos no lo termina, y un dato largo sigue en el renglón de abajo.
    else if (!keys || !(lines.slice(i + 1, i + 4).some((x) => KEY.test(bare(x))) || (l && on === 'skip' && (ADDRESS.test(l) || /[,;]$/.test(bare(lines[i - 1]!)))))) break;
    else if (l && on === 'subject') got.subject += ` ${l}`;
    end = i + 1;
  }
  const from = got.from && personIn(got.from);
  return from && keys > 1 ? { from, at: got.at ? whenIn(got.at) : null, subject: got.subject?.trim().slice(0, 500) || null, end: lines.slice(0, end).join('\n').length, deep } : null;
}
/** Lo de adentro sin sus «>». Termina donde vuelve a hablar quien lo citó. */
function unquoted(after: string, deep: number): string {
  if (!deep) return after;
  const marks = new RegExp(`^(?:[ \\t]{0,3}>){1,${deep}}[ \\t]?`), out: string[] = [];
  for (const l of after.split('\n')) { if (l.trim() && !depth(l)) break; out.push(l.replace(marks, '')); }
  return out.join('\n');
}
type Head = Omit<QuotedMail, 'text'> & { /** Donde empieza. */ start: number; inner: string };
function nextHead(text: string): Head | null {
  for (let from = 0, n = 0; n < 6; n++) {
    const rest = text.slice(from), q = quoteAt(rest);
    if (!q) return null;
    if (q.said) { const after = rest.slice(q.end); return { ...saidBy(q.said), subject: null, start: from + q.at, inner: unquoted(after, depth(after.split('\n', 8).find((l) => l.trim()) ?? '')) }; }
    const h = headerAt(rest.slice(q.at));
    if (h) { const { end, deep, ...x } = h; return { ...x, start: from + q.at, inner: unquoted(rest.slice(q.at + end), deep) }; }
    from += Math.max(q.end, q.at + 1);
  }
  return null;
}
/** Los que trae adentro, del más viejo al más nuevo: el último es el que reenvían, o al que contesta. */
export function quotedIn(body: string, max = 12): QuotedMail[] {
  const out: QuotedMail[] = [];
  for (let h = nextHead(body.slice(0, 200_000).replace(/\r\n?/g, '\n')); h && out.length < max;) {
    const next: Head | null = nextHead(h.inner), { start: _s, inner, ...x } = h;
    out.push({ ...x, text: whatTheySaid(next ? inner.slice(0, next.start) : inner, h.from?.name ?? null).slice(0, 6000) });
    h = next;
  }
  return out.reverse();
}
