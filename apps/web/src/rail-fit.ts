/**
 * Cuántas páginas de más caben en la barra izquierda (Rail.tsx). `height`: el alto para botones con «Más» ya descontado si está; `one`: lo que ocupa
 * uno; `fixed`: los que siempre van; `more`: si «Más» está a la vista; `total`: todas las páginas de más.
 * Si no caben todas, uno de los puestos es para «Más», que lleva el resto: así ninguna queda escondida. La primera (Guardados), siempre.
 */
export function railExtras(height: number, one: number, fixed: number, more: boolean, total: number): number {
  const fit = Math.floor((height + (more ? one : 0) - 14) / one) - fixed;
  return fit >= total ? total : Math.max(1, fit - 1);
}
