/** Isolated PostgreSQL fixtures. No HTTP server, provider credentials or WhatsApp traffic. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import type { McpCtx } from '../src/modules/mcp-wa.ts';

const database = new URL(process.env.DATABASE_URL ?? 'postgres://invalid');
if (!['127.0.0.1', 'localhost'].includes(database.hostname) || database.pathname !== '/mcp_attachments_test') {
  throw new Error('WhatsApp MCP group tests require isolated local mcp_attachments_test');
}

const userId = randomUUID(), tokenId = randomUUID(), accountId = randomUUID();
const ctx: McpCtx = { userId, tokenId, scopes: null, waAccountIds: null, clientName: 'Group fixture' };
const otherToken = { ...ctx, tokenId: randomUUID() };
const modern = '120363111111111111@g.us', legacy = '573008887777-1500000000@g.us';
const extra = '120363222222222222@g.us', direct = '573001234567@s.whatsapp.net';
const locks = ['888811110001@lid', '888811110002@lid'];
const hash = (jid: string) => createHash('sha256').update([tokenId, accountId, jid].join('|')).digest('hex');
const grant = { userId, tokenId, accountId, groups: [modern, legacy].map(hash), locks: locks.map(hash) };
const previousFile = process.env.MCP_WA_GROUP_READ_FILE;
let directory: string, file: string;
let handleRpc: typeof import('../src/modules/mcp.ts').handleRpc;
let sequence = 0;

async function writeGrant(value: unknown = grant) {
  await writeFile(file, JSON.stringify(value), { mode: 0o600 });
}

beforeAll(async () => {
  await import('../src/http.ts');
  ({ handleRpc } = await import('../src/modules/mcp.ts'));
  directory = await mkdtemp(join(tmpdir(), 'mcp-groups-'));
  file = join(directory, 'grant.json');
  await writeGrant();
  process.env.MCP_WA_GROUP_READ_FILE = file;
  await pool.query('INSERT INTO users(id,email,name) VALUES($1,$2,$3)', [userId, userId + '@example.test', 'Fixture']);
  for (const token of [ctx, otherToken]) {
    await pool.query(`INSERT INTO mcp_tokens(id,user_id,name,token_hash,token_hint,scopes,wa_account_ids)
      VALUES($1,$2,$3,$4,'fixture',NULL,NULL)`, [token.tokenId, userId, token.clientName, randomBytes(32)]);
  }
  await pool.query(`INSERT INTO wa_accounts(id,user_id,label,kind,status,connected_at,integrations_enabled,send_enabled,
    privacy_synced_at,privacy_hydrated_at,lease_owner,lease_until)
    VALUES($1,$2,'Personal','personal','connected',now()-interval '1 hour',true,true,now(),now(),'fixture',now()+interval '1 hour')`,
  [accountId, userId]);
  await pool.query(`INSERT INTO wa_chats(account_id,jid,wa_locked,privacy_only,wa_lock_revision)
    SELECT $1, lid, true, true, 1 FROM unnest($2::text[]) lid`, [accountId, locks]);
  for (const [jid, name] of [[modern, 'Grupo Norte'], [legacy, 'Grupo Sur'], [extra, 'SECRET_EXTRA'], [direct, 'SECRET_DM']] as const) {
    await pool.query(`INSERT INTO wa_chats(account_id,jid,name,is_group,wa_locked,unread,last_message_at,last_preview,
      participants,description,members)
      VALUES($1,$2,$3,$4,false,3,'2026-10-01T00:00:01.123456Z','SECRET_AUTHOR: SECRET_PREVIEW',5,
        'SECRET_DESCRIPTION','[{"jid":"SECRET_MEMBER@lid","pn":"573001234567@s.whatsapp.net"}]')`,
    [accountId, jid, name, jid !== direct]);
    await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,author_jid,author_name,reactions)
      SELECT $1,$2,'fixture-'||n,'text',$3::text || ' mensaje ' || n || ' @573001234567, +57 300 123 4567 o 3017654321',
        '2026-10-01T00:00:01Z'::timestamptz + (n/2)*interval '1 microsecond',$4,'SECRET_AUTHOR',
        '{"SECRET_REACTION":{"name":"SECRET_MEMBER"}}'::jsonb FROM generate_series(1,5) n`,
    [accountId, jid, name, direct]);
  }
  await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,media_state,media_info,transcript)
    VALUES($1,$2,'a','audio','SECRET_AUDIO',now(),'ready','{"kind":"voice"}',NULL),
          ($1,$2,'b','audio','SECRET_AUDIO',now(),'ready','{"kind":"voice"}','{"status":"done","text":"SECRET_TRANSCRIPT"}'),
          ($1,$2,'c','contact','SECRET_CONTACT',now(),NULL,NULL,NULL),
          ($1,$2,'d','document','SECRET_DOCUMENT',now(),NULL,NULL,NULL)`, [accountId, modern]);
});

afterAll(async () => {
  if (previousFile === undefined) delete process.env.MCP_WA_GROUP_READ_FILE;
  else process.env.MCP_WA_GROUP_READ_FILE = previousFile;
  if (directory) await rm(directory, { recursive: true, force: true });
  await pool.query("DELETE FROM jobs WHERE kind='wa.transcribe' AND payload->>'accountId'=$1", [accountId]);
  await pool.query('DELETE FROM users WHERE id=$1', [userId]);
  await pool.end();
});

const secrets = /SECRET_|fixture-[1-5]|@g\.us|@lid|@s\.whatsapp\.net|573008887777|300\s*123\s*4567|3017654321/;
async function rpc(name: string, args: object = {}, token = ctx) {
  const response = await handleRpc(token, {
    jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args },
  }) as any;
  expect(response.error).toBeUndefined();
  const result = response.result;
  expect(result.structuredContent?.error?.code).not.toBe('internal');
  // Check the complete MCP envelope, including additional content blocks and reversible cursors.
  // find_whatsapp_chat echoes its exact input even for an empty result.
  if (name === 'find_whatsapp_chat') {
    const empty = { phone: '+573001234567', chats: [] };
    expect(result.structuredContent).toEqual(empty);
    expect(JSON.parse(result.content[0].text)).toEqual(empty);
  } else expect(JSON.stringify(result)).not.toMatch(secrets);
  for (const match of JSON.stringify(result.structuredContent).matchAll(/[a-zA-Z0-9_-]{18,}/g)) {
    expect(Buffer.from(match[0], 'base64url').toString('utf8')).not.toMatch(secrets);
  }
  return result;
}
async function ok(name: string, args: object = {}, token = ctx) {
  const result = await rpc(name, args, token);
  expect(result.isError, JSON.stringify(result.structuredContent?.error)).not.toBe(true);
  return result.structuredContent;
}
async function denied(name: string, args: object, token = ctx) {
  const result = await rpc(name, args, token);
  expect(result.isError).toBe(true);
  expect(result.structuredContent.error.code).toBeTruthy();
}
const list = (args: object = {}, token = ctx) => ok('list_whatsapp_chats', { groups: true, ...args }, token);
async function reference(name = 'Grupo Norte') {
  const page = await list({ query: name });
  expect(page.chats).toHaveLength(1);
  const chat: string = page.chats[0].chat;
  expect(chat).toBeTruthy();
  return chat;
}

describe('MCP read-only group exception for unresolved private aliases', () => {
  it('keeps the entire account closed outside this token and the two authorized groups', async () => {
    const state = await pool.query('SELECT wa_account_visible($1) AS account, wa_chat_visible($1,$2) AS chat', [accountId, modern]);
    expect(state.rows[0]).toEqual({ account: false, chat: false });
    const { numbers } = await ok('list_whatsapp_numbers');
    expect(numbers).toEqual([expect.objectContaining({
      account: accountId, connected: true, privacyReady: false, canSend: false, groupReadOnly: true,
    })]);
    expect((await ok('list_whatsapp_numbers', {}, otherToken)).numbers[0].groupReadOnly).not.toBe(true);
    expect((await list({}, otherToken)).chats).toEqual([]);
    expect((await list({ groups: false })).chats).toEqual([]);
    expect((await ok('list_whatsapp_chats')).chats).toHaveLength(2);
    const first = await list({ limit: 1, include_preview: true });
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    const second = await list({ limit: 1, include_preview: true, cursor: first.nextCursor });
    expect(second.hasMore).toBe(false);
    const rows = [...first.chats, ...second.chats];
    expect(rows.map(r => r.name).sort()).toEqual(['Grupo Norte', 'Grupo Sur']);
    for (const row of rows) {
      expect(row).toMatchObject({ isGroup: true, canReply: false, groupReadOnly: true });
      for (const key of ['preview', 'participants', 'members', 'phone']) expect(row).not.toHaveProperty(key);
      expect(row.chat).not.toMatch(/@|573008887777/);
    }
  });

  it('paginates both group types with timestamp ties, masking authors, mentions, phones and non-text data', async () => {
    for (const name of ['Grupo Norte', 'Grupo Sur']) {
      const chat = await reference(name);
      const full = await ok('read_whatsapp', { chat, limit: 20 });
      expect(full.chat).toMatchObject({ groupReadOnly: true, canReply: false });
      expect(full.chat).not.toHaveProperty('participants');
      for (const message of full.messages) {
        for (const key of ['senderPhone', 'senderPushName', 'authorJid', 'authorName', 'reactions', 'transcript', 'mediaInfo']) {
          expect(message).not.toHaveProperty(key);
        }
      }
      const texts: string[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < 4; i++) {
        const page = await ok('read_whatsapp', { chat, limit: 2, ...(cursor ? { cursor } : { since: '2026-09-30T00:00:00Z', kinds: ['text'] }) });
        expect(page.messages.length).toBeLessThanOrEqual(2);
        texts.push(...page.messages.map((m: any) => m.text));
        if (!page.hasMore) break;
        cursor = page.nextCursor;
        expect(cursor).toBeTruthy();
      }
      // Equal timestamps are sorted by the opaque ID, not the provider ID.
      expect(texts).toEqual(full.messages.filter((m: any) => m.kind === 'text').map((m: any) => m.text));
      expect([...texts].sort()).toEqual([1, 2, 3, 4, 5].map(n => expect.stringContaining(name + ' mensaje ' + n)));
    }
    const { rows } = await pool.query(`SELECT
      (SELECT count(*)::int FROM jobs WHERE kind='wa.transcribe' AND payload->>'accountId'=$1::text) AS jobs,
      (SELECT unread FROM wa_chats WHERE account_id=$1::uuid AND jid=$2) AS unread,
      (SELECT transcript FROM wa_messages WHERE account_id=$1::uuid AND chat_jid=$2 AND id='a') AS transcript`, [accountId, modern]);
    expect(rows[0]).toEqual({ jobs: 0, unread: 3, transcript: null });
  });

  it('does not extend the grant to raw references, phone, other tokens, other groups, or other tools', async () => {
    const chat = await reference();
    const first = await ok('read_whatsapp', { chat, limit: 1 });
    expect(first.nextCursor).toBeTruthy();
    await denied('read_whatsapp', { chat, cursor: first.nextCursor }, otherToken);
    await denied('read_whatsapp', { chat: await reference('Grupo Sur'), cursor: first.nextCursor });
    await denied('read_whatsapp', { chat, account: randomUUID() });
    await denied('read_whatsapp', { phone: '+573001234567', account: accountId });
    for (const jid of [modern, legacy, direct, extra, ...locks]) {
      await denied('read_whatsapp', { chat: accountId + '|' + jid });
    }
    for (const ref of [chat, accountId + '|' + modern]) {
      await denied('get_whatsapp_group', { chat: ref });
      await denied('set_whatsapp_reading', { chat: ref, on: true });
      await denied('create_whatsapp_draft', { chat: ref, text: 'Fixture only' });
    }
    expect((await ok('search_whatsapp', { query: 'mensaje' })).results).toEqual([]);
    expect((await ok('find_whatsapp_chat', { phone: '573001234567' })).chats).toEqual([]);
    expect((await ok('find_client_channels', { client: 'Grupo Norte' })).whatsapp).toEqual([]);
    expect((await ok('list_whatsapp_drafts')).drafts).toEqual([]);
    expect((await pool.query('SELECT id FROM wa_outbox WHERE account_id=$1', [accountId])).rows).toEqual([]);
  });

  it('rechecks session ownership, sharing, privacy synchronization and the exact pending locks on each page', async () => {
    const chat = await reference();
    const { nextCursor } = await ok('read_whatsapp', { chat, limit: 1 });
    expect(nextCursor).toBeTruthy();
    const closed = async () => {
      expect((await list({ query: 'Grupo Norte' })).chats).toEqual([]);
      await denied('read_whatsapp', { chat, cursor: nextCursor });
    };
    for (const [set, restore] of [
      ['integrations_enabled=false', 'integrations_enabled=true'],
      ["lease_until=now()-interval '1 second'", "lease_until=now()+interval '1 hour'"],
      ['privacy_synced_at=NULL', 'privacy_synced_at=now()'],
      ['privacy_hydrated_at=NULL', 'privacy_hydrated_at=now()'],
      ["connected_at=now()+interval '1 hour'", "connected_at=now()-interval '1 hour'"],
      ['privacy_quarantined_at=now()', 'privacy_quarantined_at=NULL'],
      ["status='reconnecting'", "status='connected'"],
    ]) {
      await pool.query('UPDATE wa_accounts SET ' + set + ' WHERE id=$1', [accountId]);
      try { await closed(); }
      finally { await pool.query('UPDATE wa_accounts SET ' + restore + ' WHERE id=$1', [accountId]); }
    }
    for (const column of ['hidden', 'privacy_only', 'wa_locked']) {
      await pool.query('UPDATE wa_chats SET ' + column + '=true WHERE account_id=$1 AND jid=$2', [accountId, modern]);
      try { await closed(); }
      finally { await pool.query('UPDATE wa_chats SET ' + column + '=false WHERE account_id=$1 AND jid=$2', [accountId, modern]); }
    }
    await pool.query("UPDATE wa_chats SET jid='888811119999@lid' WHERE account_id=$1 AND jid=$2", [accountId, locks[0]]);
    try { await closed(); }
    finally { await pool.query("UPDATE wa_chats SET jid=$2 WHERE account_id=$1 AND jid='888811119999@lid'", [accountId, locks[0]]); }
    expect((await ok('read_whatsapp', { chat, cursor: nextCursor })).messages.length).toBeGreaterThan(0);
  });

  it('excludes aliases, malformed groups and newly shared chats, while another account keeps its normal view', async () => {
    const chat = await reference();
    const business = randomUUID();
    await pool.query(`INSERT INTO wa_accounts(id,user_id,label,kind,status,connected_at,integrations_enabled,send_enabled,
      privacy_synced_at,privacy_hydrated_at,lease_owner,lease_until)
      VALUES($1,$2,'Business','business','connected',now(),true,true,now(),now(),'fixture',now()+interval '1 hour')`,
    [business, userId]);
    try {
      await pool.query(`INSERT INTO wa_chats(account_id,jid,name,is_group,last_preview)
        VALUES ($1,'12036399999999@g.us','Business',true,'normal preview')`, [business]);
      const mixed = await handleRpc(ctx, { jsonrpc: '2.0', id: ++sequence, method: 'tools/call',
        params: { name: 'list_whatsapp_chats', arguments: { groups: true, include_preview: true } } }) as any;
      const chats = mixed.result.structuredContent.chats;
      expect(chats).toHaveLength(3);
      expect(chats.find((c: any) => c.accountKind === 'business')).toMatchObject({ canReply: true, preview: 'normal preview' });
      expect(chats.filter((c: any) => c.groupReadOnly && !('preview' in c))).toHaveLength(2);
    } finally { await pool.query('DELETE FROM wa_accounts WHERE id=$1', [business]); }
    await pool.query('UPDATE wa_chats SET is_group=false WHERE account_id=$1 AND jid=$2', [accountId, modern]);
    try { await denied('read_whatsapp', { chat }); }
    finally { await pool.query('UPDATE wa_chats SET is_group=true WHERE account_id=$1 AND jid=$2', [accountId, modern]); }
    await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES($1,$2,$3)', [accountId, modern, direct]);
    try { await denied('read_whatsapp', { chat }); }
    finally { await pool.query('DELETE FROM wa_jid_alias WHERE account_id=$1 AND lid=$2', [accountId, modern]); }
    await writeGrant({ ...grant, groups: [...grant.groups, hash(direct)] });
    await pool.query('UPDATE wa_chats SET is_group=true WHERE account_id=$1 AND jid=$2', [accountId, direct]);
    try { expect((await list()).chats).toHaveLength(2); }
    finally {
      await pool.query('UPDATE wa_chats SET is_group=false WHERE account_id=$1 AND jid=$2', [accountId, direct]);
      await writeGrant();
    }
  });

  it('honors revocation even with a stale in-memory MCP context and a previously issued cursor', async () => {
    const chat = await reference();
    const { nextCursor } = await ok('read_whatsapp', { chat, limit: 1 });
    for (const set of [
      'revoked_at=now()', "expires_at=now()-interval '1 minute'",
      "scopes=ARRAY['chats:read']", "wa_account_ids='{}'::uuid[]",
    ]) {
      await pool.query('UPDATE mcp_tokens SET ' + set + ' WHERE id=$1', [tokenId]);
      try {
        const page = await rpc('list_whatsapp_chats', { groups: true });
        if (!page.isError) expect(page.structuredContent.chats).toEqual([]);
        await denied('read_whatsapp', { chat, cursor: nextCursor });
      } finally {
        await pool.query('UPDATE mcp_tokens SET revoked_at=NULL,expires_at=NULL,scopes=NULL,wa_account_ids=NULL WHERE id=$1', [tokenId]);
      }
    }
  });

  it('fails closed for a missing grant or modified group and lock allowlists without restarting', async () => {
    const chat = await reference();
    try {
      for (const value of [{ ...grant, groups: [hash(legacy)] }, { ...grant, locks: [hash(direct), hash(locks[1]!)] }, {}]) {
        await writeGrant(value);
        expect((await list({ query: 'Grupo Norte' })).chats).toEqual([]);
        await denied('read_whatsapp', { chat });
      }
      delete process.env.MCP_WA_GROUP_READ_FILE;
      expect((await list()).chats).toEqual([]);
      await denied('read_whatsapp', { chat });
    } finally {
      await writeGrant();
      process.env.MCP_WA_GROUP_READ_FILE = file;
    }
    expect(await reference()).toBe(chat);
  });
});
