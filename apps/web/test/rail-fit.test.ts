import { describe, expect, it } from 'vitest';
import { railExtras } from '../src/rail-fit.ts';

/** La barra izquierda de verdad: 34 de logo y 42 de cuenta, con sus aires; cada botón 42 + 2; la raya del medio, 11. */
const ROW = 44, FIXED = 9, TOTAL = 9;
const box = (window: number, more: boolean) => window - 110 - (more ? ROW : 0);
/** Lo que haría el navegador: medir, pintar y volver a medir hasta que no cambie. */
function settle(window: number, from: number): number {
  let n = from;
  for (let i = 0; i < 5; i++) { const next = railExtras(box(window, n < TOTAL), ROW, FIXED, n < TOTAL, TOTAL); if (next === n) return n; n = next; }
  throw new Error(`no se queda quieta en ${window}`);
}

describe('la barra izquierda', () => {
  it('ningún botón queda escondido, venga de una ventana alta o de una baja', () => {
    for (let h = 620; h <= 1300; h += 7) {
      const down = settle(h, TOTAL), up = settle(h, 1);
      expect(down, `alto ${h}`).toBe(up);
      const used = (FIXED + down) * ROW + 11;
      expect(used, `alto ${h}`).toBeLessThanOrEqual(box(h, down < TOTAL));
      // Y no sobra espacio para otro más.
      if (down < TOTAL - 1) expect(used + ROW + 14, `alto ${h}`).toBeGreaterThan(box(h, true));
    }
  });
  it('en una ventana muy baja quedan los fijos y Guardados; con todo el alto, todas y sin «Más»', () => {
    expect(settle(420, TOTAL)).toBe(1); expect(settle(1100, 1)).toBe(TOTAL);
  });
});
