import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { type USyncQuery } from 'baileys';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyLockedAliasCandidates, type Candidate } from '../src/modules/wa-alias-recovery.ts';

const a={pn:'12025550150@s.whatsapp.net',lid:'123456789@lid'};
const b={pn:'12025550151@s.whatsapp.net',lid:'123456788@lid'};
const c={pn:'12025550152@s.whatsapp.net',lid:'123456787@lid'};
const accountId=randomUUID(),userId=randomUUID(),owner='test-owner';
const fixture=():Candidate=>({accountId,userId,pairs:[a,b,c],expiresAt:new Date(Date.now()+60_000).toISOString()});
const setup=()=>({candidate:fixture(),accountId,userId,unresolved:new Set([a.lid,b.lid]),alive:()=>true,
  check:vi.fn(async()=>'confirmed' as const),persist:vi.fn(async()=>{})});

describe('bounded exclusion verification',()=>{
  it('skips different owners and inactive windows',async()=>{
    for(const opts of [{accountId:userId},{userId:accountId},{alive:()=>false},
      {candidate:{...fixture(),expiresAt:'invalid'}},{candidate:{...fixture(),expiresAt:new Date(0).toISOString()}}]){
      const f=setup();
      await verifyLockedAliasCandidates({...f,...opts});
      expect(f.check).not.toHaveBeenCalled();
      expect(f.persist).not.toHaveBeenCalled();
    }
  });
  it('never persists a contradictory batch or a result after losing the session',async()=>{
    for(const mismatch of [true,false]){
      const f=setup();
      let active=true;
      const r=await verifyLockedAliasCandidates({...f,alive:()=>active,check:async pn=>{
        if(pn===a.pn) return 'confirmed';
        if(mismatch) return 'mismatch';
        active=false;
        return 'confirmed';
      }});
      expect(r.confirmed).toBe(0);
      expect(f.persist).not.toHaveBeenCalled();
    }
  });
  it('closes timed-out lookups and rejects late proofs',async()=>{
    const f=setup();
    const live:Array<()=>boolean>=[];
    const r=await verifyLockedAliasCandidates({...f,timeoutMs:5,check:async(_pn,_lid,alive)=>{
      live.push(alive);
      return new Promise(resolve=>setTimeout(()=>resolve('confirmed'),30));
    }});
    expect(r).toEqual({checked:2,confirmed:0,unavailable:2,mismatch:0});
    expect(live.some(check=>check())).toBe(false);
    expect(f.persist).not.toHaveBeenCalled();
  });
  it('discards partial results under an indivisible grant',async()=>{
    const f=setup();
    const r=await verifyLockedAliasCandidates({...f,allOrNothing:true,candidate:{...fixture(),pairs:[a,b]},
      check:async pn=>pn===a.pn?'confirmed':'unavailable'});
    expect(r).toEqual({checked:2,confirmed:0,unavailable:1,mismatch:0});
    expect(f.persist).not.toHaveBeenCalled();
  });
});

