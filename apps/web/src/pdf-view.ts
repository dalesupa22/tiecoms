/** 100 % = ancho útil del visor. Ajustar también admite una página muy alta en una ventana baja. */
export const PDF_ZOOM_MIN = 0.25;
export const PDF_ZOOM_MAX = 3;

export function pdfZoomStep(zoom: number, direction: -1 | 1): number {
  // Desde un ajuste intermedio (p. ej. 41 %) ir al escalón contiguo (25 % o 50 %).
  const quarter = direction === 1 ? Math.floor(zoom * 4) + 1 : Math.ceil(zoom * 4) - 1;
  return Math.max(PDF_ZOOM_MIN, Math.min(PDF_ZOOM_MAX, quarter / 4));
}

export function pdfFitZoom(page: { w: number; h: number }, width: number, height: number): number {
  if (width <= 0 || height <= 0 || page.w <= 0 || page.h <= 0) return 1;
  return Math.min(1, (height * page.w) / (width * page.h));
}
