import type { AnonAliasDTO, AnonCommentDTO, AnonPostDTO, AnonSort, AnonTag } from '@tiecoms/contracts';
import { getLang, locale, t } from './i18n.ts';

/** Reglas del espacio anónimo que no pintan nada (CH125), para poder probarlas solas. */

export const TAGS: { tag: AnonTag; emoji: string }[] = [
  { tag: 'question', emoji: '❓' }, { tag: 'idea', emoji: '💡' }, { tag: 'concern', emoji: '⚠️' }, { tag: 'thanks', emoji: '💛' },
];
export const aliasName = (a: AnonAliasDTO) => (getLang() === 'en' ? a.nameEn : a.name);

/**
 * «hace 5 min», «hace 3 h», «hace 2 d» y luego la fecha. Nunca la hora exacta: entre pocas personas, saber que algo se
 * escribió a las 3:42 basta para acordarse de quién estaba conectado.
 */
export function ago(iso: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  if (min < 1) return t('anon.now');
  const d = new Date(iso);
  if (min >= 7 * 1440) return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
  const rel = new Intl.RelativeTimeFormat(locale(), { style: 'narrow' });
  return min < 60 ? rel.format(-min, 'minute') : min < 1440 ? rel.format(-Math.floor(min / 60), 'hour') : rel.format(-Math.floor(min / 1440), 'day');
}

// ---------- Hilo ----------
export interface CommentNode { c: AnonCommentDTO; kids: CommentNode[]; /** Cuántas respuestas hay debajo, en todos los niveles. */ under: number }

/**
 * Los comentarios como conversación: cada respuesta debajo de lo que contesta. `rank` guarda el orden en que ya se
 * pintaron: votar o recibir uno nuevo no mueve nada bajo el dedo. Lo mío recién escrito va de primero y lo demás, al final.
 */
export function commentTree(list: readonly AnonCommentDTO[], sort: AnonSort, rank?: ReadonlyMap<string, number>, fresh?: ReadonlySet<string>): CommentNode[] {
  const nodes = new Map(list.map((c) => [c.id, { c, kids: [], under: 0 } as CommentNode]));
  const roots: CommentNode[] = [];
  // Si lo que contesta ya no viene, queda en el primer nivel: mejor suelto que perdido.
  for (const n of nodes.values()) (n.c.parentId && nodes.get(n.c.parentId)?.kids || roots).push(n);
  const by = (a: AnonCommentDTO, b: AnonCommentDTO) => (sort === 'new' ? b.createdAt.localeCompare(a.createdAt) : b.score - a.score || a.createdAt.localeCompare(b.createdAt));
  const order = (a: CommentNode, b: CommentNode) => {
    if (rank) {
      const place = (n: CommentNode) => (fresh?.has(n.c.id) ? -1 : rank.get(n.c.id) ?? Infinity);
      const x = place(a), y = place(b);
      if (x !== y) return x - y;
      if (x === -1) return b.c.createdAt.localeCompare(a.c.createdAt);
    }
    return by(a.c, b.c);
  };
  const walk = (kids: CommentNode[]): number => { kids.sort(order); let n = 0; for (const k of kids) { k.under = walk(k.kids); n += 1 + k.under; } return n; };
  walk(roots);
  return roots;
}
/** En qué lugar quedó cada comentario, para conservarlo mientras la persona lee. */
export function rankOf(tree: readonly CommentNode[]): Map<string, number> {
  const rank = new Map<string, number>();
  const walk = (kids: readonly CommentNode[]) => { for (const k of kids) { rank.set(k.c.id, rank.size); walk(k.kids); } };
  walk(tree);
  return rank;
}
/** Arranca recogido lo que la comunidad ya bajó y, en hilos largos, lo que está muy adentro. */
export const startsFolded = (n: CommentNode, depth: number, total: number) => n.c.score <= -4 || (total > 40 && depth >= 2 && n.under > 0);

/** Los de arriba de un comentario: al llegar con su enlace, no puede quedar escondido. */
export function parentsOf(list: readonly AnonCommentDTO[], id: string): Set<string> {
  const parent = new Map(list.map((c) => [c.id, c.parentId])), out = new Set<string>();
  for (let p = parent.get(id); p && !out.has(p); p = parent.get(p)) out.add(p);
  return out;
}

