import { ICON_D } from './icons.tsx';

/**
 * Deslizar con el dedo un mensaje (responder) o un chat de la lista (fijar, leído). Mismas medidas que la app de iPhone
 * (SwipeToReply.swift): sigue al dedo hasta 60 px, después resiste, y hace lo suyo al soltar pasado ese punto.
 * El navegador se queda con el movimiento vertical (`touch-action: pan-y`), así que desplazar nunca se pierde.
 * No pasa por React: arrastrar no vuelve a pintar nada.
 */
export interface SwipeAction { tone: 'reply' | 'pin' | 'read' | 'unread'; label?: string; run: () => void }
export interface Swipeable { node: HTMLElement; right?: SwipeAction | null; left?: SwipeAction | null }

export const SWIPE_FIRE = 60;
const SWIPE_MAX = 96;
/** Desde el borde manda el «atrás» del teléfono. */
const EDGE = 28;
const ICON = { reply: 'reply', pin: 'pin', read: 'check', unread: 'dot' } as const;

export function swipeOffset(dx: number) {
  const far = Math.abs(dx);
  return Math.sign(dx) * (far <= SWIPE_FIRE ? far : Math.min(SWIPE_MAX, SWIPE_FIRE + (far - SWIPE_FIRE) * .3));
}
/** Solo un movimiento claramente horizontal. `null`: todavía no se sabe. */
export function swipeIntent(dx: number, dy: number): 'swipe' | 'no' | null {
  if (Math.abs(dx) < 10 && Math.abs(dy) < 8) return null;
  return Math.abs(dx) > Math.abs(dy) * 2 ? 'swipe' : 'no';
}

/** Lo que ya se desliza de lado (audios, tablas, código) no compite con este gesto. */
function movesSideways(from: Element, upTo: Element) {
  for (let el: Element | null = from; el && el !== upTo; el = el.parentElement) {
    if (el.matches('input, textarea, video, audio, [role="slider"], [data-no-swipe]')) return true;
    if (el.scrollWidth > el.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(el).overflowX)) return true;
  }
  return false;
}

let busy = false;
/** Llamar en `pointerdown`. `find` dice qué se desliza y qué hace cada lado (se pregunta apenas el gesto es horizontal). */
export function trackSwipe(e: PointerEvent, find: (target: Element) => Swipeable | null) {
  if (busy || e.pointerType === 'mouse' || !e.isPrimary || e.clientX < EDGE || e.clientX > innerWidth - EDGE) return;
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  busy = true;
  let found: Swipeable | null = null, action: SwipeAction | null = null, mark: HTMLElement | null = null, dx = 0, armed = false, frame = 0;

  const draw = () => {
    frame = 0;
    if (!found || !mark) return;
    found.node.style.setProperty('--sx', `${swipeOffset(dx)}px`);
    mark.style.setProperty('--sp', String(Math.min(1, Math.abs(dx) / SWIPE_FIRE)));
  };
  const end = () => {
    busy = false;
    removeEventListener('pointermove', move); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel);
    cancelAnimationFrame(frame);
  };
  const settle = () => {
    const node = found?.node, old = mark;
    if (!node || !old) return;
    node.classList.add('is-settling');
    node.style.setProperty('--sx', '0px');
    old.style.setProperty('--sp', '0');
    setTimeout(() => { node.classList.remove('is-swiping', 'is-settling'); node.style.removeProperty('--sx'); old.remove(); }, 260);
  };
  const cancel = (ev: PointerEvent) => { if (ev.pointerId !== e.pointerId) return; end(); settle(); };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    const x = ev.clientX - e.clientX, y = ev.clientY - e.clientY;
    if (!found) {
      const intent = swipeIntent(x, y);
      if (!intent) return;
      const what = intent === 'swipe' ? find(target) : null;
      action = what ? (x > 0 ? what.right : what.left) ?? null : null;
      if (!what || !action || movesSideways(target, what.node)) { end(); return; }
      found = what;
      mark = document.createElement('span');
      mark.className = `swipe-mark tone-${action.tone} ${x > 0 ? 'to-right' : 'to-left'}`;
      mark.setAttribute('aria-hidden', 'true');
      mark.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${ICON_D[ICON[action.tone]]}"/></svg>`;
      if (action.label) mark.append(Object.assign(document.createElement('b'), { textContent: action.label }));
      found.node.prepend(mark);
      found.node.classList.remove('is-settling');
      found.node.classList.add('is-swiping');
      try { found.node.setPointerCapture(e.pointerId); } catch { /* ya soltó */ }
    }
    // Devolverse hasta el otro lado no cambia la acción: solo la cancela.
    const right = mark!.classList.contains('to-right');
    dx = right ? Math.max(0, x) : Math.min(0, x);
    const now = Math.abs(dx) >= SWIPE_FIRE;
    if (now !== armed) { armed = now; mark!.classList.toggle('is-armed', now); if (now) navigator.vibrate?.(8); }
    if (!frame) frame = requestAnimationFrame(draw);
  };
  const up = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    end();
    if (!found) return;
    // Soltar no debe contar además como un toque sobre la fila.
    const eat = (c: MouseEvent) => { c.preventDefault(); c.stopPropagation(); };
    addEventListener('click', eat, { capture: true, once: true });
    setTimeout(() => removeEventListener('click', eat, { capture: true }), 60);
    settle();
    if (armed) action?.run();
  };
  addEventListener('pointermove', move, { passive: true }); addEventListener('pointerup', up); addEventListener('pointercancel', cancel);
}
