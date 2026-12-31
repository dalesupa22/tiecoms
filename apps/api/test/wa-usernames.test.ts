import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeWaUsername, waContactName, waContactUsernames } from '../src/modules/wa-usernames.ts';
import type { Session } from '../src/modules/wa-sync.ts';

const lid = '123456789@lid', other = '234567890@lid', pn = '12025550111@s.whatsapp.net';

describe('WhatsApp username events', () => {
  it('keeps only SDK-valid ASCII usernames, normalized without the leading @', () => {
    expect(normalizeWaUsername('@Demo.Contact_1')).toBe('demo.contact_1');
    expect(normalizeWaUsername('A'.repeat(35))).toBe('a'.repeat(35));
    for (const value of [undefined, null, 1, '', '@@demo', 'ab', '123', 'www.demo', 'demo.com', '.dot',
      'demo.', 'a..b', 'a b', ' Kit', 'Kit', 'café', 'demo@example', 'abc\n', 'a'.repeat(36)]) {
      expect(normalizeWaUsername(value)).toBeNull();
    }
  });

  it('respects the difference between omitted fields, update removals and incomplete snapshots', () => {
    expect(waContactUsernames([{ id: lid }], 'update')).toEqual([]);
    expect(waContactUsernames([{ id: lid, username: undefined }], 'update')).toEqual([[lid, null]]);
    for (const source of ['upsert', 'history'] as const) {
      expect(waContactUsernames([{ id: lid, username: undefined }], source)).toEqual([]);
    }
    expect(waContactUsernames([{ id: lid, username: 'bad username' }], 'update')).toEqual([]);
  });

  it('keeps synthetic directory upserts out of ordinary contact persistence', () => {
    const record = { id: lid, username: 'demo' };
    expect(waContactUsernames([record], 'upsert')).toEqual([]);
    expect(waContactUsernames([record], 'update')).toEqual([[lid, 'demo']]);
    expect(waContactUsernames([record], 'history')).toEqual([[lid, 'demo']]);
    expect(waContactUsernames([{ ...record, name: 'Alice' }], 'upsert')).toEqual([[lid, 'demo']]);
  });

  it('keeps names separate even when the SDK fills a missing name with the username', () => {
    expect(waContactName({ name: 'DEMO', username: '@Demo' })).toBeUndefined();
    expect(waContactName({ name: 'DEMO', username: 'Demo', verifiedName: 'Shop' })).toBe('Shop');
    expect(waContactName({ name: 'Alice', username: 'demo' })).toBe('Alice');
    expect(waContactName({ username: 'demo' })).toBeUndefined();
  });

  it('preserves independent contact IDs and applies only the final mutation on each', () => {
    expect(waContactUsernames([
      { id: lid, username: 'old', phoneNumber: pn }, { id: other, username: 'demo' },
      { id: lid, username: 'Demo' }, { id: lid },
    ], 'update')).toEqual([[lid, 'demo'], [other, 'demo']]);
    expect(waContactUsernames([{ id: pn, username: 'old', lid }, { id: pn, username: undefined }], 'update'))
      .toEqual([[pn, null]]);
    for (const id of ['status@broadcast', '123@g.us', '456@newsletter', '0@lid', '123:4@lid', '1@lid\n', undefined]) {
      expect(waContactUsernames([{ id, lid, phoneNumber: pn, username: 'demo' }], 'update')).toEqual([]);
    }
  });
});

describe.skipIf(process.env.WA_SYNTHETIC_DB !== '1')('isolated WhatsApp contact persistence', () => {
  let db: typeof import('../src/db.ts'), sync: typeof import('../src/modules/wa-sync.ts');
  const s: Session = { id: randomUUID(), userId: randomUUID(), kind: 'personal', leaseOwner: 'synthetic',
    pairPhone: null, sock: null, stopping: false, retries: 0, registered: true, me: null, notifyTimer: null };
  const contact = async (id: string) => (await db.pool.query(
    'SELECT name,username FROM wa_contacts WHERE account_id=$1 AND jid=$2', [s.id, id])).rows[0];
  beforeAll(async () => {
    const url = new URL(process.env.DATABASE_URL!);
    if (url.pathname !== '/synthetic' || url.username !== 'synthetic' ||
        !/^\/(private\/)?tmp\/[^/]+\/pg-synth\/socket$/.test(url.searchParams.get('host') ?? '')) {
      throw new Error('isolated socket required');
    }
    db = await import('../src/db.ts');
    sync = await import('../src/modules/wa-sync.ts');
    await db.pool.query("INSERT INTO users(id,email,name) VALUES($1,$2,'test')", [s.userId, s.userId + '@example.com']);
    await db.pool.query(`INSERT INTO wa_accounts(id,user_id,kind,label,status,lease_owner,lease_until,
      connected_at,privacy_synced_at,privacy_hydrated_at)
      VALUES ($1,$2,'personal','test','connected',$3,now()+interval '1 hour',now(),now(),now())`,
      [s.id, s.userId, s.leaseOwner]);
  });
  afterAll(async () => { if (db) await db.pool.end(); });

  it('preserves the address book, serializes renames and prevents stale history after a removal', async () => {
    await sync.upsertContacts(s, [{ id: lid, name: 'Alice' }, { id: lid, name: 'Alice', username: 'demo' }]);
    await Promise.all(['first', 'second'].map(username => sync.upsertContacts(s, [{ id: lid, username }], 'update')));
    await sync.upsertContacts(s, [{ id: lid, username: 'Old', name: 'Old' }], 'history');
    expect(await contact(lid)).toEqual({ name: 'Alice', username: 'second' });
    await sync.upsertContacts(s, [{ id: lid, username: undefined }], 'update');
    await sync.upsertContacts(s, [{ id: lid, username: 'old' }], 'history');
    expect(await contact(lid)).toEqual({ name: 'Alice', username: null });
  });

  it('rejects expired lookups and conflicts, and never creates a phone mapping or chat', async () => {
    const resolve = (id: string, username: string, active = () => true) =>
      sync.upsertResolvedUsername(s, id, username, active);
    await sync.upsertContacts(s, [{ id: other, username: 'demo' }]);
    expect(await contact(other)).toBeUndefined();
    expect(await resolve(pn, 'demo')).toBe(false);
    expect(await resolve(other, 'demo', () => false)).toBe(false);
    let checks = 0;
    await expect(resolve(other, 'demo', () => ++checks < 3)).rejects.toThrow();
    expect(await contact(other)).toBeUndefined();
    expect(await resolve(other, '@Demo')).toBe(true);
    expect(await resolve(other, 'different')).toBe(false);
    expect(await resolve('456@lid', 'demo')).toBe(false);
    expect(await contact(other)).toEqual({ name: null, username: 'demo' });
    for (const table of ['wa_jid_alias', 'wa_chats']) {
      expect((await db.pool.query(`SELECT 1 FROM ${table} WHERE account_id=$1`, [s.id])).rowCount).toBe(0);
    }
  });
});
