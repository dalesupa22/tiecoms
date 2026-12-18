import { describe, expect, it } from 'vitest';
import { pdfFitZoom, pdfZoomStep } from '../src/pdf-view.ts';

describe('visor PDF compartido', () => {
  it('permite alejar desde el ancho inicial y volver con +', () => {
    expect(pdfZoomStep(1, -1)).toBe(.75);
    expect(pdfZoomStep(.75, 1)).toBe(1);
    expect(pdfZoomStep(.25, -1)).toBe(.25);
    expect(pdfZoomStep(3, 1)).toBe(3);
  });
  it('ajusta la página entera en ventanas horizontales y verticales', () => {
    const portrait = { w: 600, h: 800 };
    expect(pdfFitZoom(portrait, 1200, 800)).toBe(.5);
    expect(pdfFitZoom(portrait, 1200, 200)).toBe(.125);
    expect(pdfFitZoom(portrait, 360, 740)).toBe(1);
    expect(pdfFitZoom({ w: 800, h: 600 }, 1200, 720)).toBe(.8);
    expect(pdfFitZoom(portrait, 0, 0)).toBe(1);
  });
  it('avanza al escalón vecino después de ajustar', () => {
    expect(pdfZoomStep(.41, -1)).toBe(.25);
    expect(pdfZoomStep(.41, 1)).toBe(.5);
    expect(pdfZoomStep(.125, 1)).toBe(.25);
  });
});
