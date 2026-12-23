import type { KeyboardEvent } from 'react';

const STEP: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };
/**
 * Un grupo de opciones o de pestañas hecho con botones, con el teclado como en cualquier otro programa (CH125): con Tab se
 * entra una sola vez, a lo escogido (`tabStop`); con las flechas se pasa a la de al lado, dando la vuelta, y con Inicio y Fin
 * a las puntas. En las pestañas, arriba y abajo siguen corriendo la página.
 * `pick: false` solo mueve el foco, y se escoge con Enter o Espacio: para donde escoger ya hace algo, como votar o irse a otra pantalla.
 */
export function arrows(e: KeyboardEvent<HTMLElement>, pick = true) {
  const at = (e.target as HTMLElement).closest<HTMLButtonElement>('[role="radio"],[role="tab"]'), role = at?.getAttribute('role');
  const step = role === 'tab' && /Up|Down/.test(e.key) ? 0 : STEP[e.key] ?? 0, tip = e.key === 'Home' || e.key === 'End';
  if (!at || (!step && !tip) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  const all = [...e.currentTarget.querySelectorAll<HTMLButtonElement>(`[role="${role}"]`)].filter((x) => !x.disabled);
  const next = all.at(tip ? (e.key === 'Home' ? 0 : -1) : (all.indexOf(at) + step) % all.length);
  if (!next || next === at) return;
  next.focus();
  // En una tira que se corre a los lados, el navegador no termina de mostrar la que está a medias.
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (pick) next.click();
}
/** Una pestaña que cambia de dirección: `navigate` quita el foco, y quien iba con el teclado sigue en ella. */
export const keepFocus = (el: HTMLElement, go: () => void) => { const had = document.activeElement === el; go(); if (had) el.focus({ preventScroll: true }); };
/** Cuál recibe el Tab: lo escogido o, si aún no hay nada, lo primero. */
export const tabStop = <T>(all: readonly T[], on: T | null | undefined, x: T) => ((on != null && all.includes(on) ? on : all[0]) === x ? 0 : -1);
