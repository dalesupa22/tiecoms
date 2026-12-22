/** Scroll only the owning viewport; scrollIntoView also moves ancestor grids and sidebars. */
export function scrollWithin(container: HTMLElement | null, target: HTMLElement | null, axis: 'vertical' | 'horizontal', align: 'start' | 'center' = 'center', behavior: ScrollBehavior = 'instant') {
  if (!container || !target || !container.contains(target)) return;
  const box = container.getBoundingClientRect(), item = target.getBoundingClientRect();
  // Lo que tapan las barras que flotan encima (scroll-padding del contenedor): el destino queda a la vista, no debajo.
  const css = typeof getComputedStyle === 'function' && container instanceof Element ? getComputedStyle(container) : null;
  const pad = (v: string | undefined) => parseFloat(v ?? '') || 0;
  if (axis === 'vertical') {
    const scale = container.offsetHeight > 0 ? box.height / container.offsetHeight : 1;
    const offset = (item.top - box.top) / (scale || 1) - container.clientTop;
    const before = pad(css?.scrollPaddingTop), after = pad(css?.scrollPaddingBottom);
    container.scrollTo({ top: container.scrollTop + offset - before - (align === 'center' ? (container.clientHeight - before - after - item.height / (scale || 1)) / 2 : 0), behavior });
  } else {
    const scale = container.offsetWidth > 0 ? box.width / container.offsetWidth : 1;
    const offset = (item.left - box.left) / (scale || 1) - container.clientLeft;
    container.scrollTo({ left: container.scrollLeft + offset - (align === 'center' ? (container.clientWidth - item.width / (scale || 1)) / 2 : 0), behavior });
  }
}
