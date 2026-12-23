import { describe, expect, it } from 'vitest';
import { firstUnread, readThroughVisible, isReadTransparentMessage, visibleMessageSeqs, unreadWhileAway, unreadStep } from '../src/chat-nav.ts';
describe('long unread history', () => {
  it('keeps requiring older pages beyond the former three-page limit', () => {
    for (const first of [451, 401, 351, 301, 251, 201, 151, 101, 51]) expect(firstUnread([{ seq: first }], 0, 500, true)).toBe('older');
    expect(firstUnread([{ seq: 1 }, { seq: 2 }], 0, 500, true)).toEqual({ seq: 1 });
    expect(firstUnread([], 0, 500, true)).toBe('older');
  });
  it('does not mark a skipped range when jumping to a mention or the end', () => {
    const seen = new Set<number>();
    expect(readThroughVisible(10, seen, [18, 19, 20])).toBe(10);
    expect(readThroughVisible(10, seen, [11, 12])).toBe(12);
    expect(readThroughVisible(12, seen, [13, 14, 15, 16, 17])).toBe(20);
    expect(seen.size).toBe(0);
  });
  it('accepts a read confirmed on another device without losing pending newer rows', () => {
    const seen = new Set([19, 20, 23]);
    expect(readThroughVisible(20, seen, [21])).toBe(21);
    expect(readThroughVisible(21, seen, [22])).toBe(23);
  });
});

it('only the thread marker is transparent, never an ordinary system or user message', () => {
  expect(isReadTransparentMessage({kind: 'system', body: '{"k":"derived.from"}'})).toBe(true);
  expect(isReadTransparentMessage({kind: 'text', body: '{"k":"derived.from"}'})).toBe(false);
  expect(isReadTransparentMessage({kind: 'system', body: '{"k":"issue.created"}'})).toBe(false);
});

describe('lectura progresiva en pantalla', () => {
  const row = (id: string, top: number, bottom: number) => ({ id, getBoundingClientRect: () => ({ top, bottom }) });

  it('excluye bordes, separadores, widgets ocultos y filas de otro panel', () => {
    const rows = [
      row('msg-dm-ana-1', 0, 10), row('new-dm-ana', 10, 14), row('msg-dm-ana-2', 14, 20),
      row('msg-dm-ana-3', 0, 0), row('msg-dm-ana-4', 20, 20), row('msg-dm-bob-5', 20, 30),
      row('msg-dm-ana-6', 30, 80), row('msg-dm-ana-7', 80, 90),
    ];
    expect(visibleMessageSeqs(rows, 'dm-ana', 10, 80)).toEqual([2, 6]);
    expect(visibleMessageSeqs(rows, 'dm-ana', 32, 39)).toEqual([6]);
    expect(visibleMessageSeqs(rows, 'dm-ana', 31, 31)).toEqual([]);
    expect(visibleMessageSeqs([], 'dm-ana', 0, 600)).toEqual([]);
  });

  it('coincide con la geometría de todo el historial midiendo solo una fracción de sus filas', () => {
    let measurements = 0, y = 0;
    const boxes = Array.from({ length: 1000 }, (_, i) => {
      const id = i % 13 ? `msg-a-${i + 1}` : '';
      if (i % 31 === 0) return { id, top: 0, bottom: 0 };
      const top = y;
      y += i % 17 ? 30 + i % 87 : 0;
      return { id, top, bottom: y };
    });
    const rows = boxes.map((b) => ({ id: b.id, getBoundingClientRect: () => { measurements++; return b; } }));
    for (let top = 0; top < y; top += 431) {
      measurements = 0;
      const expected = boxes.filter((b) => b.id && b.top < top + 600 && b.bottom > top && b.bottom > b.top)
        .map((b) => Number(b.id.slice('msg-a-'.length)));
      expect(visibleMessageSeqs(rows, 'a', top, top + 600)).toEqual(expected);
      expect(measurements).toBeLessThan(50);
    }
  });

  it('el globo descuenta las lecturas locales por tema y las confirmadas en otra ventana', () => {
    const seen = new Set<number>();
    expect(unreadWhileAway(10, 8, 15, 7, seen)).toBe(5);
    expect(readThroughVisible(8, seen, [13, 14])).toBe(8);
    expect(unreadWhileAway(10, 8, 15, 5, seen)).toBe(3);
    const through = readThroughVisible(12, seen, []);
    expect(through).toBe(14);
    expect(unreadWhileAway(10, through, 15, 1, seen)).toBe(1);
    expect(unreadWhileAway(10, 15, 15, 0, seen)).toBe(0);
  });
});

describe('unreadStep (flechas de sin leer)', () => {
  const at = (...tops: number[]) => tops.map((top, i) => ({ seq: i + 1, top }));
  it('avanza al siguiente aunque el actual sea más alto que el panel', () => {
    expect(unreadStep(at(100, 1900, 3700), 100, 1)).toBe(2);
  });
  it('retrocede al inicio del que se está viendo por la mitad', () => {
    expect(unreadStep(at(-900, 900), 100, -1)).toBe(1);
  });
  it('parado en el primero, ↑ salta al más nuevo en vez de no hacer nada', () => {
    expect(unreadStep(at(100, 1900, 3700), 100, -1)).toBe(3);
  });
  it('al final de la lista, ↓ vuelve al primero', () => {
    expect(unreadStep(at(-3500, -1700, 100), 100, 1, true)).toBe(1);
  });
  it('sin otro por debajo, ↓ no inventa destino (la pantalla va al final)', () => {
    expect(unreadStep(at(100), 100, 1)).toBeNull();
  });
});
