import { describe, expect, it, vi } from 'vitest';
import { badgeWriter } from '../src/badge.ts';

describe('escrituras del globo del sistema', () => {
  it('si una actualización lenta coincide con varias lecturas termina limpiando el globo', async () => {
    let done!: () => void;
    const delayed = new Promise<void>((resolve) => { done = resolve; });
    const write = vi.fn(async (_n: number) => {}).mockReturnValueOnce(delayed);
    const sync = badgeWriter(write);
    const pending = sync(9);
    void sync(7);
    void sync(0);
    expect(write.mock.calls).toEqual([[9]]);
    done();
    await pending;
    expect(write.mock.calls).toEqual([[9], [0]]);
  });

  it('permite reconciliar el mismo número tras un fallo del sistema', async () => {
    const write = vi.fn(async (_n: number) => {}).mockRejectedValueOnce(new Error('unavailable'));
    const sync = badgeWriter(write);
    await sync(0);
    await sync(0);
    expect(write.mock.calls).toEqual([[0], [0]]);
  });
});