describe.skipIf(process.env.WA_SYNTHETIC_DB!=='1')('isolated exclusion transaction',()=>{
  let db:typeof import('../src/db.ts'),recover:typeof import('../src/modules/wa-exclusions.ts').recoverExclusions;
  let dir:string,path:string;
  const reply=vi.fn(async(query:USyncQuery)=>{
    const pair=[a,b].find(p=>'+'+p.pn.split('@')[0]===query.users[0]?.phone?.replace(/@c\.us$/,'') || p.pn===query.users[0]?.id);
    if(!pair) throw new Error('unexpected lookup');
    if(query.users[0]?.phone && query.protocols.length===1 && query.protocols[0]?.name==='contact'){
      // Only the first directory response confirms both. The second needs an independent proof.
      const attrs:Record<string,string>=pair===a?{jid:pair.lid,pn_jid:pair.pn}:{jid:pair.pn};
      return query.parseUSyncQueryResult({tag:'iq',attrs:{type:'result',from:'@s.whatsapp.net'},content:[
        {tag:'usync',attrs:{context:'interactive'},content:[{tag:'list',attrs:{},content:[{tag:'user',attrs,
          content:[{tag:'contact',attrs:{type:'in'},content:query.users[0].phone}]}]}]}]});
    }
    const devices={tag:'devices',attrs:{},content:[{tag:'device-list',attrs:{},content:[{tag:'device',attrs:{id:'0'}}]}]};
    return query.parseUSyncQueryResult({tag:'iq',attrs:{type:'result'},content:[
      {tag:'usync',attrs:{},content:[{tag:'list',attrs:{},content:[{tag:'user',attrs:{jid:pair.pn},
        content:[...(query.context==='message'?[devices]:[]),...(query.users[0]?.phone?[{tag:'contact',attrs:{type:'in'}}]:[]),
          {tag:'lid',attrs:{val:pair.lid}}]}]}]}]});
  });
  const invoke=()=>recover({accountId,userId,owner,path,sock:{executeUSyncQuery:reply},alive:()=>true});
  beforeAll(async()=>{
    const url=new URL(process.env.DATABASE_URL!);
    if(url.pathname!=='/synthetic'||url.username!=='synthetic'||!/^\/(private\/)?tmp\/[^/]+\/pg-synth\/socket$/.test(url.searchParams.get('host')??'')) throw new Error('isolated socket required');
    dir=await mkdtemp(tmpdir()+'/test-alias-');path=dir+'/guard';
    await writeFile(path,JSON.stringify(fixture()),{mode:0o600});
    db=await import('../src/db.ts');
    recover=(await import('../src/modules/wa-exclusions.ts')).recoverExclusions;
    await db.pool.query("INSERT INTO users(id,email,name) VALUES($1,$2,'test')",[userId,userId+'@example.com']);
    await db.pool.query(`INSERT INTO wa_accounts(id,user_id,kind,label,status,lease_owner,lease_until,privacy_synced_at,privacy_hydrated_at)
      VALUES($1,$2,'personal','test','connected',$3,now()+interval '1 hour',now(),now())`,[accountId,userId,owner]);
    await db.pool.query(`INSERT INTO wa_chats(account_id,jid,wa_locked,wa_lock_revision)
      VALUES ($1,$2,true,10),($1,$3,true,11),($1,$4,false,12),($1,$5,false,0),($1,$6,false,0)`,
      [accountId,a.lid,b.lid,c.lid,a.pn,c.pn]);
    await db.pool.query(`INSERT INTO wa_messages(account_id,chat_jid,id,body,sent_at)
      VALUES ($1,$2,'one','synthetic',now()),($1,$3,'two','synthetic',now())`,[accountId,a.lid,a.pn]);
  });
  afterAll(async()=>{if(dir) await rm(dir,{force:true,recursive:true});if(db) await db.pool.end();});
  it('rejects a lease takeover and a conflicting newer unlock without network I/O for those pairs',async()=>{
    await expect(recover({accountId,userId,owner:'wrong',path,sock:{executeUSyncQuery:reply},alive:()=>true})).rejects.toThrow();
    await db.pool.query('UPDATE wa_chats SET wa_lock_revision=15 WHERE account_id=$1 AND jid=$2',[accountId,a.pn]);
    reply.mockResolvedValueOnce(undefined);
    expect(await invoke()).toMatchObject({checked:1,confirmed:0});
    expect(reply).toHaveBeenCalledOnce();
    expect(reply.mock.calls[0]![0].users[0]?.phone).toBe('+12025550151');
    await db.pool.query('UPDATE wa_chats SET wa_lock_revision=0 WHERE account_id=$1 AND jid=$2',[accountId,a.pn]);
  });
  it('rejects revocation during the provider call without a partial commit',async()=>{
    const original=reply.getMockImplementation()!;
    reply.mockImplementationOnce(async q=>{
      await writeFile(path,JSON.stringify({...fixture(),expiresAt:new Date(0).toISOString()}));
      return original(q);
    });
    await expect(invoke()).rejects.toThrow();
    expect((await db.pool.query('SELECT 1 FROM wa_jid_alias WHERE account_id=$1',[accountId])).rowCount).toBe(0);
    await writeFile(path,JSON.stringify(fixture()));
  });
  it('requires a fresh distinct grant and allows only one contacts attempt even after an incomplete response',async()=>{
    const query=vi.fn(async()=>({tag:'iq',attrs:{type:'error'}}));
    const sock={executeUSyncQuery:reply,query,authState:{keys:{get:async()=>({})}}};
    const contacts=sock as unknown as NonNullable<Parameters<typeof recover>[0]['contacts']>;
    const attempt=()=>recover({accountId,userId,path,owner,sock,contacts,alive:()=>true});
    reply.mockClear();
    await expect(attempt()).rejects.toThrow();
    await writeFile(path+'.contacts',JSON.stringify(fixture()),{mode:0o600});
    await expect(attempt()).rejects.toThrow();
    await writeFile(path,JSON.stringify({...fixture(),expiresAt:new Date(0).toISOString()}));
    expect(await attempt()).toEqual({verified:false,checked:2,confirmed:0,unavailable:2,mismatch:0});
    expect(await attempt()).toBeNull();
    expect(query).toHaveBeenCalledOnce();
    expect(reply).not.toHaveBeenCalled();
    expect((await db.pool.query('SELECT 1 FROM wa_jid_alias WHERE account_id=$1',[accountId])).rowCount).toBe(0);
    await writeFile(path,JSON.stringify(fixture()));
  });
  it('excludes both variants without merging messages, keeps a normal chat visible and does not repeat lookups',async()=>{
    reply.mockClear();
    const query=vi.fn(async()=>({tag:'iq',attrs:{type:'error'}}));
    const sock={executeUSyncQuery:reply,query,authState:{keys:{get:async()=>({})}}};
    const mapping=sock as unknown as NonNullable<Parameters<typeof recover>[0]['mapping']>;
    const scoped=()=>recover({accountId,userId,owner,path,sock,mapping,alive:()=>true,scoped:true});
    const marker=path+'.verify';
    const grant=(pairs:Candidate['pairs'])=>writeFile(marker,JSON.stringify({...fixture(),pairs}),{mode:0o600});
    await writeFile(path,JSON.stringify({...fixture(),expiresAt:new Date(0).toISOString()}));
    expect(await invoke()).toBeNull();
    await expect(scoped()).rejects.toThrow();
    await grant([a,b,c]);
    await expect(scoped()).rejects.toThrow();
    await grant([a,{...b,pn:c.pn}]);
    await expect(scoped()).rejects.toThrow();
    await grant([a,b]);
    expect(reply).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    expect((await db.pool.query('SELECT wa_account_visible($1) AS ok',[accountId])).rows[0].ok).toBe(false);
    expect(await scoped()).toEqual({checked:2,confirmed:2,unavailable:0,mismatch:0,snapshotVerified:false,snapshotMatches:0,
      issues:{noIdentity:1}});
    expect(await scoped()).toBeNull();
    expect(await invoke()).toBeNull();
    expect(query).toHaveBeenCalledOnce();
    expect(JSON.stringify(query.mock.calls)).toContain('"name":"regular"');
    expect(reply).toHaveBeenCalledTimes(3);
    expect(reply.mock.calls.map(([q])=>q.context)).toEqual(['interactive','interactive','message']);
    expect(reply.mock.calls.map(([q])=>q.users[0])).toEqual([{phone:'+12025550150'},{phone:'+12025550151'},{id:b.pn}]);
    const check=await db.pool.query(`SELECT wa_account_visible($1) AS ok,wa_chat_visible($1,$2) AS ordinary,
      (SELECT count(*) FROM wa_chats WHERE account_id=$1 AND wa_locked AND NOT wa_chat_visible($1,jid)) AS excluded,
      (SELECT count(DISTINCT chat_jid) FROM wa_messages WHERE account_id=$1) AS untouched,
      (SELECT count(*) FROM wa_outbox WHERE account_id=$1) AS sent`,[accountId,c.pn]);
    expect(check.rows[0]).toEqual({ok:true,ordinary:true,excluded:4,untouched:2,sent:0});
  });
});
