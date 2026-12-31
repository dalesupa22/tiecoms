import { constants, lstatSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { WASocket } from 'baileys';
import { z } from 'zod';
import { normalizeWaUsername, waUsernameLid } from './wa-usernames.ts';

const startedAt = Date.now() - 1000 * process.uptime();
const maxLifetime = 10 * 60_000;
const grantSchema = z.strictObject({
  accountId: z.uuid(), userId: z.uuid(), username: z.string().max(36), expiresAt: z.iso.datetime(),
});
let claimed = false;

/** A grant is private to this process and revocable by removing or replacing the file. */
async function readGrant(path: string) {
  const uid = process.getuid?.();
  if (!isAbsolute(path) || uid === undefined) return null;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = await file.stat();
    if (!st.isFile() || st.uid !== uid || st.nlink !== 1 || ![0o400, 0o600].includes(st.mode & 0o777) ||
        st.size > 2048 || st.mtimeMs <= startedAt || st.mtimeMs > Date.now() + 500) return null;
    const raw = Buffer.alloc(2049);
    const { bytesRead } = await file.read(raw);
    if (bytesRead !== st.size) return null;
    const grant = grantSchema.parse(JSON.parse(raw.toString('utf8', 0, bytesRead)));
    const username = normalizeWaUsername(grant.username);
    const expires = Date.parse(grant.expiresAt);
    if (!username || !Number.isFinite(expires) || expires > Math.ceil(st.mtimeMs) + maxLifetime) return null;
    const valid = () => {
      if (Date.now() >= expires || process.env.WA_USERNAME_LOOKUP_FILE !== path) return false;
      // Also checked by the writer after acquiring its lease and just before committing.
      const current = lstatSync(path, { throwIfNoEntry: false });
      return current?.ino === st.ino && current.dev === st.dev && current.ctimeMs === st.ctimeMs
        && current.mtimeMs === st.mtimeMs && current.isFile() && current.nlink === 1;
    };
    return { ...grant, username, expires, valid };
  } finally { await file.close(); }
}

interface Lookup {
  accountId: string;
  userId: string;
  sock: Pick<WASocket, 'resolveUsername'>;
  alive: () => boolean;
  persist: (lid: string, username: string, active: () => boolean) => Promise<boolean | void>;
}
type Outcome = 'confirmed' | 'unavailable' | 'conflict' | 'expired' | 'keyRequired' | 'invalid' | null;

/** Only identifies a username on a LID. Never creates an alias, a chat, or a reading grant. */
export async function lookupWaUsernameOnce(input: Lookup): Promise<Outcome> {
  const path = process.env.WA_USERNAME_LOOKUP_FILE;
  if (!path || claimed || !input.alive()) return null;
  let grant;
  try { grant = await readGrant(path); }
  catch (error) { return (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? null : 'invalid'; }
  if (!grant) return 'invalid';
  if (grant.accountId !== input.accountId || grant.userId !== input.userId) return null;

  const { username, expires, valid } = grant;
  const deadline = Math.min(expires, Date.now() + 20_000);
  const active = () => Date.now() < deadline && input.alive() && valid();
  let timeout: NodeJS.Timeout | undefined;
  try {
    if (!active()) return 'expired';
    // Claim synchronously after the file read. Reconnects and competing sessions cannot retry.
    if (claimed) return null;
    claimed = true;
    const result = await Promise.race([
      input.sock.resolveUsername(username),
      new Promise<null>(resolve => { timeout = setTimeout(() => resolve(null), deadline - Date.now()); }),
    ]);
    if (!active()) return 'expired';
    if (!result) return 'unavailable';
    if ('keyRequired' in result) return 'keyRequired';
    if (typeof result.lid !== 'string' || !waUsernameLid.test(result.lid) ||
        normalizeWaUsername(result.username) !== username) return 'conflict';
    const saved = await input.persist(result.lid, username, active);
    if (!active()) return 'expired';
    return saved === false ? 'conflict' : 'confirmed';
  } catch {
    // Provider and storage errors can contain private addresses or usernames.
    return 'unavailable';
  } finally { clearTimeout(timeout); }
}
