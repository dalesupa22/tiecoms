import { describe, expect, it } from 'vitest';
import { SWIPE_FIRE, swipeIntent, swipeOffset } from '../src/swipe.ts';

describe('deslizar (mismas reglas que iPhone, SwipeToReply.swift)', () => {
  it('sigue al dedo hasta el punto de disparo, luego resiste y tiene tope, hacia los dos lados', () => {
    expect(swipeOffset(30)).toBe(30);
    expect(swipeOffset(SWIPE_FIRE + 100)).toBe(SWIPE_FIRE + 30);
    expect(swipeOffset(900)).toBe(96);
    expect(swipeOffset(-30)).toBe(-30);
    expect(swipeOffset(-900)).toBe(-96);
  });
  it('solo un movimiento claramente horizontal cuenta; lo vertical es del desplazamiento', () => {
    expect(swipeIntent(4, 2)).toBeNull();
    expect(swipeIntent(14, 3)).toBe('swipe');
    expect(swipeIntent(-14, 3)).toBe('swipe');
    expect(swipeIntent(14, 12)).toBe('no');
    expect(swipeIntent(2, 20)).toBe('no');
  });
});
