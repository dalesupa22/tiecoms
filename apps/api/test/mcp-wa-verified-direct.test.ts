/** Isolated PostgreSQL and synthetic MCP tokens. No bridge, socket or WhatsApp provider. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../src/db.ts';
import type { McpCtx } from '../src/modules/mcp-wa.ts';

const database = new URL(process.env.DATABASE_URL ?? 'postgres://invalid');
if (!['127.0.0.1', 'localhost'].includes(database.hostname) || database.pathname !== '/mcp_attachments_test') {
  throw new Error('Verified WhatsApp direct tests require isolated local mcp_attachments_test');
}

const userId = randomUUID(), accountId = randomUUID(), tokenId = randomUUID();
const ctx: McpCtx = { userId, tokenId, scopes: null, waAccountIds: null, clientName: 'Direct fixture' };
const other = { ...ctx, tokenId: randomUUID() };
const pn = '12025550123@s.whatsapp.net', lid = '888811110003@lid', group = '120363123456789012@g.us';
const locks = ['888811110001@lid', '888811110002@lid'];
const excluded = ['12025550121@s.whatsapp.net', '12025550122@s.whatsapp.net'];
const conflicting = '888811110004@lid';
const digest = (value: string) => createHash('sha256').update([tokenId, accountId, value].join('|')).digest('hex');
const groupGrant = { userId, tokenId, accountId, locks: locks.map(digest), groups: [digest(group)] };
const grant = { ...groupGrant, generation: randomUUID(), excludedPhones: excluded.map(digest), pairs: [digest([pn, lid, 0].join('|'))] };
const roster = JSON.stringify([{ jid: lid, pn }]);
const previous = { MCP_WA_GROUP_READ_FILE: process.env.MCP_WA_GROUP_READ_FILE, MCP_WA_DIRECT_FILE: process.env.MCP_WA_DIRECT_FILE };
let directory: string, file: string, sequence = 0;
let handleRpc: typeof import('../src/modules/mcp.ts').handleRpc;
const writeGrant = (value: unknown = grant) => writeFile(file, JSON.stringify(value), { mode: 0o600 });

beforeAll(async () => {
  await import('../src/http.ts');
  ({ handleRpc } = await import('../src/modules/mcp.ts'));
  directory = await mkdtemp(join(tmpdir(), 'mcp-direct-'));
  file = join(directory, 'direct.json');
  process.env.MCP_WA_GROUP_READ_FILE = join(directory, 'groups.json');
  process.env.MCP_WA_DIRECT_FILE = file;
  await writeFile(process.env.MCP_WA_GROUP_READ_FILE, JSON.stringify(groupGrant), { mode: 0o600 });
  await writeGrant();
  await pool.query('INSERT INTO users(id,email,name) VALUES($1,$2,$3)', [userId, userId + '@example.test', 'Fixture']);
  for (const t of [ctx, other]) {
    await pool.query(`INSERT INTO mcp_tokens(id,user_id,name,token_hash,token_hint,scopes,wa_account_ids)
      VALUES($1,$2,$3,$4,'fixture',NULL,NULL)`, [t.tokenId, userId, t.clientName, randomBytes(32)]);
  }
  await pool.query(`INSERT INTO wa_accounts(id,user_id,label,kind,status,connected_at,integrations_enabled,send_enabled,
    privacy_synced_at,privacy_hydrated_at,lease_owner,lease_until)
    VALUES($1,$2,'Personal','personal','connected',now()-interval '1 hour',true,true,now(),now(),'fixture',now()+interval '1 hour')`,
  [accountId, userId]);
  await pool.query(`INSERT INTO wa_chats(account_id,jid,wa_locked,privacy_only,wa_lock_revision)
    SELECT $1, id, true, true, 1 FROM unnest($2::text[]) AS x(id)`, [accountId, locks]);
  await pool.query(`INSERT INTO wa_chats(account_id,jid,name,is_group,wa_locked,privacy_only,wa_lock_revision,unread,
    last_message_at,last_preview,members,updated_at) VALUES
    ($1,$2,'Clara',false,false,false,0,4,now(),'SECRET_PREVIEW',NULL,now()),
    ($1,$3,NULL,false,false,true,0,0,NULL,NULL,NULL,now()),
    ($1,$4,'Grupo compartido',true,false,false,0,1,now(),NULL,$5::jsonb,now())`, [accountId, pn, lid, group, roster]);
  await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES($1,$2,$3)', [accountId, lid, pn]);
  await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,author_jid,author_name,from_me)
    SELECT $1,$2,'m-'||n,'text','Texto de prueba '||n,now()-interval '3 minutes'+(n/2)*interval '1 microsecond',
      $3,'SECRET_AUTHOR',false FROM generate_series(1,5) n`, [accountId, pn, lid]);
  await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,author_jid,media_state,media_info,transcript)
    VALUES($1,$2,'voice','audio','SECRET_AUDIO',now(),$3,'ready','{"kind":"voice"}',NULL),
          ($1,$2,'done','audio','SECRET_AUDIO',now(),$3,'ready','{"kind":"voice"}','{"status":"done","text":"SECRET_TRANSCRIPT"}'),
          ($1,$2,'file','document','SECRET_DOCUMENT',now(),$3,NULL,NULL,NULL),
          ($1,$4,'group','text','Texto de grupo',now(),$3,NULL,NULL,NULL),
          ($1,$5,'protected','text','SECRET_PROTECTED',now(),$5,NULL,NULL,NULL)`, [accountId, pn, lid, group, locks[0]]);
});

afterAll(async () => {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  if (directory) await rm(directory, { recursive: true, force: true });
  await pool.query("DELETE FROM jobs WHERE kind='wa.transcribe' AND payload->>'accountId'=$1", [accountId]);
  await pool.query('DELETE FROM users WHERE id=$1', [userId]);
  await pool.end();
});

const secrets = /SECRET_|@g\.us|@lid|@s\.whatsapp\.net|1202555012[12]|88881111000[12]/;
async function rpc(name: string, args: object = {}, token = ctx) {
  const response = await handleRpc(token, {
    jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args },
  }) as any;
  expect(response.error).toBeUndefined();
  const result = response.result;
  expect(result.structuredContent?.error?.code).not.toBe('internal');
  expect(JSON.stringify(result)).not.toMatch(secrets);
  for (const part of JSON.stringify(result.structuredContent).matchAll(/[a-zA-Z0-9_-]{18,}/g)) {
    expect(Buffer.from(part[0], 'base64url').toString('utf8')).not.toMatch(secrets);
  }
  return result;
}
async function ok(name: string, args: object = {}, token = ctx) {
  const r = await rpc(name, args, token);
  expect(r.isError, JSON.stringify(r.structuredContent?.error)).not.toBe(true);
  return r.structuredContent;
}
async function denied(name: string, args: object, token = ctx) {
  const r = await rpc(name, args, token);
  expect(r.isError).toBe(true);
  expect(r.structuredContent.error.code).toBeTruthy();
}
const list = (token = ctx) => ok('list_whatsapp_chats', { groups: false, include_preview: true }, token);
const outbox = async () => (await pool.query('SELECT id,jid,status FROM wa_outbox WHERE account_id=$1', [accountId])).rows;
const reply = (chat: string) => ({ chat, text: 'Respuesta ficticia', idempotency_key: randomUUID() });
async function reference(): Promise<string> {
  const { chats } = await list();
  expect(chats).toHaveLength(1);
  expect(chats[0]).toMatchObject({ verifiedDirect: true, isGroup: false });
  expect(chats[0].chat).toMatch(new RegExp('^' + accountId + '[|]direct_[0-9a-f]{64}$'));
  return chats[0].chat;
}
async function groupStillReadable() {
  const { chats } = await ok('list_whatsapp_chats', { groups: true });
  expect(chats).toEqual([expect.objectContaining({ groupReadOnly: true, canReply: false })]);
  const read = await ok('read_whatsapp', { chat: chats[0].chat });
  expect(read.messages).toEqual([expect.objectContaining({ text: 'Texto de grupo' })]);
}

describe('MCP verified direct text on a quarantined personal WhatsApp account', () => {
  it('reports a single verified direct without enabling normal visibility or changing the group grant', async () => {
    const { numbers } = await ok('list_whatsapp_numbers');
    expect(numbers).toEqual([expect.objectContaining({
      account: accountId, privacyReady: false, canSend: false, groupReadOnly: true, verifiedDirectCount: 1,
    })]);
    const chat = await reference();
    expect((await list()).chats[0]).toMatchObject({ chat, canReply: true });
    await groupStillReadable();
    const { rows } = await pool.query(`SELECT wa_account_visible($1) AS ready, wa_chat_visible($1,$2) AS ordinary,
      wa_chat_visible($1,$3) AS protected, wa_chat_visible($1,$4) AS twin`, [accountId, pn, locks[0], lid]);
    expect(rows[0]).toEqual({ ready: false, ordinary: false, protected: false, twin: false });
  });

  it('returns only text and paginates timestamp ties without exposing media or triggering transcriptions', async () => {
    const chat = await reference();
    const full = await ok('read_whatsapp', { chat });
    expect(full.messages).toHaveLength(5);
    expect(full.messages.every((m: any) => m.kind === 'text')).toBe(true);
    const texts: string[] = [];
    let cursor: string | undefined;
    for (let n = 0; n < 4; n++) {
      const page = await ok('read_whatsapp', { chat, limit: 2, ...(cursor ? { cursor } : { since: '2020-01-01T00:00:00Z' }) });
      texts.push(...page.messages.map((m: any) => m.text));
      if (!page.hasMore) break;
      expect(page.nextCursor).toBeTruthy();
      cursor = page.nextCursor;
    }
    expect(texts).toEqual(full.messages.map((m: any) => m.text));
    expect([...texts].sort()).toEqual([1, 2, 3, 4, 5].map(n => 'Texto de prueba ' + n));
    const { rows } = await pool.query(`SELECT
      (SELECT count(*)::int FROM jobs WHERE kind='wa.transcribe' AND payload->>'accountId'=$1::text) AS jobs,
      (SELECT unread FROM wa_chats WHERE account_id=$1::uuid AND jid=$2) AS unread`, [accountId, pn]);
    expect(rows[0]).toEqual({ jobs: 0, unread: 4 });
  });

  it('queues one opaque outbox item across concurrent retries, never a physical WhatsApp address', async () => {
    const chat = await reference(), args = reply(chat);
    expect(await outbox()).toEqual([]);
    try {
      await denied('send_whatsapp', { chat, text: args.text });
      const [a, b] = await Promise.all([ok('send_whatsapp', args), ok('send_whatsapp', args)]);
      expect(a).toMatchObject({ status: 'queued', chat });
      expect(a.outboxId).toBeTruthy();
      expect(b).toMatchObject({ status: 'queued', outboxId: a.outboxId });
      await denied('send_whatsapp', { ...args, text: 'Otro texto' });
      const claim = { accountId, jid: chat.split('|')[1]!, leaseOwner: 'fixture', body: args.text };
      expect(await outbox()).toEqual([{ id: a.outboxId, jid: claim.jid, status: 'queued' }]);
      // Exercise only the DB check used by the bridge. There is no provider call.
      const { verifiedDestination } = await import('../src/modules/mcp-wa-verified-direct.ts');
      const verify = () => verifiedDestination(a.outboxId, claim);
      await expect(verify()).rejects.toMatchObject({ code: 'not_found' });
      await pool.query("UPDATE wa_outbox SET status='sending',attempts=1,claimed_at=now() WHERE id=$1", [a.outboxId]);
      expect(await verify()).toMatchObject({ pn, lid });
      expect(a.replyHash ?? b.replyHash).toBeUndefined();
      await writeGrant({ ...grant, generation: randomUUID() });
      try { await expect(verify()).rejects.toMatchObject({ code: 'not_found' }); }
      finally { await writeGrant(); }
      await pool.query("UPDATE wa_outbox SET body='Different' WHERE id=$1", [a.outboxId]);
      try { await expect(verifiedDestination(a.outboxId, { ...claim, body: 'Different' })).rejects.toMatchObject({ code: 'not_found' }); }
      finally { await pool.query('UPDATE wa_outbox SET body=$2 WHERE id=$1', [a.outboxId, args.text]); }
      await expect(verifiedDestination(a.outboxId, { ...claim, body: 'Different' })).rejects.toMatchObject({ code: 'not_found' });
      await expect(verifiedDestination(a.outboxId, { ...claim, leaseOwner: 'other' })).rejects.toMatchObject({ code: 'not_found' });
      await pool.query('UPDATE mcp_tokens SET revoked_at=now() WHERE id=$1', [tokenId]);
      try { await expect(verify()).rejects.toMatchObject({ code: 'not_found' }); }
      finally { await pool.query('UPDATE mcp_tokens SET revoked_at=NULL WHERE id=$1', [tokenId]); }
      await pool.query('UPDATE wa_chats SET hidden=true WHERE account_id=$1 AND jid=$2', [accountId, lid]);
      try {
        await expect(verify()).rejects.toMatchObject({ code: 'not_found' });
        await denied('send_whatsapp', args);
      } finally { await pool.query('UPDATE wa_chats SET hidden=false WHERE account_id=$1 AND jid=$2', [accountId, lid]); }
      await pool.query('UPDATE wa_outbox SET attempts=2 WHERE id=$1', [a.outboxId]);
      await expect(verify()).rejects.toMatchObject({ code: 'not_found' });
    } finally {
      await pool.query('DELETE FROM wa_outbox WHERE account_id=$1', [accountId]);
    }
  });

  it('checks the same direct just before the simulated provider and cancels a revoked delivery', async () => {
    const { deliverScheduledWaOutbox } = await import('../src/modules/mcp-scheduled-wa-guard.ts');
    const chat = await reference();
    let calls = 0;
    for (const revoked of [false, true]) {
      const args = reply(chat);
      const receipt = await ok('send_whatsapp', args);
      const id = receipt.outboxId;
      const target = { accountId, jid: chat.split('|')[1]!, leaseOwner: 'fixture', body: args.text };
      await pool.query("UPDATE wa_outbox SET status='sending',attempts=1,claimed_at=now() WHERE id=$1", [id]);
      if (revoked) await pool.query('UPDATE wa_chats SET wa_locked=true WHERE account_id=$1 AND jid=$2', [accountId, pn]);
      try {
        const result = deliverScheduledWaOutbox(id, async destination => {
          calls++;
          expect(destination).toEqual({ lid, pn });
          return { key: { id: 'simulated' } };
        }, undefined, target);
        if (revoked) await expect(result).rejects.toMatchObject({ code: 'not_found' });
        else await expect(result).resolves.toEqual({ key: { id: 'simulated' } });
        expect(calls).toBe(1);
        const { rows } = await pool.query('SELECT status,body,wa_message_id FROM wa_outbox WHERE id=$1', [id]);
        expect(rows[0]).toEqual({ status: revoked ? 'failed' : 'sent', body: '', wa_message_id: revoked ? null : 'simulated' });
      } finally {
        await pool.query('UPDATE wa_chats SET wa_locked=false WHERE account_id=$1 AND jid=$2', [accountId, pn]);
        await pool.query('DELETE FROM wa_outbox WHERE id=$1', [id]);
      }
    }
  }, 10000);

  it('rejects other tokens and raw addresses, name, phone, mismatched account and unrelated tools', async () => {
    const chat = await reference();
    expect((await list(other)).chats).toEqual([]);
    expect((await ok('list_whatsapp_numbers', {}, other)).numbers[0].verifiedDirectCount ?? 0).toBe(0);
    await denied('read_whatsapp', { chat }, other);
    await denied('read_whatsapp', { chat, account: randomUUID() });
    await denied('read_whatsapp', { phone: '+12025550123', account: accountId });
    for (const id of [pn, lid, ...locks, ...excluded]) await denied('read_whatsapp', { chat: accountId + '|' + id });
    await denied('read_whatsapp', { chat: 'Clara' });
    await Promise.all([
      denied('send_whatsapp', reply(chat), other),
      denied('send_whatsapp', reply('Clara')),
      denied('send_whatsapp', reply(accountId + '|' + pn)),
      denied('send_whatsapp', { phone: '+12025550123', account: accountId, text: 'Fixture', idempotency_key: randomUUID() }),
      denied('send_whatsapp', { ...reply(chat), account: randomUUID() }),
    ]);
    await denied('create_whatsapp_draft', { chat, text: 'Fixture' });
    await denied('set_whatsapp_reading', { chat, on: true });
    expect((await ok('search_whatsapp', { query: 'Texto de prueba' })).results).toEqual([]);
    expect((await ok('find_whatsapp_chat', { phone: '+12025550123' })).chats).toEqual([]);
    expect(await outbox()).toEqual([]);
  });

  it('invalidates the reference and cursor when either alias is hidden, locked, ambiguous or changed', async () => {
    const chat = await reference();
    const { nextCursor } = await ok('read_whatsapp', { chat, limit: 1 });
    expect(nextCursor).toBeTruthy();
    const closed = async () => {
      expect((await list()).chats).toEqual([]);
      await denied('read_whatsapp', { chat, cursor: nextCursor });
    };
    for (const id of [pn, lid]) {
      for (const [set, reset] of [['hidden=true', 'hidden=false'], ['wa_locked=true', 'wa_locked=false'],
        ['wa_lock_revision=1', 'wa_lock_revision=0']] as const) {
        await pool.query('UPDATE wa_chats SET ' + set + ' WHERE account_id=$1 AND jid=$2', [accountId, id]);
        try {
          await closed();
          if (id === lid && set === 'hidden=true') await denied('send_whatsapp', reply(chat));
        } finally {
          await pool.query('UPDATE wa_chats SET ' + reset + ' WHERE account_id=$1 AND jid=$2', [accountId, id]);
        }
      }
    }
    await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES($1,$2,$3)', [accountId, conflicting, pn]);
    try {
      await closed();
      await groupStillReadable();
    } finally { await pool.query('DELETE FROM wa_jid_alias WHERE account_id=$1 AND lid=$2', [accountId, conflicting]); }
    expect(await reference()).toBe(chat);
    expect(await outbox()).toEqual([]);
  });

  it('requires current group evidence and an incoming author consistent with the one-to-one alias', async () => {
    const chat = await reference();
    const closed = async () => {
      expect((await list()).chats).toEqual([]);
      await denied('read_whatsapp', { chat });
    };
    const updateRoster = (members: string, stale = false) =>
      pool.query(`UPDATE wa_chats SET members=$3::jsonb,updated_at=CASE WHEN $4 THEN now()-interval '2 hours' ELSE now() END
        WHERE account_id=$1 AND jid=$2`, [accountId, group, members, stale]);
    try {
      await updateRoster(roster, true);
      await closed();
      await updateRoster('[]');
      await closed();
      await updateRoster(JSON.stringify([{ jid: lid, pn }, { jid: conflicting, pn }]));
      await closed();
    } finally { await updateRoster(roster); }
    const authors = (id: string, all: boolean) =>
      pool.query("UPDATE wa_messages SET author_jid=$3 WHERE account_id=$1 AND chat_jid=$2 AND ($4 OR id='m-1')", [accountId, pn, id, all]);
    try {
      await authors(conflicting, false);
      await closed();
      await authors(pn, true);
      await closed();
    } finally { await authors(lid, true); }
    expect(await reference()).toBe(chat);
  });

  it('does not accept a neutral or private phone chat, an unshared account or an expired session', async () => {
    const chat = await reference();
    for (const [change, restore, params] of [
      ['UPDATE wa_chats SET wa_locked=NULL WHERE account_id=$1 AND jid=$2',
        'UPDATE wa_chats SET wa_locked=false WHERE account_id=$1 AND jid=$2', [accountId, pn]],
      ['UPDATE wa_chats SET privacy_only=true WHERE account_id=$1 AND jid=$2',
        'UPDATE wa_chats SET privacy_only=false WHERE account_id=$1 AND jid=$2', [accountId, pn]],
      ['UPDATE wa_accounts SET integrations_enabled=false WHERE id=$1',
        'UPDATE wa_accounts SET integrations_enabled=true WHERE id=$1', [accountId]],
      ["UPDATE wa_accounts SET lease_until=now()-interval '1 second' WHERE id=$1",
        "UPDATE wa_accounts SET lease_until=now()+interval '1 hour' WHERE id=$1", [accountId]],
    ] as const) {
      await pool.query(change, [...params]);
      try {
        expect((await list()).chats).toEqual([]);
        await denied('read_whatsapp', { chat });
      } finally { await pool.query(restore, [...params]); }
    }
    expect(await reference()).toBe(chat);
  });

  it('drops reply permission independently from read permission and rechecks token revocation', async () => {
    const chat = await reference();
    await pool.query('UPDATE wa_accounts SET send_enabled=false WHERE id=$1', [accountId]);
    try {
      expect((await list()).chats[0]).toMatchObject({ chat, canReply: false });
      await denied('send_whatsapp', reply(chat));
    } finally { await pool.query('UPDATE wa_accounts SET send_enabled=true WHERE id=$1', [accountId]); }
    await pool.query("UPDATE mcp_tokens SET scopes=ARRAY['whatsapp:read'] WHERE id=$1", [tokenId]);
    try {
      expect((await list()).chats[0]).toMatchObject({ chat, canReply: false });
      await denied('send_whatsapp', reply(chat));
    } finally { await pool.query('UPDATE mcp_tokens SET scopes=NULL WHERE id=$1', [tokenId]); }
    await pool.query('UPDATE mcp_tokens SET revoked_at=now() WHERE id=$1', [tokenId]);
    try {
      const page = await rpc('list_whatsapp_chats', { groups: false });
      if (!page.isError) expect(page.structuredContent.chats).toEqual([]);
      await denied('read_whatsapp', { chat });
      await denied('send_whatsapp', reply(chat));
    } finally { await pool.query('UPDATE mcp_tokens SET revoked_at=NULL WHERE id=$1', [tokenId]); }
    expect(await outbox()).toEqual([]);
  });

  it('revokes direct access immediately on a grant change, including an excluded PN, without changing groups', async () => {
    const chat = await reference();
    try {
      for (const invalid of [
        { ...grant, excludedPhones: [digest(pn), grant.excludedPhones[1]] },
        { ...grant, pairs: [digest([pn, lid, 1].join('|'))] },
        { ...grant, locks: [grant.locks[0], digest(conflicting)] },
        { ...grant, tokenId: other.tokenId },
      ]) {
        await writeGrant(invalid);
        expect((await list()).chats).toEqual([]);
        await denied('read_whatsapp', { chat });
      }
      delete process.env.MCP_WA_DIRECT_FILE;
      expect((await list()).chats).toEqual([]);
      await denied('read_whatsapp', { chat });
      await denied('send_whatsapp', reply(chat));
      await groupStillReadable();
    } finally {
      await writeGrant();
      process.env.MCP_WA_DIRECT_FILE = file;
    }
    expect(await reference()).toBe(chat);
    expect(await outbox()).toEqual([]);
  });
});

describe('MCP WhatsApp incoming text from an explicitly authorized sender', () => {
  const container = '12025550181@s.whatsapp.net', sender = '888811110081@lid';
  const username = '@fixture_biz';
  const senderDigest = (state = 'clear') => digest(['incoming', container, sender, 0, state].join('|'));
  const inbound = { userId, accountId, tokenId, generation: grant.generation, senders: [senderDigest()] };
  const authorize = (scope: unknown = inbound) => writeFile(file + '.inbound', JSON.stringify(scope), { mode: 0o600 });
  const find = async (query = username, token = ctx) =>
    (await ok('list_whatsapp_chats', { groups: false, query, include_preview: true }, token)).chats;
  const card = async (query = username) => {
    const chats = await find(query);
    expect(chats).toHaveLength(1);
    expect(chats[0]).toMatchObject({ isGroup: false, incomingOnly: true, canReply: false });
    expect(chats[0].chat).toMatch(new RegExp('^' + accountId + '[|]inbound_[0-9a-f]{64}$'));
    expect(chats[0].phone ?? null).toBeNull();
    expect(chats[0].preview ?? null).toBeNull();
    expect(chats[0]).not.toHaveProperty('unread');
    expect(JSON.stringify(chats)).not.toMatch(/12025550181|888811110081/);
    return chats[0].chat as string;
  };
  const closed = async (chat: string) => {
    expect(await find()).toEqual([]);
    await denied('read_whatsapp', { chat });
    await denied('read_whatsapp', { chat: username });
  };
  const change = (sql: string) => pool.query('UPDATE wa_chats SET ' + sql + ' WHERE account_id=$1 AND jid=$2',
    [accountId, container]);

  beforeAll(async () => {
    // No twin chat and no membership in the authorized group. The phone is
    // only a storage key; neither its identity nor its history is shared.
    await pool.query(`INSERT INTO wa_chats(account_id,jid,name,wa_locked,wa_lock_revision,last_preview,last_message_at)
      VALUES ($1,$2,'SECRET_CONTAINER',false,0,'SECRET_PREVIEW',now())`, [accountId, container]);
    await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES ($1,$2,$3)', [accountId, sender, container]);
    await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,author_jid,author_name,from_me)
      VALUES ($1,$2,'incoming-1','text','Mensaje uno',now()-interval '2 minutes',$3,$4,false),
             ($1,$2,'incoming-2','text','Mensaje dos',now()-interval '1 minute',$3,$4,false),
             ($1,$2,'file-in','document','SECRET_ATTACHMENT',now(),$3,$4,false),
             ($1,$2,'own','text','SECRET_OWN',now(),$3,$4,true)`,
    [accountId, container, sender, username]);
    await authorize();
  });

  it('shares the verified account with another authorized client without transferring reply permissions or locators', async () => {
    process.env.MCP_WA_VERIFIED_READ='1';
    try {
      await pool.query('UPDATE wa_chats SET members_verified_at=now() WHERE account_id=$1 AND jid=$2',[accountId,group]);
      const before=await list(ctx);
      const partner=await list(other);
      expect(partner.chats).toHaveLength(2);
      expect(partner.chats.every((c:any)=>!c.canReply)).toBe(true);
      expect(before.chats.some((c:any)=>c.canReply)).toBe(true);
      const card=partner.chats.find((x:any)=>x.incomingOnly);
      expect(card.chat).not.toBe(before.chats.find((x:any)=>x.incomingOnly).chat);
      await denied('read_whatsapp',{chat:card.chat},ctx);
      const page=await ok('read_whatsapp',{chat:card.chat,kinds:['text']},other);
      expect(page.messages).toHaveLength(2);
      expect(page.messages.every((m:any)=>!m.fromMe)).toBe(true);
    } finally {delete process.env.MCP_WA_VERIFIED_READ;}
  });

  it('requires a reference on display name matches and reads only incoming text without exposing the container', async () => {
    const ref = await card();
    expect((await find())[0]).toMatchObject({ nameMatchOnly: true });
    await denied('read_whatsapp', { chat: username });
    {
      const chat = ref;
      const read = await ok('read_whatsapp', { chat });
      expect(read.chat).toMatchObject({ chat: ref, canReply: false, incomingOnly: true });
      expect(read.messages.map((m: any) => [m.fromMe, m.kind, m.text])).toEqual([
        [false, 'text', 'Mensaje uno'], [false, 'text', 'Mensaje dos'],
      ]);
      expect(JSON.stringify(read)).not.toMatch(/12025550181|888811110081/);
    }
    expect(await find('12025550181')).toEqual([]);
    expect(await find(username, other)).toEqual([]);
    await denied('read_whatsapp', { chat: ref }, other);
    await denied('read_whatsapp', { chat: username }, other);
    await denied('read_whatsapp', { chat: ref, account: randomUUID() });
    for (const raw of [container, sender]) await denied('read_whatsapp', { chat: accountId + '|' + raw });
    await denied('read_whatsapp', { phone: '+12025550181', account: accountId });
    expect((await ok('search_whatsapp', { query: 'Mensaje uno' })).results).toEqual([]);
    await groupStillReadable();
  });

  it('never turns an incoming sender into a destination or draft', async () => {
    const ref = await card();
    for (const chat of [username, ref]) {
      await denied('send_whatsapp', reply(chat));
      await denied('create_whatsapp_draft', { chat, text: 'No debe encolarse' });
    }
    expect(await outbox()).toEqual([]);
    expect((await pool.query('SELECT 1 FROM wa_drafts WHERE account_id=$1', [accountId])).rowCount).toBe(0);
  });

  it('finds a username stored on the actual LID, independently of a display name', async () => {
    const ref = await card();
    await pool.query(`INSERT INTO wa_contacts(account_id,jid,username) VALUES($1,$2,'real_handle')`, [accountId, sender]);
    try {
      expect(await card('@real_handle')).toBe(ref);
      const read = await ok('read_whatsapp', { chat: '@real_handle' });
      expect(read.chat.chat).toBe(ref);
      expect(await find('@realXhandle')).toEqual([]);
      await denied('send_whatsapp', reply('@real_handle'));
      await denied('create_whatsapp_draft', { chat: '@real_handle', text: 'No enviar' });
      await pool.query('UPDATE wa_contacts SET username=NULL,username_observed=true WHERE account_id=$1 AND jid=$2',[accountId,sender]);
      expect(await find()).toEqual([]);
      await denied('read_whatsapp',{chat:'@real_handle'});
      expect(read.messages.map((m: any) => m.text)).toEqual(['Mensaje uno', 'Mensaje dos']);
    } finally { await pool.query('DELETE FROM wa_contacts WHERE account_id=$1 AND jid=$2', [accountId, sender]); }
  });

  it('requires a separate unset grant for an unknown lock state with revision zero', async () => {
    const ref = await card();
    await change('wa_locked=NULL');
    try {
      await closed(ref);
      await authorize({ ...inbound, senders: [senderDigest('unset')] });
      const unset = await card();
      expect(unset).not.toBe(ref);
      await denied('read_whatsapp', { chat: ref });
      await change('wa_lock_revision=1');
      await closed(unset);
    } finally {
      await change('wa_locked=false, wa_lock_revision=0');
      await authorize();
    }
  });

  it('rechecks locks, hidden status, lock revision and alias ambiguity on each read', async () => {
    const ref = await card();
    for (const set of ['wa_locked=true', 'hidden=true', 'wa_lock_revision=5']) {
      await change(set);
      try { await closed(ref); }
      finally { await change('wa_locked=false, hidden=false, wa_lock_revision=0'); }
    }
    await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES ($1,$2,$3)', [accountId, conflicting, container]);
    try { await closed(ref); }
    finally { await pool.query('DELETE FROM wa_jid_alias WHERE account_id=$1 AND lid=$2', [accountId, conflicting]); }
    expect(await card()).toBe(ref);
    expect(await outbox()).toEqual([]);
  });

  it('invalidates existing references and cursors after revocation or a protected phone exclusion', async () => {
    const ref = await card();
    const { nextCursor } = await ok('read_whatsapp', { chat: ref, limit: 1 });
    expect(nextCursor).toBeTruthy();
    await rm(file + '.inbound');
    try {
      await closed(ref);
      await denied('read_whatsapp', { chat: ref, cursor: nextCursor });
      expect(await reference()).toBeTruthy();
      const generation = randomUUID();
      await authorize({ ...inbound, generation });
      await closed(ref);
      await writeGrant({ ...grant, generation });
      const fresh = await card();
      expect(fresh).not.toBe(ref);
      await denied('read_whatsapp', { chat: ref });
      await denied('read_whatsapp', { chat: fresh, cursor: nextCursor });
      await authorize();
      await writeGrant({ ...grant, excludedPhones: [grant.excludedPhones[0], digest(container)] });
      await closed(ref);
      await groupStillReadable();
    } finally {
      await writeGrant();
      await authorize();
    }
    expect(await card()).toBe(ref);
    expect(await outbox()).toEqual([]);
  });

  it('closes the view if an author is missing, contradictory or the participant becomes protected', async () => {
    const ref = await card();
    const setAuthor = (id: string | null) => pool.query(
      "UPDATE wa_messages SET author_jid=$3 WHERE account_id=$1 AND chat_jid=$2 AND id='incoming-1'",
      [accountId, container, id]);
    for (const id of [null, container, conflicting, locks[0]!]) {
      await setAuthor(id);
      try { await closed(ref); }
      finally { await setAuthor(sender); }
    }
    await pool.query(`INSERT INTO wa_chats(account_id,jid,wa_locked,privacy_only)
      VALUES ($1,$2,true,true)`, [accountId, sender]);
    try { await closed(ref); }
    finally { await pool.query('DELETE FROM wa_chats WHERE account_id=$1 AND jid=$2', [accountId, sender]); }
    expect(await card()).toBe(ref);
    expect(await outbox()).toEqual([]);
  });
});
