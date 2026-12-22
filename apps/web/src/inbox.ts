import type { ConversationDTO, WaChatDTO } from '@tiecoms/contracts';
import { bucketOf, compareConversations, isMuted, pendingOf, waAsConversation, waInboxFor, type InboxBucket } from './home-order.ts';

/**
 * La bandeja en un solo lugar (CH125): qué filas hay, en qué orden y cuánto falta por leer.
 *
 * Regla única de los contadores: se cuentan CHATS con algo pendiente, no mensajes. Un chat es una fila de la lista, así
 * que un hilo sin leer cuenta por su grupo (y lo sube). Lo archivado no cuenta; lo silenciado solo si te mencionan. El
 * título de la pestaña, el Dock, el riel, la barra del celular, los filtros y Hoy leen de aquí: siempre dicen lo que
 * vas a encontrar al entrar.
 */
export interface InboxRow {
  id: string;
  /** El chat (o el de WhatsApp visto como conversación). */
  c: ConversationDTO;
  /** El mismo chat con lo pendiente de sus hilos sumado: con esto se ordena, se filtra y se cuenta. */
  sum: ConversationDTO;
  /** Hilos, ramas e internas que cuelgan de él, a cualquier profundidad. Los sidechats van aparte, como fila propia. */
  kids: ConversationDTO[];
  /**
   * De quién habla la fila: del chat, o del hilo si solo ahí hay algo por leer (primero el que me menciona, luego el
   * más nuevo). La fila muestra ese mensaje y su hora, y al tocarla abre ahí: lo que ves es lo que se abre.
   */
  lead: ConversationDTO;
  place: 'groups' | 'dms';
  wa?: WaChatDTO;
}

