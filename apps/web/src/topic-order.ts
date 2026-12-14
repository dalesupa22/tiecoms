// ---------- Temas: orden de la fila y dónde abrir (mismas reglas en web, iOS y Android: docs/TEMAS.md) ----------
// Módulo puro, sin React, para poder probarlo.

/** Filtro «Todo»: todos los mensajes, con y sin tema. */
export const TOPIC_ALL = '__all';

/** Lo mínimo de un tema que hace falta aquí. */
export interface OrderTopic { id: string; position: number; archivedAt?: string | null }
/** Lo mínimo de un mensaje que hace falta aquí. */
export interface TopicMessage { seq: number; kind: string; authorId: string | null; deletedAt?: string | null; topicId?: string | null }

/** ¿Cuenta como «sin leer» para mí? Solo texto de otra persona, sin borrar (los propios y los de sistema no cuentan). */
export const countsAsUnread = (m: TopicMessage, readFrom: number, meId: string | null | undefined) =>
  m.seq > readFrom && !m.deletedAt && m.kind === 'text' && m.authorId !== meId;

/**
 * Sin leer por tema, con los mensajes que tiene el cliente (seq > lo leído). La clave '' es «sin tema»
 * (incluye los de temas archivados o que ya no existen), que es lo que muestra «General».
 */
export function topicUnreadCounts(messages: readonly TopicMessage[], readFrom: number, meId: string | null | undefined, activeIds: ReadonlySet<string>): Record<string, number> {
  const n: Record<string, number> = {};
  for (const m of messages) {
    if (!countsAsUnread(m, readFrom, meId)) continue;
    const k = m.topicId && activeIds.has(m.topicId) ? m.topicId : '';
    n[k] = (n[k] ?? 0) + 1;
  }
  return n;
}

/**
 * Orden de las banderitas de temas (pedido de Danny, 30-sep-2026). «General» y «Todo» no están aquí: siempre van
 * primera y segunda, fuera de esta lista. Después van los temas con algo sin leer para mí y luego el resto,
 * los dos grupos en el orden guardado del chat (arrastre; por defecto, orden de llegada). Un tema nunca sale dos
 * veces y los archivados no salen. El bloque de no leídos es solo presentación: el arrastre usa el orden guardado.
 */
export function orderTopicsForDock<T extends OrderTopic>(topics: readonly T[], unread: Readonly<Record<string, number>>): T[] {
  const seen = new Set<string>();
  const saved = topics
    .map((x, i) => ({ x, i }))
    .filter(({ x }) => !x.archivedAt && !seen.has(x.id) && !!seen.add(x.id))
    .sort((a, b) => a.x.position - b.x.position || a.i - b.i)
    .map(({ x }) => x);
  const hot = saved.filter((x) => (unread[x.id] ?? 0) > 0);
  const rest = saved.filter((x) => !((unread[x.id] ?? 0) > 0));
  return [...hot, ...rest];
}

/**
 * Filtro al saltar a un mensaje concreto (burbuja, notificación, mención, búsqueda o enlace): el tema del mensaje
 * si tiene uno activo; si no tiene, «Todo» (así se ve en su contexto). Si el chat no tiene temas activos no hay
 * filtro (null). Los saltos locales pueden conservar «Todo» pasando `current`. Un enlace ignora el filtro previo.
 */
export function filterForMessage(m: Pick<TopicMessage, 'topicId'>, activeIds: ReadonlySet<string>, current: string | null = null, source: 'local' | 'link' = 'local'): string | null {
  if (!activeIds.size) return null;
  if (current === TOPIC_ALL && source !== 'link') return TOPIC_ALL;
  return m.topicId && activeIds.has(m.topicId) ? m.topicId : TOPIC_ALL;
}

/**
 * Filtro al abrir el chat desde la lista (sin mensaje concreto) con no leídos: el tema del primer no leído.
 * Si ese primer no leído no tiene tema, «General» (null), que es donde se ve. Sin no leídos, null (como antes).
 */
export function filterForEntry(messages: readonly TopicMessage[], readFrom: number, meId: string | null | undefined, activeIds: ReadonlySet<string>): string | null {
  const first = messages.find((m) => countsAsUnread(m, readFrom, meId));
  return first?.topicId && activeIds.has(first.topicId) ? first.topicId : null;
}

/**
 * Pendientes en lo que estoy viendo (CH028, «↑ N nuevos» que no bajaba): «Todo» (o un chat sin temas) suma todos;
 * un tema, solo los suyos; «General» ('') los sin tema. `unread` viene de topicUnreadCounts sin lo ya visto.
 */
export function pendingInView(unread: Readonly<Record<string, number>>, view: string): number {
  if (view === TOPIC_ALL) return Object.values(unread).reduce((a, b) => a + b, 0);
  return unread[view] ?? 0;
}

/**
 * «Ponerme al día» tema por tema (CH028: «cuando una conversación tiene muchos temas y muchos sin leer me pierdo»).
 * Estoy al día en el tema que veo y quedan pendientes en otros: el siguiente con algo para mí, en el orden de la fila
 * («General» al final). null si no queda nada o si veo «Todo».
 */
export function nextTopicWithPending<T extends OrderTopic>(dock: readonly T[], unread: Readonly<Record<string, number>>, view: string): { id: string; n: number } | null {
  if (view === TOPIC_ALL || (unread[view] ?? 0) > 0) return null;
  // La fila ya pone primero los temas con pendientes (orderTopicsForDock): el primero de ellos; «General» al final.
  const id = [...dock.map((x) => x.id), ''].find((k) => k !== view && (unread[k] ?? 0) > 0);
  return id == null ? null : { id, n: unread[id]! };
}

/** Primer pendiente de ese tema ('' = sin tema) entre los mensajes cargados, sin contar los ya vistos. */
export function firstPendingIn(messages: readonly TopicMessage[], readFrom: number, meId: string | null | undefined, activeIds: ReadonlySet<string>, key: string, seen: ReadonlySet<number> = new Set()): number | null {
  const m = messages.find((x) => !seen.has(x.seq) && countsAsUnread(x, readFrom, meId) && (x.topicId && activeIds.has(x.topicId) ? x.topicId : '') === key);
  return m?.seq ?? null;
}
