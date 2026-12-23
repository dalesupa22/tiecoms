// ---------- Navegar un chat largo (mismas reglas en web, iOS y Android: docs/GRUPOS.md) ----------
// Módulo puro: dónde abrir un chat con no leídos.

/** Lo mínimo de un mensaje que hace falta aquí. */
export interface SeqMessage { seq: number }

/**
 * Primer no leído al abrir. `readFrom` es lo último que ya leí (max(lastReadSeq, historyFromSeq)); el primer no leído
 * es el primer mensaje con seq mayor. Respuesta:
 * - `null`: no hay no leídos; si el contador aún tiene pendientes, falta historial y se debe mostrar el error de carga.
 * - `'older'`: el primero no está cargado y hay más antiguos (cargar otra página y volver a preguntar).
 * - `{ seq }`: el mensaje sobre el que va la línea «N mensajes nuevos».
 * Si `readFrom` no se conoce, se usan los últimos `unread` mensajes.
 */
export function firstUnread(messages: SeqMessage[], readFrom: number | null, unread: number, hasMore: boolean): { seq: number } | 'older' | null {
  if (unread <= 0) return null;
  if (!messages.length) return hasMore ? 'older' : null;
  if (readFrom == null) {
    const m = messages[Math.max(0, messages.length - unread)]!;
    return { seq: m.seq };
  }
  const first = messages[0]!;
  if (first.seq > readFrom + 1 && hasMore) return 'older';
  const m = messages.find((x) => x.seq > readFrom);
  // The message API includes deleted-message tombstones. A missing sequence after the
  // granted history boundary is an incomplete page, never permission to skip unread content.
  return m?.seq === readFrom + 1 ? { seq: m.seq } : null;
}

/** A jump over unread content must not advance a contiguous read cursor. */
export function readThroughVisible(readFrom: number, seen: Set<number>, visible: number[]): number {
  for (const seq of visible) if (seq > readFrom) seen.add(seq);
  let through = readFrom;
  while (seen.has(through + 1)) { seen.delete(++through); }
  for (const seq of seen) if (seq <= through) seen.delete(seq);
  return through;
}

/** The derived.from event has no message body in the log: its content is the parent's thread chip.
 * This marker does not mark any messages inside that thread as read. */
export function isReadTransparentMessage(m: { kind: string; body: string }): boolean {
  if (m.kind !== 'system') return false;
  try { return JSON.parse(m.body)?.k === 'derived.from'; } catch { return false; }
}

/** Las filas directas de .msgs están apiladas verticalmente, incluidas las de día y las tarjetas.
 * Buscar el primer borde en pantalla evita medir todo el historial en cada desplazamiento.
 * Se usan los hijos del panel: una conversación también puede estar abierta en otra vista. */
export function visibleMessageSeqs(
  rows: ArrayLike<{ id: string; getBoundingClientRect(): { top: number; bottom: number } }>,
  conversationId: string, top: number, bottom: number,
): number[] {
  if (bottom <= top) return [];
  let start = 0, end = rows.length;
  while (start < end) {
    const mid = (start + end) >>> 1;
    // Un widget oculto (display:none) devuelve [0, 0] en cualquier posición.
    // Su caja no está ordenada: solo se puede decidir con la siguiente fila real.
    let index = mid;
    let rect = rows[index]!.getBoundingClientRect();
    while (rect.bottom <= rect.top && ++index < end) rect = rows[index]!.getBoundingClientRect();
    if (index === end || rect.bottom > top) end = mid;
    else start = index + 1;
  }
  const prefix = `msg-${conversationId}-`;
  const visible: number[] = [];
  for (let i = start; i < rows.length; i++) {
    const row = rows[i]!;
    const rect = row.getBoundingClientRect();
    if (rect.top >= bottom) break;
    if (rect.bottom <= top || rect.bottom <= rect.top || !row.id.startsWith(prefix)) continue;
    const seq = Number(row.id.slice(prefix.length));
    if (Number.isSafeInteger(seq) && seq > 0) visible.push(seq);
  }
  return visible;
}

/** El botón de bajar cuenta lo recién llegado que sigue pendiente, no lo que ya vi al desplazarme. */
export function unreadWhileAway(awayAt: number, read: number, last: number, unread: number, seen: ReadonlySet<number>): number {
  const from = Math.max(awayAt, read);
  let count = last - from;
  for (const seq of seen) if (seq > from && seq <= last) count--;
  return Math.max(0, Math.min(count, unread));
}

/** Margen para decidir que un mensaje «ya está» en la línea de lectura; hacia abajo, más: un paso de pocos píxeles no se nota. */
const STEP_SLACK = 8, STEP_MIN = 40;

/**
 * Flechas de «sin leer»: el siguiente (o anterior) respecto de lo que se ve. `items` en orden de pantalla,
 * con la posición de arriba de cada uno; `line` es donde queda un mensaje alineado arriba. Se decide por la
 * posición y no por un índice guardado: así cada toque mueve algo, también con mensajes más altos que el panel.
 */
export function unreadStep(items: readonly { seq: number; top: number }[], line: number, dir: 1 | -1, atEnd = false): number | null {
  // Ninguna flecha se queda muerta: desde el primero, ↑ salta al más nuevo; desde el final, ↓ vuelve al primero.
  if (dir === 1) return atEnd ? items[0]?.seq ?? null : items.find((x) => x.top > line + STEP_MIN)?.seq ?? null;
  for (let i = items.length - 1; i >= 0; i--) if (items[i]!.top < line - STEP_SLACK) return items[i]!.seq;
  return items.at(-1)?.seq ?? null;
}
