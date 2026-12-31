import { randomUUID } from 'node:crypto';
import { chmod, link, mkdtemp, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WASocket } from 'baileys';

const accountId = randomUUID(), userId = randomUUID(), lid = '112233445566@lid';
const username = 'demo.contact';
const grant = () => ({ accountId, userId, username: '@Demo.Contact', expiresAt: new Date(Date.now() + 60_000).toISOString() });
let directory: string, path: string;
let lookup: typeof import('../src/modules/wa-username-lookup.ts').lookupWaUsernameOnce;
const write = (data: unknown) => writeFile(path, JSON.stringify(data), { mode: 0o600 });
function fixture() {
  const resolveUsername = vi.fn<WASocket['resolveUsername']>().mockResolvedValue({ username, lid });
  const persist = vi.fn(async (_lid: string, _name: string, active: () => boolean) => active());
  return { userId, accountId, alive: vi.fn(() => true), sock: { resolveUsername }, persist };
}

beforeEach(async () => {
  vi.resetModules(); // a separate bridge process per test
  ({ lookupWaUsernameOnce: lookup } = await import('../src/modules/wa-username-lookup.ts'));
  directory = await mkdtemp(join(tmpdir(), 'wa-username-'));
  path = join(directory, 'lookup.json');
  vi.stubEnv('WA_USERNAME_LOOKUP_FILE', path);
  await write(grant());
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

describe('single WhatsApp username lookup', () => {
  it('requires the intended account, owner and a live session before consuming a single grant', async () => {
    const input = fixture();
    expect(await lookup({ ...input, userId: randomUUID() })).toBeNull();
    expect(await lookup({ ...input, accountId: randomUUID() })).toBeNull();
    expect(await lookup({ ...input, alive: () => false })).toBeNull();
    expect(input.sock.resolveUsername).not.toHaveBeenCalled();
    await chmod(path, 0o400);
    const results = await Promise.all([lookup(input), lookup(input)]);
    expect(results).toContain('confirmed');
    expect(results).toContain(null);
    expect(input.sock.resolveUsername).toHaveBeenCalledExactlyOnceWith(username);
    expect(input.persist).toHaveBeenCalledExactlyOnceWith(lid, username, expect.any(Function));
    expect(await lookup(input)).toBeNull();
  });

  it('ignores missing, stale, linked, public or unbounded grants and refuses alternate inputs', async () => {
    const input = fixture();
    await chmod(path, 0o644);
    expect(await lookup(input)).toBe('invalid');
    await chmod(path, 0o600);
    await utimes(path, new Date(0), new Date(0));
    expect(await lookup(input)).toBe('invalid');
    await write(grant());
    await link(path, path + '.link');
    expect(await lookup(input)).toBe('invalid');
    await unlink(path);
    await symlink(path + '.link', path);
    expect(await lookup(input)).toBe('invalid');
    await unlink(path);
    expect(await lookup(input)).toBeNull();
    for (const invalid of [
      { username: '123456789' }, { username: 'a@b' }, { username: 'new name' },
      { key: '1234' }, { expiresAt: new Date(Date.now() + 700_000).toISOString() }, { username: 'x'.repeat(4096) },
    ]) {
      await write({ ...grant(), ...invalid });
      expect(await lookup(input)).toBe('invalid');
    }
    await write({ ...grant(), expiresAt: new Date(0).toISOString() });
    expect(await lookup(input)).toBe('expired');
    expect(input.sock.resolveUsername).not.toHaveBeenCalled();
    expect(input.persist).not.toHaveBeenCalled();
  });

  it.each([
    [null, 'unavailable'],
    [{ keyRequired: true }, 'keyRequired'],
    [{ username, lid: '123456789@s.whatsapp.net' }, 'conflict'],
    [{ username, lid: '0@lid' }, 'conflict'],
    [{ username: 'other.contact', lid }, 'conflict'],
  ] as const)('does not save a missing or contradictory reply (%j)', async (answer, status) => {
    const input = fixture();
    input.sock.resolveUsername.mockResolvedValueOnce(answer);
    expect(await lookup(input)).toBe(status);
    expect(await lookup(input)).toBeNull();
    expect(input.sock.resolveUsername).toHaveBeenCalledTimes(1);
    expect(input.persist).not.toHaveBeenCalled();
  });

  it('does not surface provider errors or retry the call', async () => {
    const input = fixture();
    input.sock.resolveUsername.mockRejectedValueOnce(new Error('PRIVATE_PROVIDER_DETAIL'));
    expect(await lookup(input)).toBe('unavailable');
    expect(await lookup(input)).toBeNull();
    expect(input.sock.resolveUsername).toHaveBeenCalledTimes(1);
    expect(input.persist).not.toHaveBeenCalled();
  });

  it.each(['revoked', 'replaced', 'disconnected'])('rejects an answer after the grant or session is %s', async reason => {
    const input = fixture();
    input.sock.resolveUsername.mockImplementationOnce(async () => {
      if (reason === 'revoked') await unlink(path);
      if (reason === 'replaced') { await rename(path, path + '.old'); await write(grant()); }
      if (reason === 'disconnected') input.alive.mockReturnValue(false);
      return { username, lid };
    });
    expect(await lookup(input)).toBe('expired');
    expect(input.persist).not.toHaveBeenCalled();
  });

  it('allows the writer to recheck authorization while acquiring the lease', async () => {
    const input = fixture();
    let valid: boolean | undefined;
    input.persist.mockImplementationOnce(async (_lid, _name, active) => {
      await unlink(path);
      valid = active();
      return valid;
    });
    expect(await lookup(input)).toBe('expired');
    expect(valid).toBe(false);
  });

  it('reports conflicts detected in storage without providing new authority', async () => {
    const input = fixture();
    input.persist.mockResolvedValueOnce(false);
    expect(await lookup(input)).toBe('conflict');
    expect(await lookup(input)).toBeNull();
  });
});
