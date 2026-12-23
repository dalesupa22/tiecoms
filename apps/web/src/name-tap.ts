/**
 * En una fila de la lista, el nombre de la empresa abre su perfil y todo lo demás abre el chat (CH125 · docs/GRUPOS.md).
 * Ante la duda gana el chat. Con el dedo cuenta solo un toque corto y quieto sobre las letras, sin la franja que queda
 * pegada al título; en una fila de un solo renglón no cuenta nunca. Con el mouse, que sí es preciso, basta con estar encima.
 */
export interface Tap { x: number; y: number; finger: boolean; ms: number; moved: number }
export interface Box { left: number; right: number; top: number; bottom: number }
export function onName(tap: Tap, name: Box, lines: 1 | 2): boolean {
  if (tap.x < name.left || tap.x > name.right || tap.y < name.top || tap.y > name.bottom) return false;
  if (!tap.finger) return true;
  return lines === 2 && tap.ms < 400 && tap.moved < 8 && tap.y >= name.top + (name.bottom - name.top) * .3;
}

let down = { x: 0, y: 0, at: 0, finger: false };
if (typeof window !== 'undefined') window.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, at: e.timeStamp, finger: e.pointerType === 'touch' }; }, { capture: true, passive: true });

/** La empresa o la comunidad (`data-who`) cuyo nombre se tocó. null: el chat, como siempre. */
export function nameUnder(e: { detail: number; target: EventTarget; clientX: number; clientY: number; timeStamp: number }, lines: 1 | 2): string | null {
  // Con Enter o con un lector de pantalla se abre el chat: el perfil está en el menú de la fila.
  if (!e.detail) return null;
  const name = (e.target as Element).closest<HTMLElement>('[data-who]');
  const tap = { x: e.clientX, y: e.clientY, finger: down.finger, ms: e.timeStamp - down.at, moved: Math.hypot(e.clientX - down.x, e.clientY - down.y) };
  return name && onName(tap, name.getBoundingClientRect(), lines) ? name.dataset.who! : null;
}
