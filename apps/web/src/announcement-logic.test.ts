import { describe, expect, it } from 'vitest';
import { ChristmasParams, type AnnouncementDTO } from '@tiecoms/contracts';
import { dueAndMark, pickAnnouncement } from './announcement-logic.ts';

const NOW = Date.parse('2026-12-10T15:00:00Z');
const ann = (p: Partial<AnnouncementDTO>): AnnouncementDTO => ({
  id: 'a', revision: 1, kind: 'scene', scene: 'christmas', params: {}, frameUrl: null, frequency: 'daily',
  startsAt: '2026-12-01T05:00:00Z', endsAt: '2027-01-07T05:00:00Z', priority: 0, signedOut: false, ...p,
});
const store = () => { const m = new Map<string, string>(); return { get: (k: string) => m.get(k) ?? null, set: (k: string, v: string) => void m.set(k, v), m }; };

describe('comunicados: cuál mostrar', () => {
  it('toma el de mayor prioridad entre los vigentes', () => {
    const r = pickAnnouncement([ann({ id: 'x', priority: 1 }), ann({ id: 'y', priority: 5 }), ann({ id: 'z', priority: 9, endsAt: '2026-12-05T00:00:00Z' })], NOW);
    expect(r?.id).toBe('y');
  });
  it('salta escenas que esta versión no conoce y html sin página', () => {
    expect(pickAnnouncement([ann({ id: 'n', scene: 'newyear' as never, priority: 9 }), ann({ id: 'h', kind: 'html', scene: null, frameUrl: null, priority: 8 }), ann({ id: 'c' })], NOW)?.id).toBe('c');
  });
  it('nada vigente → nada', () => {
    expect(pickAnnouncement([ann({ startsAt: '2026-12-20T00:00:00Z' })], NOW)).toBeNull();
  });
});

describe('comunicados: frecuencia', () => {
  it('daily: una vez por día', () => {
    const s = store(); const a = ann({});
    expect(dueAndMark(a, s.get, s.set, '2026-12-10')).toBe(true);
    expect(dueAndMark(a, s.get, s.set, '2026-12-10')).toBe(false);
    expect(dueAndMark(a, s.get, s.set, '2026-12-11')).toBe(true);
  });
  it('once: una sola vez, hasta que el panel sube la revisión', () => {
    const s = store();
    expect(dueAndMark(ann({ frequency: 'once' }), s.get, s.set, '2026-12-10')).toBe(true);
    expect(dueAndMark(ann({ frequency: 'once' }), s.get, s.set, '2026-12-11')).toBe(false);
    expect(dueAndMark(ann({ frequency: 'once', revision: 2 }), s.get, s.set, '2026-12-11')).toBe(true);
  });
  it('every_open: siempre', () => {
    const s = store();
    expect(dueAndMark(ann({ frequency: 'every_open' }), s.get, s.set)).toBe(true);
    expect(dueAndMark(ann({ frequency: 'every_open' }), s.get, s.set)).toBe(true);
  });
});

describe('parámetros de la escena navideña', () => {
  it('lo que falta toma el valor por defecto (el look de siempre)', () => {
    const p = ChristmasParams.parse({ title: { es: 'Felices fiestas' }, penguins: 1 });
    expect(p.title).toEqual({ es: 'Felices fiestas', en: '' });
    expect(p.penguins).toBe(1);
    expect(p.durationMs).toBe(6200);
    expect(p.sky).toEqual(['#1d3b6b', '#0f2347', '#08142b']);
  });
  it('rechaza valores fuera de rango', () => {
    expect(ChristmasParams.safeParse({ penguins: 7 }).success).toBe(false);
    expect(ChristmasParams.safeParse({ sky: ['red', '#000000', '#000000'] }).success).toBe(false);
  });
});