const NO_KIDS: ConversationDTO[] = [];
const same = (a: ConversationDTO[], b: ConversationDTO[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function leadOf(c: ConversationDTO, kids: ConversationDTO[]): ConversationDTO {
  if (!kids.length || pendingOf(c) > 0) return c;
  return kids.filter((x) => pendingOf(x) > 0).sort(compareConversations)[0] ?? c;
}
/** Lo pendiente del chat y de sus hilos. Un hilo que no está silenciado avisa aunque su grupo sí lo esté (igual que sus notificaciones). */
function sumOf(c: ConversationDTO, kids: ConversationDTO[], lead: ConversationDTO): ConversationDTO {
  const below = kids.reduce((n, x) => n + pendingOf(x), 0);
  const mentions = kids.reduce((n, x) => n + (x.unreadMentions ?? 0), 0);
  if (!below && !mentions) return c;
  return { ...c, unread: pendingOf(c) + below, unreadMentions: (c.unreadMentions ?? 0) + mentions, mutedUntil: null, lastMessageAt: lead.lastMessageAt, lastHumanPreview: lead.lastHumanPreview };
}

/** `before`: las filas anteriores. Una fila que no cambió conserva su objeto, y la lista no la vuelve a pintar. */
export function buildRows(conversations: readonly ConversationDTO[], wa: WaChatDTO[] | undefined, archived: (id: string) => boolean, before?: readonly InboxRow[]): InboxRow[] {
  const old = new Map((before ?? []).map((r) => [r.id, r]));
  const shown = conversations.filter((c) => !archived(c.id));
  const byId = new Map(shown.map((c) => [c.id, c]));
  // Cuelga de su origen si lo veo y es del mismo espacio; si no, tiene fila propia (nada sin leer queda escondido).
  const parentOf = (c: ConversationDTO) => {
    const p = c.parentId && c.deriveKind !== 'side' ? byId.get(c.parentId) : undefined;
    return p && p.workspaceId === c.workspaceId ? p : undefined;
  };
  const rootOf = (c: ConversationDTO) => { let x = c; for (let p = parentOf(x), i = 0; p && i < 12; p = parentOf(x), i++) x = p; return x; };
  const kids = new Map<string, ConversationDTO[]>();
  const roots: ConversationDTO[] = [];
  for (const c of shown) {
    const root = rootOf(c);
    if (root === c) roots.push(c);
    else { const list = kids.get(root.id); if (list) list.push(c); else kids.set(root.id, [c]); }
  }
  const rows = roots.map((c): InboxRow => {
    const mine = kids.get(c.id) ?? NO_KIDS, was = old.get(c.id);
    if (was && was.c === c && same(was.kids, mine)) return was;
    const lead = leadOf(c, mine);
    return { id: c.id, c, sum: sumOf(c, mine, lead), kids: mine, lead, place: c.workspaceId && c.deriveKind !== 'side' ? 'groups' : 'dms' };
  });
  for (const w of waInboxFor(wa, 'all')) {
    const was = old.get(`wa:${w.accountId}:${w.jid}`);
    if (was?.wa === w) { rows.push(was); continue; }
    const c = waAsConversation(w);
    rows.push({ id: c.id, c, sum: c, kids: NO_KIDS, lead: c, place: w.inboxPlace === 'groups' ? 'groups' : 'dms', wa: w });
  }
  return rows;
}

export const isPending = (r: InboxRow) => pendingOf(r.sum) > 0;

/** Chats por leer en total y en cada lista, y veces que te mencionaron (`at`: dónde). */
export interface UnreadCount { all: number; groups: number; dms: number; mentions: number; at: { groups: number; dms: number } }
export function countUnread(rows: readonly InboxRow[]): UnreadCount {
  const n: UnreadCount = { all: 0, groups: 0, dms: 0, mentions: 0, at: { groups: 0, dms: 0 } };
  for (const r of rows) {
    const at = r.sum.unreadMentions ?? 0;
    n.mentions += at; n.at[r.place] += at;
    if (!isPending(r)) continue;
    n.all++; n[r.place]++;
  }
  return n;
}

/**
 * El siguiente por leer en el orden de la lista, sin contar el chat donde estoy (ni el hilo suyo que tengo abierto).
 * `passed`: por dónde ya pasé (chat → su último mensaje de entonces). Esos quedan para el final: si dejaste algo sin
 * leer en el primero, no se va y vuelve entre los dos primeros. Un mensaje nuevo lo devuelve a su puesto.
 */
export function nextUnread(rows: readonly InboxRow[], current: string | null, passed?: ReadonlyMap<string, string | null>): InboxRow | null {
  const list = rows.filter((r) => isPending(r) && r.id !== current && r.lead.id !== current).sort((a, b) => compareConversations(a.sum, b.sum));
  return list.find((r) => !passed?.has(r.id) || passed.get(r.id) !== r.sum.lastMessageAt) ?? list[0] ?? null;
}

// ---------- Una lista que no salta ----------
/**
 * El orden se calcula con la «foto» de cada chat. El chat abierto conserva la que tenía al abrirlo: al leerlo no se va
 * de «Sin leer» mientras sigues en él. Con `still` (el mouse se está moviendo sobre la lista) nadie cambia de lugar.
 */
export function holdPhotos(rows: readonly InboxRow[], before: ReadonlyMap<string, ConversationDTO>, active: string | null, still: boolean): Map<string, ConversationDTO> {
  const out = new Map<string, ConversationDTO>();
  for (const r of rows) {
    const mine = r.id === active || r.kids.some((k) => k.id === active);
    out.set(r.id, (still || mine ? before.get(r.id) : undefined) ?? r.sum);
  }
  return out;
}

export interface InboxBlock { bucket: InboxBucket; rows: InboxRow[] }
export function arrange(rows: readonly InboxRow[], photos: ReadonlyMap<string, ConversationDTO>, opts: { place: 'all' | 'groups' | 'dms'; unreadOnly: boolean }): InboxBlock[] {
  const photo = (r: InboxRow) => photos.get(r.id) ?? r.sum;
  const list = rows.filter((r) => (opts.place === 'all' || r.place === opts.place) && (!opts.unreadOnly || pendingOf(photo(r)) > 0))
    .sort((a, b) => compareConversations(photo(a), photo(b)));
  const out: InboxBlock[] = [];
  for (const r of list) {
    const bucket = bucketOf(photo(r)), last = out[out.length - 1];
    if (last?.bucket === bucket) last.rows.push(r); else out.push({ bucket, rows: [r] });
  }
  return out;
}

/** Los tres niveles de una fila: te mencionaron, hay algo nuevo, o nada que te deba llamar. */
export type RowLevel = 'mention' | 'unread' | 'muted' | 'quiet';
export const levelOf = (r: InboxRow): RowLevel =>
  (r.sum.unreadMentions ?? 0) > 0 ? 'mention' : isPending(r) ? 'unread' : r.sum.unread > 0 && isMuted(r.sum) ? 'muted' : 'quiet';
