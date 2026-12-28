import { isTransientDbError } from './wa-retry.ts';

const BACKOFF_MS = [15_000, 45_000, 120_000];
const STABLE_MS = 300_000;

interface SocketRecovery {
  current: () => boolean;
  quarantine: () => Promise<void>;
  stillQuarantined: () => Promise<boolean>;
  restart: () => Promise<void>;
  resolveAliases: () => Promise<boolean>; // true while a locked address still has no mapping
  report: (error: unknown) => void;
}

/** One budget per linked session, not per socket. Reopening the transport alone is not recovery. */
export function createWaPrivacyRecovery() {
  let attempts = 0;
  return function attach(socket: SocketRecovery) {
    let timer: NodeJS.Timeout | undefined;
    let closed = false, resolving = false;
    let quarantine: Promise<void> | undefined;
    let aliasAttempts = 0;
    let readyAt: number | undefined;
    const current = () => !closed && socket.current();

    function cancel() {
      clearTimeout(timer);
      timer = undefined;
      if (readyAt !== undefined && Date.now() - readyAt >= STABLE_MS) attempts = 0;
      readyAt = undefined;
    }

    function scheduleRestart() {
      const delay = BACKOFF_MS[attempts];
      if (delay === undefined || !current()) return;
      timer = setTimeout(async () => {
        if (!current()) return;
        attempts++;
        try {
          // The lease and the DB quarantine must both still belong to this socket's session.
          if (await socket.stillQuarantined() && current()) await socket.restart();
        } catch (error) {
          socket.report(error);
          if (isTransientDbError(error)) scheduleRestart();
        }
      }, delay);
      timer.unref();
    }

    function fail() {
      if (quarantine || !current()) return quarantine;
      cancel();
      // Concurrent lock events must all wait for the same quarantine before continuing.
      // Quarantine failure stops the session and its heartbeat. Never reopen it here.
      quarantine = socket.quarantine().then(scheduleRestart, socket.report);
      return quarantine;
    }

    // Missing aliases close visibility independently of the checkpoint. Retry just those lookups.
    function aliasesPending() {
      const delay = BACKOFF_MS[aliasAttempts];
      if (!current() || quarantine || timer || resolving || delay === undefined) return;
      timer = setTimeout(async () => {
        timer = undefined;
        if (!current() || quarantine) return;
        resolving = true;
        aliasAttempts++;
        let pending = false;
        try {
          pending = await socket.resolveAliases();
        } catch (error) {
          socket.report(error);
          pending = isTransientDbError(error);
        } finally {
          resolving = false;
        }
        if (pending) aliasesPending();
        else aliasAttempts = 0;
      }, delay);
      timer.unref();
    }

    return {
      fail, aliasesPending,
      ready() { if (current() && !quarantine) readyAt = Date.now(); },
      close() { closed = true; cancel(); return quarantine; },
    };
  };
}