// ---------- Votos ----------
/** Tocar la misma flecha quita el voto. */
export const nextVote = (now: -1 | 0 | 1, tap: -1 | 1): -1 | 0 | 1 => (now === tap ? 0 : tap);
export const withVote = <T extends { score: number; myVote: -1 | 0 | 1 }>(x: T, vote: -1 | 0 | 1): T => ({ ...x, score: x.score - x.myVote + vote, myVote: vote });

// ---------- Lista ----------
/**
 * Llegó algo mientras la persona lee: cada publicación se actualiza donde está y las nuevas (posteriores a `asOf`) esperan
 * en un botón. Si la respuesta trae todo lo que hay, lo que falta es porque lo quitaron.
 */
export function mergeFeed(shown: readonly AnonPostDTO[], got: readonly AnonPostDTO[], all: boolean, asOf: string): { posts: AnonPostDTO[]; fresh: number } {
  const now = new Map(got.map((p) => [p.id, p])), had = new Set(shown.map((p) => p.id));
  return {
    posts: shown.filter((p) => !all || now.has(p.id)).map((p) => now.get(p.id) ?? p),
    fresh: got.filter((p) => !had.has(p.id) && !p.mine && Date.parse(p.createdAt) > Date.parse(asOf)).length,
  };
}
/**
 * Lo que acaba de decidir quien modera, sin esperar a otra carga: lo que fija sube al principio (en «Lo más votado» no hay
 * fijadas), lo que quita desaparece y, si se arrepiente, vuelve a su lugar (`at`).
 */
export function moderated(posts: readonly AnonPostDTO[], post: AnonPostDTO, sort: AnonSort, mine: boolean, at = 0): AnonPostDTO[] {
  if (post.removed && !mine) return posts.filter((x) => x.id !== post.id);
  if (!posts.some((x) => x.id === post.id)) return [...posts.slice(0, at), post, ...posts.slice(at)];
  const rose = post.pinned && sort !== 'top' && !posts.find((x) => x.id === post.id)?.pinned;
  return rose ? [post, ...posts.filter((x) => x.id !== post.id)] : posts.map((x) => (x.id === post.id ? post : x));
}

// ---------- Antes de publicar ----------
const EMAIL = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;
/** La misma regla del servidor (anon-words.ts), sin «mirar atrás»: hay Safaris en uso que no la entienden. */
const PHONE = /(?:^|[^\d$.,])(?:3\d{2}[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}|\+\d{1,3}[\s-]?\d(?:[\s-]?\d){6,13})(?!\d|[.,]\d)/;
/** Enlaces de chaggu que dicen quién los hizo: una invitación, un archivo, una llamada, una sala, una cita. */
const OWN_LINK = /\/(?:signup\?org=|(?:invite|archivo|llamada|sala|cita)\/)\w|\/\/cita\.chaggu\.com\/\w/i;
const plain = (s: string) => ` ${s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
/** Lo que delataría a quien escribe: un teléfono o un correo (no se admite), o un enlace que lo nombra o su propio nombre (se avisa). */
export function leakIn(text: string, myName: string): 'contact' | 'link' | 'name' | null {
  if (EMAIL.test(text) || PHONE.test(text)) return 'contact';
  if (OWN_LINK.test(text)) return 'link';
  const low = plain(text), names = plain(myName).trim().split(' ').filter((x) => x.length > 2);
  // Nombre y apellido, o el primer nombre solo si no es también una palabra corriente («Paz», «Sol», «Rosa»).
  const [first, ...rest] = names;
  if (!first) return null;
  return (rest.some((x) => low.includes(` ${first} ${x} `)) || (!COMMON.has(first) && low.includes(` ${first} `))) ? 'name' : null;
}
const COMMON = new Set(['sol', 'paz', 'luz', 'mar', 'rosa', 'flor', 'clara', 'blanca', 'alma', 'angel', 'cruz', 'gloria', 'esperanza', 'consuelo', 'mercedes', 'dolores', 'pilar', 'salvador', 'will', 'mark', 'grace', 'hope', 'joy', 'may', 'june', 'april', 'grant', 'chase', 'bill', 'jack', 'rich']);
