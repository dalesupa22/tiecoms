import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWaPrivacyRecovery } from '../src/modules/wa-privacy-recovery.ts';

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

function fixture(attach = createWaPrivacyRecovery()) {
  const socket = {
    current: vi.fn(() => true),
    quarantine: vi.fn(async () => {}),
    stillQuarantined: vi.fn(async () => true),
    restart: vi.fn(async () => {}),
    resolveAliases: vi.fn(async () => false),
    report: vi.fn(),
  };
  return { socket, ...attach(socket) };
}

describe('WhatsApp bridge privacy recovery', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('quarantines immediately, coalesces failures and bounds retries across replacement sockets', async () => {
    const attach = createWaPrivacyRecovery();
    for (const delay of [15_000, 45_000, 120_000]) {
      const r = fixture(attach);
      r.ready(); // short-lived success must not turn repeated warnings into an endless loop
      await Promise.all([r.fail(), r.fail()]);
      expect(r.socket.quarantine).toHaveBeenCalledTimes(1);
      await advance(delay - 1);
      expect(r.socket.restart).not.toHaveBeenCalled();
      await advance(1);
      expect(r.socket.restart).toHaveBeenCalledTimes(1);
      r.close();
    }
    const exhausted = fixture(attach);
    await exhausted.fail();
    await advance(600_000);
    expect(exhausted.socket.quarantine).toHaveBeenCalledOnce();
    expect(exhausted.socket.restart).not.toHaveBeenCalled();
    exhausted.close();

    const restored = fixture(attach);
    restored.ready();
    await advance(300_000);
    await restored.fail();
    await advance(15_000);
    expect(restored.socket.restart).toHaveBeenCalledOnce();
  });

  it('ignores late failures and rejects a superseded socket during the lease check', async () => {
    const r = fixture();
    let resolve!: (pending: boolean) => void;
    r.socket.stillQuarantined.mockReturnValueOnce(new Promise<boolean>(done => { resolve = done; }));
    await r.fail();
    await advance(15_000);
    expect(r.socket.stillQuarantined).toHaveBeenCalledOnce();
    r.socket.current.mockReturnValue(false);
    resolve(true);
    await advance(0);
    expect(r.socket.restart).not.toHaveBeenCalled();
    const stale = fixture();
    stale.close();
    await stale.fail();
    expect(stale.socket.quarantine).not.toHaveBeenCalled();
  });

  it('never restarts when already recovered, quarantine failed, the lease was lost or the socket closed', async () => {
    const ready = fixture(), failed = fixture(), lost = fixture(), closed = fixture();
    ready.socket.stillQuarantined.mockResolvedValueOnce(false);
    failed.socket.quarantine.mockRejectedValueOnce(new Error('quarantine failed'));
    lost.socket.stillQuarantined.mockRejectedValueOnce(new Error('lease lost'));
    for (const r of [ready, failed, lost, closed]) await r.fail();
    closed.close();
    await advance(600_000);
    for (const r of [ready, failed, lost, closed]) expect(r.socket.restart).not.toHaveBeenCalled();
    expect(closed.socket.stillQuarantined).not.toHaveBeenCalled();
    expect(failed.socket.report).toHaveBeenCalledOnce();
    expect(lost.socket.report).toHaveBeenCalledOnce();
  });

  it('rechecks transient database failures without racing a second restart', async () => {
    const r = fixture();
    r.socket.stillQuarantined.mockRejectedValueOnce(Object.assign(new Error(), {code:'40001'}));
    await r.fail();
    await advance(60_000);
    expect(r.socket.stillQuarantined).toHaveBeenCalledTimes(2);
    expect(r.socket.restart).toHaveBeenCalledOnce();
  });

  it('shares an in-flight quarantine and never schedules a retry after a natural disconnect', async () => {
    const r = fixture();
    let done!: () => void;
    r.socket.quarantine.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
    const pending = r.fail();
    expect(r.fail()).toBe(pending);
    expect(r.close()).toBe(pending);
    done();
    await pending;
    await advance(600_000);
    expect(r.socket.stillQuarantined).not.toHaveBeenCalled();
  });

  it('retries unresolved aliases separately and stops on resolution, cancellation or exhaustion', async () => {
    const r = fixture(), closed = fixture(), exhausted = fixture();
    r.socket.resolveAliases.mockResolvedValueOnce(true);
    exhausted.socket.resolveAliases.mockResolvedValue(true);
    for (const f of [r, closed, exhausted]) { f.aliasesPending(); f.aliasesPending(); }
    closed.close();
    await advance(600_000);
    expect(r.socket.resolveAliases).toHaveBeenCalledTimes(2);
    expect(closed.socket.resolveAliases).not.toHaveBeenCalled();
    expect(exhausted.socket.resolveAliases).toHaveBeenCalledTimes(3);
    for (const f of [r, closed, exhausted]) {
      expect(f.socket.restart).not.toHaveBeenCalled();
      expect(f.socket.quarantine).not.toHaveBeenCalled();
    }
  });
});
