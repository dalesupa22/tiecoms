import { describe, expect, it } from 'vitest';
import { nameUnder, onName, type Tap } from '../src/name-tap.ts';

// El nombre de la empresa en la segunda línea de una fila: 90 × 20.
const name = { left: 60, right: 150, top: 40, bottom: 60 };
const tap = (x: Partial<Tap> = {}): Tap => ({ x: 100, y: 52, finger: true, ms: 90, moved: 0, ...x });

describe('tocar el nombre de una empresa en la lista', () => {
  it('un toque corto sobre las letras abre su perfil', () => { expect(onName(tap(), name, 2)).toBe(true); });
  it('ante la duda gana el chat: al lado, pegado al título, largo o arrastrando el dedo', () => {
    for (const x of [{ x: 151 }, { x: 59 }, { y: 61 }, { y: 39 }, { y: 45 }, { ms: 400 }, { moved: 8 }]) expect([x, onName(tap(x), name, 2)]).toEqual([x, false]);
  });
  it('en una fila de un solo renglón el dedo siempre abre el chat; el mouse sí distingue', () => {
    expect(onName(tap(), name, 1)).toBe(false);
    expect(onName(tap({ finger: false }), name, 1)).toBe(true);
    expect(onName(tap({ finger: false, y: 41, ms: 900 }), name, 2)).toBe(true);
    expect(onName(tap({ finger: false, x: 155 }), name, 2)).toBe(false);
  });
  it('con Enter o con lector de pantalla se abre el chat', () => {
    const target = { closest: () => ({ dataset: { who: 'org:a' }, getBoundingClientRect: () => name }) } as unknown as EventTarget;
    expect(nameUnder({ detail: 0, target, clientX: 0, clientY: 0, timeStamp: 1 }, 2)).toBeNull();
    expect(nameUnder({ detail: 1, target, clientX: 100, clientY: 52, timeStamp: 1 }, 2)).toBe('org:a');
    expect(nameUnder({ detail: 1, target: { closest: () => null } as unknown as EventTarget, clientX: 100, clientY: 52, timeStamp: 1 }, 2)).toBeNull();
  });
});
