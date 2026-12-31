/** Local PostgreSQL only. Identical WhatsApp IDs across owners and accounts are intentional. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pool } from '../src/db.ts';
import * as storage from '../src/storage.ts';
import type { McpCtx } from '../src/modules/mcp-wa.ts';

const database = new URL(process.env.DATABASE_URL ?? 'postgres://invalid');
if (!['127.0.0.1', 'localhost'].includes(database.hostname) || database.pathname !== '/mcp_attachments_test') {
  throw new Error('Multi-account WhatsApp MCP tests require isolated local mcp_attachments_test');
}

const alice = randomUUID(), bob = randomUUID();
const a = randomUUID(), b = randomUUID(), c = randomUUID();
const token = (userId: string, waAccountIds: string[] | null, scopes: string[] | null = null): McpCtx =>
  ({ userId, waAccountIds, scopes, tokenId: randomUUID(), clientName: 'Multi-account fixture' });
const all = token(alice, [a, b]), inherited = token(alice, null), selected = token(alice, [b], ['whatsapp:read']);
const other = token(bob, null), noScope = token(alice, [a, b], ['chats:read']);
const group = '120363111111111111@g.us', legacy = '12025550177-1500000000@g.us';
const lid = '888811110041@lid', pn = '12025550123@s.whatsapp.net', conflict = '888811110042@lid';
const locks = ['888811110001@lid', '888811110002@lid', '888811110003@lid'];
const roster = JSON.stringify([{ jid: lid, pn }]);
const file = Buffer.from('synthetic document bytes');
const objectId = randomUUID();
const objectKey = (id: string) => storage.objectKey(`wa-originals/${id}/${objectId}`);
const info = {
  name: 'informe.xlsx', sizeBytes: file.length, kind: 'file',
  contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  sha256: createHash('sha256').update(file).digest('hex'), width: null, height: null, durationMs: null,
};
const getObject = vi.spyOn(storage, 'getObject').mockResolvedValue({ body: file, contentType: info.contentType });
let handleRpc: typeof import('../src/modules/mcp.ts').handleRpc;
let sequence = 0;

async function seed(id: string, userId: string, label: string, enabled: boolean, pending: number) {
  await pool.query(`INSERT INTO wa_accounts(id,user_id,label,kind,status,connected_at,integrations_enabled,send_enabled,
    privacy_synced_at,privacy_hydrated_at,lease_owner,lease_until)
    VALUES($1,$2,$3,'personal','connected',now()-interval '1 hour',$4,true,now(),now(),'fixture',now()+interval '1 hour')`,
  [id, userId, label, enabled]);
  await pool.query(`INSERT INTO wa_chats(account_id,jid,wa_locked,privacy_only,wa_lock_revision)
    SELECT $1, lid, true, true, 1 FROM unnest($2::text[]) lid`, [id, locks.slice(0, pending)]);
  await pool.query(`INSERT INTO wa_chats(account_id,jid,name,is_group,wa_locked,hidden,members,last_message_at,last_preview,members_verified_at)
    VALUES ($1,$2,'Grupo '||$5::text,true,false,false,$6::jsonb,now(),'SECRET_PREVIEW',now()),
      ($1,$3,'Archivo '||$5::text,true,false,false,NULL,now(),NULL,now()),
      ($1,$4,'Contacto '||$5::text,false,false,false,NULL,now(),'SECRET_PREVIEW',now()),
      ($1,'120363222222222222@g.us','SECRET_HIDDEN',true,false,true,NULL,now(),NULL,now()),
      ($1,'120363333333333333@g.us','SECRET_LOCKED',true,true,false,NULL,now(),NULL,now())`,
  [id, group, legacy, pn, label, roster]);
  await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES ($1,$2,$3)', [id, lid, pn]);
  await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,author_jid,author_name)
    VALUES ($1,$2,'SECRET_FIRST','text','Mensaje '||$5::text,now()-interval '1 minute',$4,'SECRET_AUTHOR'),
      ($1,$2,'SECRET_SECOND','text','Segundo '||$5::text,now(),$4,'SECRET_AUTHOR'),
      ($1,$3,'SECRET_FIRST','text','Directo '||$5::text,now(),$4,'SECRET_AUTHOR'),
      ($1,$6,'SECRET_FIRST','text','SECRET_PROTECTED',now(),$6,NULL)`, [id, group, pn, lid, label, locks[0]]);
  await pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,kind,body,sent_at,media_state,media_envelope,media_info)
    SELECT $1,$2,'SECRET_'||state,'document','SECRET_CAPTION',now(),state,$3,CASE WHEN state='ready' THEN $4::jsonb END
    FROM unnest(ARRAY['pending','ready','failed','restricted']) state`,
  [id, group, randomBytes(32), JSON.stringify({ ...info, key: objectKey(id) })]);
}

beforeAll(async () => {
  vi.stubEnv('MCP_WA_VERIFIED_READ', '1');
  vi.stubEnv('MCP_WA_GROUP_READ_FILE', undefined);
  vi.stubEnv('MCP_WA_DIRECT_FILE', undefined);
  await import('../src/http.ts');
  ({ handleRpc } = await import('../src/modules/mcp.ts'));
  for (const id of [alice, bob]) {
    await pool.query('INSERT INTO users(id,email,name) VALUES($1,$2,$3)', [id, id + '@example.test', 'Fixture']);
  }
  for (const t of [all, inherited, selected, other, noScope]) {
    await pool.query(`INSERT INTO mcp_tokens(id,user_id,name,token_hash,token_hint,scopes,wa_account_ids)
      VALUES($1,$2,$3,$4,'fixture',$5,$6)`, [t.tokenId, t.userId, t.clientName, randomBytes(32), t.scopes, t.waAccountIds]);
  }
  await seed(a, alice, 'Norte', true, 1);
  await seed(b, alice, 'Sur', false, 3);
  await seed(c, bob, 'Este', true, 2);
});

afterAll(async () => {
  vi.unstubAllEnvs();
  getObject.mockRestore();
  await pool.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [[alice, bob]]);
  await pool.end();
});

const secrets = /SECRET_|wa-originals\/|@g\.us|@lid|@s\.whatsapp\.net|12025550177|88881111000[123]/;
async function rpc(ctx: McpCtx, name: string, args: object = {}) {
  const r = await handleRpc(ctx, { jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name, arguments: args } }) as any;
  expect(r.error).toBeUndefined();
  expect(r.result.structuredContent?.error?.code).not.toBe('internal');
  expect(JSON.stringify(r.result)).not.toMatch(secrets);
  for (const match of JSON.stringify(r.result.structuredContent).matchAll(/[a-zA-Z0-9_-]{18,}/g)) {
    expect(Buffer.from(match[0], 'base64url').toString('utf8')).not.toMatch(secrets);
  }
  return r.result;
}
async function ok(ctx: McpCtx, name: string, args: object = {}) {
  const r = await rpc(ctx, name, args);
  expect(r.isError, JSON.stringify(r.structuredContent?.error)).not.toBe(true);
  return r.structuredContent;
}
async function denied(ctx: McpCtx, name: string, args: object = {}) {
  const r = await rpc(ctx, name, args);
  expect(r.isError).toBe(true);
  expect(r.structuredContent.error.code).toBeTruthy();
}
const list = (ctx: McpCtx, args: object = {}) => ok(ctx, 'list_whatsapp_chats', { include_preview: true, ...args });
async function ref(ctx: McpCtx, query: string): Promise<string> {
  const { chats } = await list(ctx, { query });
  expect(chats).toHaveLength(1);
  expect(chats[0].chat).toBeTruthy();
  return chats[0].chat;
}
const download = 'download_whatsapp_attachment';
async function attachment(ctx: McpCtx, name: string) {
  const chat = await ref(ctx, name);
  const { messages } = await ok(ctx, 'read_whatsapp', { chat, kinds: ['document'] });
  const ready = messages.find((m: any) => m.attachment?.status === 'ready');
  expect(ready?.id).toBeTruthy();
  return { chat, message_id: ready.id as string };
}

describe('MCP verified reads across accounts without per-token files', () => {
  it('separates inherited sharing, explicit account selection, owners and read scopes', async () => {
    for (const [ctx, accounts] of [
      [all, [[a, 'Norte'], [b, 'Sur']]], [inherited, [[a, 'Norte']]], [selected, [[b, 'Sur']]], [other, [[c, 'Este']]],
    ] as const) {
      const { numbers } = await ok(ctx, 'list_whatsapp_numbers');
      expect(numbers).toHaveLength(accounts.length);
      for (const [id] of accounts) {
        expect(numbers).toContainEqual(expect.objectContaining({
          account: id, connected: true, privacyReady: false, groupReadOnly: true, verifiedDirectCount: 1, canSend: false,
        }));
      }
      const { chats } = await list(ctx);
      expect(chats.map((r: any) => r.name).sort()).toEqual(accounts.flatMap(([, label]) =>
        ['Archivo ' + label, 'Grupo ' + label, 'Contacto ' + label]).sort());
      for (const entry of chats) {
        expect(entry.canReply).toBe(false);
        if (entry.isGroup) expect(entry.groupReadOnly).toBe(true);
        expect(entry).not.toHaveProperty('preview');
        expect(entry).not.toHaveProperty('participants');
      }
      expect((await list(ctx, { groups: false })).chats).toHaveLength(accounts.length);
      expect((await list(ctx, { groups: true })).chats).toHaveLength(2 * accounts.length);
    }
    const chat = await ref(all, 'Grupo Norte');
    await denied(noScope, 'list_whatsapp_numbers');
    await denied(noScope, 'list_whatsapp_chats');
    await denied(noScope, 'read_whatsapp', { chat });
    await denied(noScope, download, await attachment(all, 'Grupo Norte'));
    const { rows } = await pool.query('SELECT wa_account_visible($1) ready, wa_chat_visible($1,$2) protected', [a, locks[0]]);
    expect(rows[0]).toEqual({ ready: false, protected: false });
  });

  it('keeps references, cursors and message IDs specific to the connection, account and chat', async () => {
    const refs = new Set<string>();
    for (const [ctx, label] of [[all, 'Norte'], [all, 'Sur'], [inherited, 'Norte'], [other, 'Este']] as const) {
      for (const groupChat of [true, false]) {
        const chat = await ref(ctx, (groupChat ? 'Grupo ' : 'Contacto ') + label);
        refs.add(chat);
        const page = await ok(ctx, 'read_whatsapp', { chat, kinds: ['text'] });
        expect(page.chat).toMatchObject({ chat, canReply: false });
        expect(page.messages.map((m: any) => m.text)).toEqual(groupChat
          ? ['Mensaje ' + label, 'Segundo ' + label] : ['Directo ' + label]);
        await denied(ctx, 'send_whatsapp', { chat, text: 'Fixture', idempotency_key: randomUUID() });
        await denied(ctx === all ? inherited : all, 'read_whatsapp', { chat });
      }
    }
    expect(refs.size).toBe(8);
    for (const jid of [group, pn, lid, ...locks]) await denied(all, 'read_whatsapp', { chat: a + '|' + jid });
    const chat = await ref(all, 'Grupo Norte');
    const { nextCursor } = await ok(all, 'read_whatsapp', { chat, kinds: ['text'], limit: 1 });
    expect(nextCursor).toBeTruthy();
    for (const [ctx, label] of [[all, 'Sur'], [inherited, 'Norte'], [other, 'Este']] as const) {
      await denied(ctx, 'read_whatsapp', { chat: await ref(ctx, 'Grupo ' + label), cursor: nextCursor });
    }
    expect((await pool.query('SELECT id FROM wa_outbox WHERE account_id=ANY($1::uuid[])', [[a,b,c]])).rows).toEqual([]);
  });

  it('exposes only eligible document handles and rejects substitutions before object storage', async () => {
    const args = await attachment(all, 'Grupo Norte');
    const { messages } = await ok(all, 'read_whatsapp', { chat: args.chat, kinds: ['document'] });
    expect(messages.map((m: any) => m.attachment?.status).filter(Boolean).sort()).toEqual(['failed','pending','ready']);
    expect(messages.every((m: any) => m.kind === 'document' && !!m.id)).toBe(true);
    getObject.mockClear();
    for (const [ctx, label] of [[all, 'Sur'], [inherited, 'Norte'], [other, 'Este']] as const) {
      const own = await attachment(ctx, 'Grupo ' + label);
      expect(own.message_id).not.toBe(args.message_id);
      await denied(ctx, download, { ...own, message_id: args.message_id });
      if (ctx !== all) await denied(ctx, download, args);
    }
    await denied(all, download, { ...args, chat: await ref(all, 'Archivo Norte') });
    await denied(all, download, { ...args, chat: await ref(all, 'Contacto Norte') });
    await denied(all, download, { ...args, message_id: 'SECRET_ready' });
    expect(getObject).not.toHaveBeenCalled();
    const doc = await ok(all, download, { ...args, format: 'base64' });
    expect(doc.dataBase64).toBe(file.toString('base64'));
    expect(getObject).toHaveBeenCalledWith(objectKey(a));
  });

  it('closes direct reads when member or author evidence becomes stale, conflicting or ambiguous', async () => {
    const chat = await ref(all, 'Contacto Norte');
    const closed = async () => {
      expect((await list(all, { query: 'Contacto Norte' })).chats).toEqual([]);
      await denied(all, 'read_whatsapp', { chat });
      expect(await ref(all, 'Contacto Sur')).toBeTruthy();
    };
    await pool.query('INSERT INTO wa_jid_alias(account_id,lid,pn) VALUES ($1,$2,$3)', [a, conflict, pn]);
    try { await closed(); }
    finally { await pool.query('DELETE FROM wa_jid_alias WHERE account_id=$1 AND lid=$2', [a, conflict]); }
    await pool.query("UPDATE wa_chats SET members_verified_at=now()-interval '2 hours',updated_at=now() WHERE account_id=$1 AND jid=$2", [a, group]);
    try { await closed(); }
    finally { await pool.query('UPDATE wa_chats SET members_verified_at=now() WHERE account_id=$1 AND jid=$2', [a, group]); }
    await pool.query('UPDATE wa_messages SET author_jid=$3 WHERE account_id=$1 AND chat_jid=$2', [a, pn, conflict]);
    try { await closed(); }
    finally { await pool.query('UPDATE wa_messages SET author_jid=$3 WHERE account_id=$1 AND chat_jid=$2', [a, pn, lid]); }
    for (const change of ['wa_locked=NULL', 'wa_locked=true', 'hidden=true']) {
      await pool.query('UPDATE wa_chats SET ' + change + ' WHERE account_id=$1 AND jid=$2', [a, pn]);
      try { await closed(); }
      finally { await pool.query('UPDATE wa_chats SET wa_locked=false,hidden=false WHERE account_id=$1 AND jid=$2', [a, pn]); }
    }
  });

  it('rechecks sharing, lease, privacy, local hiding and locking on every page and download', async () => {
    const args = await attachment(inherited, 'Grupo Norte');
    const { nextCursor } = await ok(inherited, 'read_whatsapp', { chat: args.chat, limit: 1 });
    expect(nextCursor).toBeTruthy();
    const closed = async () => {
      expect((await list(inherited, { query: 'Grupo Norte' })).chats).toEqual([]);
      await denied(inherited, 'read_whatsapp', { chat: args.chat, cursor: nextCursor });
      await denied(inherited, download, args);
    };
    getObject.mockClear();
    for (const [change, restore] of [
      ['integrations_enabled=false', 'integrations_enabled=true'],
      ["lease_until=now()-interval '1 minute'", "lease_until=now()+interval '1 hour'"],
      ["privacy_hydrated_at=now()-interval '2 hours'", 'privacy_hydrated_at=now()'],
      ['privacy_synced_at=NULL', 'privacy_synced_at=now()'],
      ['privacy_quarantined_at=now()', 'privacy_quarantined_at=NULL'],
      ["status='reconnecting'", "status='connected'"],
    ]) {
      await pool.query('UPDATE wa_accounts SET ' + change + ' WHERE id=$1', [a]);
      try { await closed(); }
      finally { await pool.query('UPDATE wa_accounts SET ' + restore + ' WHERE id=$1', [a]); }
    }
    for (const key of ['hidden', 'wa_locked', 'privacy_only']) {
      await pool.query('UPDATE wa_chats SET ' + key + '=true WHERE account_id=$1 AND jid=$2', [a, group]);
      try { await closed(); }
      finally { await pool.query('UPDATE wa_chats SET ' + key + '=false WHERE account_id=$1 AND jid=$2', [a, group]); }
    }
    expect(getObject).not.toHaveBeenCalled();
  });

  it('denies stale contexts after revocation, expiration, loss of scope or removal of allowed accounts', async () => {
    const args = await attachment(inherited, 'Grupo Norte');
    const direct = await ref(inherited, 'Contacto Norte');
    getObject.mockClear();
    for (const change of ['revoked_at=now()', "expires_at=now()-interval '1 minute'", "scopes=ARRAY['chats:read']", "wa_account_ids='{}'::uuid[]"]) {
      await pool.query('UPDATE mcp_tokens SET ' + change + ' WHERE id=$1', [inherited.tokenId]);
      try {
        const page = await rpc(inherited, 'list_whatsapp_chats');
        if (!page.isError) expect(page.structuredContent.chats).toEqual([]);
        await denied(inherited, 'read_whatsapp', { chat: args.chat });
        await denied(inherited, 'read_whatsapp', { chat: direct });
        await denied(inherited, download, args);
        expect(await ref(all, 'Grupo Norte')).toBeTruthy();
      } finally {
        await pool.query('UPDATE mcp_tokens SET revoked_at=NULL,expires_at=NULL,scopes=NULL,wa_account_ids=NULL WHERE id=$1',
          [inherited.tokenId]);
      }
    }
    expect(getObject).not.toHaveBeenCalled();
  });

  it('requests only one explicit source, rechecks its envelope, lease and grant, then publishes the original', async () => {
    const {nextRequestedWaMedia,checkRequestedWaMedia,finishRequestedWaMedia}=await import('../src/modules/mcp-wa-media-access.ts');
    const chat=await ref(all,'Grupo Norte');
    const page=await ok(all,'read_whatsapp',{chat,kinds:['document']});
    const args={chat,message_id:page.messages.find((m:any)=>m.attachment?.status==='pending').id};
    expect((await ok(all,download,args)).status).toBe('pending');
    expect((await ok(all,download,args)).status).toBe('pending');
    const pending=await nextRequestedWaMedia(a,'fixture');
    expect(pending?.id).toBe('SECRET_pending');
    expect(await nextRequestedWaMedia(b,'fixture')).toBeNull();
    expect(await checkRequestedWaMedia(a,pending!,'fixture')).toBe(true);
    expect(await checkRequestedWaMedia(a,{...pending!,media_envelope:randomBytes(32)},'fixture')).toBe(false);
    await expect(checkRequestedWaMedia(a,pending!,'previous-owner')).rejects.toThrow();
    await pool.query('UPDATE mcp_tokens SET revoked_at=now() WHERE id=$1',[all.tokenId]);
    try {
      expect(await finishRequestedWaMedia(a,pending!,null,'fixture')).toBe(false);
      expect(await nextRequestedWaMedia(a,'fixture')).toBeNull();
    } finally {await pool.query('UPDATE mcp_tokens SET revoked_at=NULL WHERE id=$1',[all.tokenId]);}
    expect((await ok(all,download,args)).status).toBe('pending');
    const current=(await nextRequestedWaMedia(a,'fixture'))!;
    expect(await finishRequestedWaMedia(a,current,null,'fixture')).toBe(true);
    await denied(all,download,args);
    expect((await ok(all,download,{...args,retry:true})).status).toBe('pending');
    expect((await ok(all,download,args)).status).toBe('pending');
    const retry=(await nextRequestedWaMedia(a,'fixture'))!;
    expect(await finishRequestedWaMedia(a,retry,{...info,kind:'file',key:objectKey(a)},'fixture')).toBe(true);
    expect(await nextRequestedWaMedia(a,'fixture')).toBeNull();
    expect((await ok(all,download,args)).dataBase64).toBe(file.toString('base64'));
    getObject.mockImplementationOnce(async()=>{
      await pool.query('UPDATE wa_chats SET hidden=true WHERE account_id=$1 AND jid=$2',[a,group]);
      return {body:file,contentType:info.contentType};
    });
    try { await denied(all,download,args); }
    finally { await pool.query('UPDATE wa_chats SET hidden=false WHERE account_id=$1 AND jid=$2',[a,group]); }
  });

  it('supports ordinary ready accounts and respects per-chat visibility on the original', async () => {
    await pool.query('UPDATE wa_chats SET wa_locked=false WHERE account_id=$1 AND privacy_only',[c]);
    try {
      const chat=c+'|'+group;
      const args={chat,message_id:'SECRET_ready'};
      expect((await ok(other,download,args)).dataBase64).toBe(file.toString('base64'));
      await denied(all,download,args);
      await denied(other,download,{...args,message_id:'SECRET_restricted'});
      await pool.query('UPDATE wa_chats SET hidden=true WHERE account_id=$1 AND jid=$2',[c,group]);
      await denied(other,download,args);
    } finally {
      await pool.query('UPDATE wa_chats SET hidden=false WHERE account_id=$1 AND jid=$2',[c,group]);
      await pool.query('UPDATE wa_chats SET wa_locked=true WHERE account_id=$1 AND privacy_only',[c]);
    }
  });

  it('opens an exact partial group by name and serves a locator through the older read tool',async()=>{
    const account = (await ok(inherited,'list_whatsapp_numbers')).numbers[0];
    expect(account).toMatchObject({partialRead:true,privacyReady:false});
    const groupPage=await ok(inherited,'read_whatsapp',{chat:'Grupo Norte',account:'Norte',kinds:['document']});
    const readRef=groupPage.messages.find((m:any)=>m.attachment?.status==='ready').attachment.readRef;
    expect(readRef).toMatch(/^wa-file:/);
    expect((await ok(inherited,'read_whatsapp',{chat:readRef})).dataBase64).toEqual(file.toString('base64'));
    await denied(all,'read_whatsapp',{chat:readRef});
    await denied(other,'read_whatsapp',{chat:readRef});
    await denied(inherited,'read_whatsapp',{chat:'wa-file:invalid'});
  });
});
