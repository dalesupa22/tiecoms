/** Isolated DB/S3/WA-provider fixtures: proves persistence/ACL, never real WhatsApp or media playback. */
import { randomUUID, createHash,createCipheriv,randomBytes } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
const mock=vi.hoisted(()=>({prompt:'',reply:'fixture reply',respondCalls:0,afterRespond:null as null|(()=>Promise<void>),history:[] as any[],body:Buffer.from('R0lGODlhAwACAPAAAAAAAP///yH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAwACAAACAoRRACH5BAAKAAAALAAAAAADAAIAAAIChFEAOw==','base64')}));
vi.mock('../src/modules/assistant.ts',async(importOriginal)=>({...await importOriginal<any>(),respond:async(_u:any,h:any)=>{mock.respondCalls++;mock.history=h;if(mock.afterRespond) await mock.afterRespond();return {reply:mock.reply,actions:[],suggestions:[]};},completeJson:async(msgs:any)=>{mock.prompt=JSON.stringify(msgs);return JSON.stringify({answer:'Propuesta con calendario del servidor',followUps:['Buscar horarios'],suggestions:[]});}}));
vi.mock('baileys',async(importOriginal)=>({...await importOriginal<any>(),downloadMediaMessage:vi.fn(async()=>Readable.from([mock.body]))}));
const run=randomUUID().slice(0,8);
describe.skipIf(!process.env.DATABASE_URL)('nocturna compatible: API and canonical media',()=>{
  let app:any,db:any,api:any,s3:ChildProcess,fakeMeeting:ChildProcess,fakeUrl:string,a:any,b:any,c:any,d:any,ws:string,cid:string,account:string;
  async function req(method:string,path:string,token?:string,body?:unknown,ip='10.33.44.55'){
    const r=await app.inject({method,url:'/api/v1'+path,payload:body,headers:{...(token?{authorization:'Bearer '+token}:{}),'x-forwarded-for':ip,'x-tiecoms-contract':'2026-09-29.2'}});
    let json:any={};try{json=r.json();}catch{}return {status:r.statusCode,json,bytes:r.rawPayload};
  }
  async function signup(name:string){const r=await req('POST','/auth/signup',undefined,{name,orgName:name+run,email:name.toLowerCase()+run+'@example.com',password:'fixture-password-123',device:{deviceId:randomUUID(),name:'fixture',platform:'web'}},'10.12.0.'+Math.floor(Math.random()*200+1));expect(r.status).toBe(200);return {id:r.json.user.id,token:r.json.accessToken};}
  beforeAll(async()=>{
    const target=new URL(process.env.DATABASE_URL!);if(!['localhost','127.0.0.1'].includes(target.hostname) || target.port!=='55481' || !['/tiecoms_nocturna_20261001','/tiecoms_nocturna_20261001_fresh','/tiecoms_nocturna_wa_privacy_20261002','/tiecoms_nocturna_wa_privacy_20261002_v2'].includes(target.pathname)) throw new Error('Dedicated local nocturna fixture DB required');
    const port=59900+Math.floor(Math.random()*70);s3=spawn(process.execPath,[fileURLToPath(new URL('./fake-s3.mjs',import.meta.url)),String(port)],{stdio:'ignore'});
    const meetPort=59700+Math.floor(Math.random()*70);fakeUrl='http://127.0.0.1:'+meetPort;fakeMeeting=spawn(process.execPath,[fileURLToPath(new URL('./fake-meetings.mjs',import.meta.url)),String(meetPort)],{stdio:'ignore'});
    Object.assign(process.env,{MEETINGS_ENABLED:'true',GOOGLE_CLIENT_ID:'fixture',GOOGLE_CLIENT_SECRET:'fixture',MEETINGS_GOOGLE_API:fakeUrl+'/google/api',FFMPEG_PATH:fileURLToPath(new URL('./fake-ffmpeg.mjs',import.meta.url)),S3_ENDPOINT:'http://127.0.0.1:'+port,S3_BUCKET:'nocturna-fixture',AWS_ACCESS_KEY_ID:'fixture',AWS_SECRET_ACCESS_KEY:'fixture',CALLS_ENABLED:'true',CALLS_PROVIDER:'fake',MIGRATE_ON_START:'false'});
    await new Promise((r)=>setTimeout(r,400));
    db=await import('../src/db.ts');const {migrate}=await import('../src/migrate.ts');await migrate();api=await import('../src/http.ts');app=await api.buildHttp();
    a=await signup('NocturnaA');b=await signup('NocturnaB');c=await signup('NocturnaC');d=await signup('NocturnaD');
    await db.pool.query('UPDATE users SET sleep_on=false WHERE id=ANY($1::uuid[])',[[a.id,b.id,c.id,d.id]]);
    const w=await req('POST','/workspaces',a.token,{name:'nocturna '+run});expect(w.status).toBe(200);cid=w.json.generalConversationId;ws=w.json.id;
    for(const user of [b,c]){await db.pool.query("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES($1,$2,'member') ON CONFLICT DO NOTHING",[ws,user.id]);await db.pool.query("INSERT INTO conversation_memberships(conversation_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",[cid,user.id]);}
    const acc=await req('POST','/whatsapp/accounts',a.token,{label:'fixture '+run,kind:'personal'});expect(acc.status).toBe(200);account=acc.json.id;
    // Provider state is synthetic and explicitly attested by this isolated fixture.
    await db.pool.query(`UPDATE wa_accounts SET privacy_synced_at=now(),lease_owner='fixture',lease_until=now()+interval '1 hour' WHERE id=$1`,[account]);
  });
  afterAll(async()=>{await app?.close();s3?.kill();fakeMeeting?.kill();await db?.pool.end();});

  it('partial preferences merge concurrently and legacy PUT preserves additive keys',async()=>{
    const both=await Promise.all([req('PATCH','/me/personal-preferences',a.token,{issues:{view:'board',grouping:'assignee'}}),req('PATCH','/me/personal-preferences',a.token,{appearance:{mode:'dark'}})]);expect(both.map((r)=>r.status)).toEqual([200,200]);
    let p=(await req('GET','/me/personal-preferences',a.token)).json;expect(p.issues).toEqual({view:'board',grouping:'assignee'});expect(p.appearance.mode).toBe('dark');
    expect((await req('PUT','/me/personal-preferences',a.token,{sections:[],conversations:{}})).status).toBe(200);
    p=(await req('GET','/me/personal-preferences',a.token)).json;expect(p.issues.view).toBe('board');expect(p.appearance.mode).toBe('dark');expect((await req('GET','/me/personal-preferences',b.token)).json.issues).toBeUndefined();
  });
  it('Focus to Available releases associated DND, while independent DND survives and public state stays minimal',async()=>{
    const until=new Date(Date.now()+3_600_000).toISOString();expect((await req('PUT','/me/availability',a.token,{mode:'focus',until})).status).toBe(200);
    let boot=(await req('GET','/bootstrap',a.token)).json;expect(boot.me.dndUntil).toBe(until);expect(boot.me.availability.mode).toBe('focus');
    await req('PUT','/me/availability',a.token,{mode:'available'});boot=(await req('GET','/bootstrap',a.token)).json;expect(boot.me.dndUntil).toBeNull();expect(boot.me.availability).toMatchObject({mode:'available',silent:false});
    await req('PUT','/me/availability',a.token,{mode:'focus',until});const independent=new Date(Date.now()+2*3_600_000).toISOString();await req('PUT','/me/dnd',a.token,{until:independent});
    await req('PUT','/me/availability',a.token,{mode:'busy'});boot=(await req('GET','/bootstrap',b.token)).json;const person=boot.people.find((p:any)=>p.id===a.id);expect(person.availability).toMatchObject({mode:'dnd',silent:true,until:independent});expect(Object.keys(person.availability).sort()).toEqual(['mode','revision','silent','until']);
    expect((await req('PUT','/me/availability',a.token,{mode:'rest'})).status).toBe(400);await req('PUT','/me/dnd',a.token,{until:null});
  });
  it('three assignees survive create, edit, reload and child-task without giving outsider visibility',async()=>{
    const r=await req('POST',`/conversations/${cid}/issues`,a.token,{title:'review group',assigneeIds:[a.id,b.id,c.id],visibility:'all'});expect(r.status).toBe(200);const id=r.json.id;expect(r.json.assigneeIds).toEqual([a.id,b.id,c.id]);
    const edit=await req('PATCH','/issues/'+id,a.token,{assigneeIds:[c.id,b.id,a.id]});expect(edit.status).toBe(200);expect(edit.json.assigneeIds).toEqual([c.id,b.id,a.id]);
    expect((await req('GET','/issues/'+id,b.token)).json.issue.assigneeIds).toEqual([c.id,b.id,a.id]);expect((await req('GET','/issues/'+id,d.token)).status).toBe(404);
    const child=await req('POST',`/issues/${id}/children`,a.token,{title:'review child',assigneeIds:[a.id,b.id,c.id]});expect(child.status).toBe(200);expect(child.json.assigneeIds).toHaveLength(3);
  });
  it('verified credits stay complete for legacy while display/edit preserve the comment and skip automatic link indexing',async()=>{
    const atts=await import('../src/modules/attachments.ts');const attachment=await atts.upload(a.id,cid,{body:mock.body,name:'fixture.gif',type:'image/gif'});
    const credit='GIF: fixture · Fuente: https://commons.wikimedia.org/wiki/File:Fixture.gif';const provenance={version:1,provider:'openverse',title:'fixture',attribution:credit,sourceUrl:'https://commons.wikimedia.org/wiki/File:Fixture.gif'};
    await db.pool.query('UPDATE attachments SET provenance=$2 WHERE id=$1',[attachment.id,JSON.stringify(provenance)]);
    const sent=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'mi comentario',attachmentIds:[attachment.id]});expect(sent.status).toBe(201);expect(sent.json.message.displayBody).toBe('mi comentario');expect(sent.json.message.body).toBe('mi comentario\n\n'+credit);
    const links=await db.pool.query('SELECT * FROM message_links WHERE message_id=$1',[sent.json.message.id]);expect(links.rowCount).toBe(0);
    const edited=await req('PATCH','/messages/'+sent.json.message.id,a.token,{body:'otro comentario'});expect(edited.json.displayBody).toBe('otro comentario');expect(edited.json.body).toContain(credit);
    const legacyFile=await atts.upload(a.id,cid,{body:mock.body,name:'legacy.gif',type:'image/gif'});await db.pool.query('UPDATE attachments SET provenance=$2 WHERE id=$1',[legacyFile.id,JSON.stringify(provenance)]);
    const legacy=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:credit,attachmentIds:[legacyFile.id]});expect(legacy.json.message.displayBody).toBe('');expect((await db.pool.query('SELECT id FROM message_links WHERE message_id=$1',[legacy.json.message.id])).rowCount).toBe(0);
    const preview=(await req('GET','/bootstrap',a.token)).json.conversations.find((x:any)=>x.id===cid);expect(preview.lastMessagePreview).not.toContain('Fuente:');expect(preview.lastHumanPreview.body).toBe('');
  });
  it('directed message load respects granted history and descending unread revisions are authoritative',async()=>{
    const row=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'around target'});const seq=row.json.message.seq;
    const around=await req('GET',`/conversations/${cid}/messages/around?seq=${seq}`,b.token);expect(around.status).toBe(200);expect(around.json.messages.some((m:any)=>m.seq===seq)).toBe(true);
    const read=await req('POST',`/conversations/${cid}/read`,b.token,{seq});const unread=await req('POST',`/conversations/${cid}/unread`,b.token,{seq});expect(unread.json.lastReadSeq).toBe(seq-1);expect(unread.json.readRevision).toBeGreaterThan(read.json.readRevision);
    await db.pool.query('UPDATE conversation_memberships SET history_from_seq=$3 WHERE conversation_id=$1 AND user_id=$2',[cid,c.id,seq]);expect((await req('GET',`/conversations/${cid}/messages/around?seq=${seq}`,c.token)).status).toBe(404);
    expect((await req('GET',`/conversations/${cid}/messages/around?seq=${seq}`,d.token)).status).toBe(404);
  });
  it('own-message automatic reads get private revisions, while unread gaps stay unread',async()=>{
    const last=(await db.pool.query('SELECT last_message_seq FROM conversations WHERE id=$1',[cid])).rows[0].last_message_seq;
    const delayed=await req('POST',`/conversations/${cid}/read`,a.token,{seq:Number(last)});expect(delayed.status).toBe(200);
    const sent=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'own cursor race'});expect(sent.status).toBe(201);
    const seq=sent.json.message.seq;
    const cursor=(await db.pool.query('SELECT last_read_seq,revision FROM read_cursors WHERE conversation_id=$1 AND user_id=$2',[cid,a.id])).rows[0];
    expect(Number(cursor.last_read_seq)).toBe(seq);expect(Number(cursor.revision)).toBeGreaterThan(delayed.json.readRevision);
    const event=(await db.pool.query("SELECT payload FROM outbox WHERE topic='account.event' AND payload->'event'->>'conversationId'=$1 AND payload->'event'->>'type'='read.updated' AND (payload->'event'->>'readRevision')::bigint=$2 AND payload->'userIds' @> $3::jsonb",[cid,cursor.revision,JSON.stringify([a.id])])).rows.at(-1).payload;
    expect(event.userIds).toEqual([a.id]);expect(event.event).toMatchObject({seq,readRevision:Number(cursor.revision)});
    const unread=await req('POST',`/conversations/${cid}/unread`,a.token,{seq});expect(unread.status).toBe(200);
    await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'own message with unread gap'});
    const behind=(await db.pool.query('SELECT last_read_seq,revision FROM read_cursors WHERE conversation_id=$1 AND user_id=$2',[cid,a.id])).rows[0];
    expect(Number(behind.last_read_seq)).toBe(unread.json.lastReadSeq);expect(Number(behind.revision)).toBe(unread.json.readRevision);
  });
  it('WA pages have stable ties, null-last and signed account/filter scoped cursors beyond old caps',async()=>{
    await db.pool.query(`INSERT INTO wa_chats(account_id,jid,name,is_group,last_message_at,pinned) SELECT $1,'fixture-'||n||'@s.whatsapp.net','fixture'||n,false,CASE WHEN n=1003 THEN NULL ELSE '2026-10-01T12:00:00Z'::timestamptz END,n=1 FROM generate_series(1,1003)n`,[account]);
    const all:string[]=[];let cursor='';for(let i=0;i<5;i++){const r=await req('GET','/whatsapp/chats?limit=300'+(cursor?'&cursor='+encodeURIComponent(cursor):''),a.token);expect(r.status).toBe(200);all.push(...r.json.chats.map((x:any)=>x.jid));cursor=r.json.next;if(!cursor)break;}
    expect(all).toHaveLength(1003);expect(new Set(all).size).toBe(1003);expect(all[0]).toBe('fixture-1@s.whatsapp.net');expect(all.at(-1)).toBe('fixture-1003@s.whatsapp.net');
    const first=await req('GET','/whatsapp/chats?limit=10',a.token);expect((await req('GET','/whatsapp/chats?groups=1&cursor='+encodeURIComponent(first.json.next),a.token)).status).toBe(400);expect((await req('GET','/whatsapp/chats?cursor='+encodeURIComponent(first.json.next),d.token)).status).toBe(400);
  });
  it('three-plus call guests retain unique attendees, one leave preserves others and capacity is atomic',async()=>{
    const calls=await import('../src/modules/calls.ts');
    const start=await req('POST',`/conversations/${cid}/call`,a.token,{kind:'video'});expect(start.status).toBe(200);const callId=start.json.call.id;
    await db.pool.query('INSERT INTO organization_memberships(org_id,user_id) SELECT org_id,$2 FROM organization_memberships WHERE user_id=$1 ON CONFLICT DO NOTHING',[a.id,b.id]);
    expect((await req('POST',`/calls/${callId}/join`,b.token,{})).status).toBe(200);
    const link=await calls.createLink(a.id,callId);const guests=await Promise.all(Array.from({length:12},(_,i)=>calls.guestJoin(link.token,'fixture '+i).then(x=>({ok:true,x}),e=>({ok:false,e}))));
    const good=guests.filter(x=>x.ok) as {ok:true;x:any}[];expect(good).toHaveLength(calls.MAX_GUESTS);expect(guests.filter(x=>!x.ok)).toHaveLength(2);
    expect(new Set(good.map(x=>x.x.attendee.Attendee.AttendeeId)).size).toBe(calls.MAX_GUESTS);expect(new Set(good.map(x=>x.x.attendee.Attendee.ExternalUserId)).size).toBe(calls.MAX_GUESTS);
    for(let i=0;i<40;i++){const g=good[i%good.length]!.x;expect((await req('POST',`/call-guests/${g.guestId}/heartbeat`,undefined,{secret:g.secret},'10.99.22.33')).status).toBe(200);}
    const leave=good[0]!.x;await calls.guestLeave(leave.guestId,leave.secret);const state=await calls.guestHeartbeat(good[1]!.x.guestId,good[1]!.x.secret);expect(state.guests).toHaveLength(calls.MAX_GUESTS-1);expect(state.activeUserIds.sort()).toEqual([a.id,b.id].sort());
    for(const g of good.slice(1)) await calls.guestLeave(g.x.guestId,g.x.secret);
  });
  it('availability deadlines fan out once, revise authoritatively, and do not repeatedly publish',async()=>{
    await req('PUT','/me/availability',a.token,{mode:'focus',until:new Date(Date.now()+60_000).toISOString()});
    await db.pool.query("UPDATE users SET availability_until=now()-interval '1 second',dnd_until=now()-interval '1 second' WHERE id=$1",[a.id]);
    const prefs=await import('../src/modules/prefs.ts');const n=await prefs.expireAvailability();expect(n).toBeGreaterThan(0);const boot=(await req('GET','/bootstrap',a.token)).json;expect(boot.me.availability.mode).toBeNull();expect(boot.me.availability.silent).toBe(false);expect(boot.me.dndUntil).toBeNull();expect(await prefs.expireAvailability()).toBe(0);
  });
  it('WA media picks the newest two visible messages, including two in one chat, and preserves retries', async () => {
    const { sealWa } = await import('../src/modules/wa-sync.ts');
    const { downloadPendingWaMedia } = await import('../src/modules/wa-media-bridge.ts');
    const { retryWaMedia } = await import('../src/modules/wa-media.ts');
    const downloaded = vi.mocked((await import('baileys')).downloadMediaMessage);
    downloaded.mockClear();
    const acc = randomUUID(), other = randomUUID(), owner = 'media-test';
    const poll = (lease = owner) => downloadPendingWaMedia(acc, {updateMediaMessage: vi.fn()} as any, () => true, lease);
    await db.pool.query(`INSERT INTO wa_accounts (id,user_id,label,kind,lease_owner,lease_until,privacy_synced_at)
      VALUES ($1,$2,'batch','personal',$3,now()+interval '1 hour',NULL),
             ($4,$5,'other','personal',$3,now()+interval '1 hour',now())`, [acc,a.id,owner,other,b.id]);
    await db.pool.query(`INSERT INTO wa_chats (account_id,jid,wa_locked,privacy_only) VALUES
      ($1,'a@g.us',false,false),($1,'b@g.us',false,false),($1,'locked@g.us',true,false),
      ($1,'private@g.us',false,true),($1,'one@lid',true,false),($1,'one@s.whatsapp.net',false,false),
      ($1,'two@lid',false,false),($1,'two@s.whatsapp.net',true,false),($2,'a@g.us',false,false)`, [acc,other]);
    await db.pool.query(`INSERT INTO wa_jid_alias (account_id,lid,pn) VALUES
      ($1,'one@lid','one@s.whatsapp.net'),($1,'two@lid','two@s.whatsapp.net')`, [acc]);
    async function add(id:string, chat:string, time:number, state='pending', accountId=acc) {
      const envelope = sealWa({key:{id,remoteJid:chat},message:{imageMessage:{mimetype:'image/gif'}}});
      await db.pool.query(`INSERT INTO wa_messages (account_id,chat_jid,id,body,sent_at,media_state,media_envelope)
        VALUES ($1,$2,$3,'fixture',to_timestamp($4),$5,$6)`, [accountId,chat,id,time,state,envelope]);
    }
    await add('older','b@g.us',1);
    await add('second','a@g.us',2);
    await add('newest','a@g.us',3);
    await add('retry','a@g.us',4,'failed');
    await add('once','a@g.us',5,'restricted');
    await add('other','a@g.us',6,'pending',other);
    for (const chat of ['missing@g.us','private@g.us','locked@g.us','one@s.whatsapp.net','two@lid']) {
      await add('blocked',chat,7);
    }
    expect(await poll()).toBe(0); // Privacy not yet synchronized.
    await db.pool.query('UPDATE wa_accounts SET privacy_synced_at=now() WHERE id=$1', [acc]);
    await expect(poll('former-owner')).rejects.toThrow();
    expect(downloaded).not.toHaveBeenCalled();
    expect(await poll()).toBe(2);
    expect(downloaded.mock.calls.map(([msg]) => msg.key.id)).toEqual(['newest','second']);
    await retryWaMedia(a.id,acc,'a@g.us','retry');
    expect(await poll()).toBe(2);
    expect(downloaded.mock.calls.map(([msg]) => msg.key.id)).toEqual(['newest','second','retry','older']);
    expect(await poll()).toBe(0);
    const counts = await db.pool.query(`SELECT media_state,count(*)::int AS n FROM wa_messages
      WHERE account_id=$1 GROUP BY media_state ORDER BY media_state`, [acc]);
    expect(counts.rows).toEqual([{media_state:'pending',n:5},{media_state:'ready',n:4},{media_state:'restricted',n:1}]);
    await db.pool.query("UPDATE wa_chats SET wa_locked=false WHERE account_id=$1 AND jid='one@lid'", [acc]);
    expect(await poll()).toBe(1);
    expect(downloaded.mock.calls.at(-1)?.[0].key.remoteJid).toBe('one@s.whatsapp.net');
  });
  it('WA voice shares canonical original bytes with opt-out AI, local AAC rendition, and temporal content stays restricted',async()=>{
    const sync=await import('../src/modules/wa-sync.ts'),media=await import('../src/modules/wa-media-bridge.ts'),voice=await import('../src/modules/voice.ts');const jid='fixture-1@s.whatsapp.net';
    const session:any={id:account,userId:a.id,kind:'personal',me:'fixture@s.whatsapp.net'};
    const source:any={key:{id:'voice-'+run,remoteJid:jid},messageTimestamp:Math.floor(Date.now()/1000),message:{audioMessage:{mimetype:'audio/ogg;codecs=opus',ptt:true,seconds:2,mediaKey:Buffer.alloc(32),url:'https://fixture.invalid/voice'}}};
    const before=mock.body;mock.body=Buffer.from('OggS'+String.fromCharCode(0,0)+'fixture-opus');
    try {await sync.storeMessages(session,[sync.msgRow(session,source)!],false);await media.downloadPendingWaMedia(account,{updateMediaMessage:async(m:any)=>m} as any);
      const r=await req('POST','/whatsapp/share',a.token,{accountId:account,jid,messageId:source.key.id,conversationId:cid,clientMessageId:'voice-copy-'+run});expect(r.status).toBe(201);let at=r.json.emails[0].chagguAttachments[0];expect(at.kind).toBe('voice');expect(at.durationMs).toBe(2000);expect(at.contentType).toBe('audio/ogg');
      const stored=(await db.pool.query('SELECT * FROM attachments WHERE id=$1',[at.id])).rows[0];expect(stored.transcript.aiConsent).toBe(false);await voice.transcribeAttachment(at.id);const updated=(await db.pool.query('SELECT * FROM attachments WHERE id=$1',[at.id])).rows[0];expect(updated.play_type).toBe('audio/mp4');expect(updated.transcript.status).toBe('disabled');
      expect((await req('GET',at.url.replace('/api/v1','')+'?original=1',b.token)).bytes).toEqual(mock.body);
    } finally {mock.body=before;}
    const wrapped:any={...source,key:{...source.key,id:'once-'+run},message:{ephemeralMessage:{message:{imageMessage:{viewOnce:false,mimetype:'image/gif'}}}}};const restricted=sync.msgRow(session,wrapped)!;expect(restricted.mediaState).toBe('restricted');await sync.storeMessages(session,[restricted],false);
    expect((await req('POST','/whatsapp/share',a.token,{accountId:account,jid,messageId:wrapped.key.id,conversationId:cid})).status).toBe(409);
    // Redelivery may legitimately recover the original envelope of a legacy descriptor, without counting unread again.
    await db.pool.query('UPDATE wa_messages SET media_envelope=NULL,media_state=NULL WHERE account_id=$1 AND id=$2',[account,wrapped.key.id]);expect(await sync.storeMessages(session,[restricted],true)).toHaveLength(0);expect((await db.pool.query('SELECT media_state FROM wa_messages WHERE account_id=$1 AND id=$2',[account,wrapped.key.id])).rows[0].media_state).toBe('restricted');
  });
  it('WA original is encrypted/private, shared image copy opens for recipient without WA and survives origin disconnect',async()=>{
    const sync=await import('../src/modules/wa-sync.ts');const media=await import('../src/modules/wa-media-bridge.ts');const jid='fixture-1@s.whatsapp.net',id='photo-'+run;
    const session:any={id:account,userId:a.id,kind:'personal',me:'fixture@s.whatsapp.net'};
    const row=sync.msgRow(session,{key:{id,remoteJid:jid,fromMe:false},messageTimestamp:Math.floor(Date.now()/1000),message:{imageMessage:{mimetype:'image/gif',mediaKey:Buffer.alloc(32),url:'https://fixture.invalid/photo',fileLength:mock.body.length}}} as any)!;
    expect(row.mediaState).toBe('pending');await sync.storeMessages(session,[row],false);await media.downloadPendingWaMedia(account,{updateMediaMessage:async(m:any)=>m} as any);
    expect((await req('GET',`/whatsapp/media/${account}/${encodeURIComponent(jid)}/${id}`,b.token)).status).toBe(404);
    const request={accountId:account,jid,messageId:id,conversationId:cid,clientMessageId:'copy-'+run,comment:'foto de fixture'};
    const shared=await req('POST','/whatsapp/share',a.token,request);expect(shared.status).toBe(201);const attachment=shared.json.emails[0].chagguAttachments[0];expect(attachment.contentType).toBe('image/gif');
    const download=await req('GET',attachment.url.replace('/api/v1',''),b.token);expect(download.status).toBe(200);expect(createHash('sha256').update(download.bytes).digest('hex')).toBe(createHash('sha256').update(mock.body).digest('hex'));
    const retry=await req('POST','/whatsapp/share',a.token,request);expect(retry.json.emails[0].id).toBe(shared.json.emails[0].id);
    expect((await req('GET',attachment.url.replace('/api/v1',''),d.token)).status).toBe(404);
    await req('DELETE','/whatsapp/accounts/'+account,a.token);expect((await req('GET',attachment.url.replace('/api/v1',''),b.token)).status).toBe(200);
  });
  it('no calendar connection never fabricates free slots and source authorization is enforced',async()=>{
    const body={source:'c:'+cid,from:new Date(Date.now()+3_600_000).toISOString(),to:new Date(Date.now()+86_400_000).toISOString(),durationMin:30,timezone:'America/Bogota'};
    const r=await req('POST','/gg/calendar/slots',a.token,body);expect(r.status).toBe(200);expect(r.json.status).toBe('needs_connect');expect(r.json.slots).toEqual([]);expect(r.json.checkedAt).toBeNull();expect((await req('POST','/gg/calendar/slots',d.token,body)).status).toBe(404);
  });  it('real-adapter fake calendar checks busy slots, rechecks conflicts, invites only explicit attendees, and retries once',async()=>{
    const key=createHash('sha256').update('chaggu:meetings:'+process.env.JWT_SECRET).digest(),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);const enc=Buffer.concat([cipher.update('at-fixture','utf8'),cipher.final()]);const sealed=Buffer.concat([iv,cipher.getAuthTag(),enc]);
    await db.pool.query("INSERT INTO meeting_connections(user_id,provider,access_token_enc,expires_at,status) VALUES($1,'google',$2,now()+interval '1 hour','active')",[a.id,sealed]);
    const from=new Date(Math.ceil((Date.now()+3600_000)/900_000)*900_000).toISOString(),to=new Date(Date.parse(from)+3*24*3600_000).toISOString();
    const control=async(body:any)=>fetch(fakeUrl+'/control',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    await control({busy:[{start:{dateTime:from},end:{dateTime:new Date(Date.parse(from)+3600_000).toISOString()}}]});
    const slots=await req('POST','/gg/calendar/slots',a.token,{source:'c:'+cid,from,to,durationMin:30,timezone:'America/Bogota'});expect(slots.json.status).toBe('ready');expect(slots.json.checkedAt).toBeTruthy();expect(slots.json.slots).toHaveLength(3);expect(Date.parse(slots.json.slots[0].startsAt)).toBeGreaterThanOrEqual(Date.parse(from)+3600_000);
    const slot=slots.json.slots[0],body={source:'c:'+cid,provider:'google',...slot,idempotencyKey:'calendar-'+run,title:'Revisión explícita',description:'Resumen aprobado',timezone:'America/Bogota',shareToChat:true,attendeeEmails:['explicit-invite@example.com'],inviteeIds:[b.id]};
    await control({busy:[{start:{dateTime:slot.startsAt},end:{dateTime:slot.endsAt}}]});expect((await req('POST','/gg/calendar/confirm',a.token,body)).json.error.code).toBe('calendar_conflict');
    await control({busy:[]});const made=await req('POST','/gg/calendar/confirm',a.token,body);expect(made.status).toBe(200);expect(made.json.status).toBe('created');const retry=await req('POST','/gg/calendar/confirm',a.token,body);expect(retry.json.id).toBe(made.json.id);
    const events=await(await fetch(fakeUrl+'/events')).json() as any[];expect(events.at(-1).attendees).toEqual([{email:'explicit-invite@example.com'}]);const invitees=(await db.pool.query('SELECT user_id FROM calendar_event_invitees WHERE event_id=$1',[made.json.calendarEventId])).rows.map((r:any)=>r.user_id).sort();expect(invitees).toEqual([a.id,b.id].sort());
    expect((await req('POST','/gg/calendar/confirm',a.token,{...body,title:'otra'})).status).toBe(409);expect((await req('POST','/gg/calendar/confirm',a.token,{...body,idempotencyKey:'unauthorized-'+run,inviteeIds:[d.id]})).status).toBe(400);
  });
  it('gg preserves complete UTF-8 input/output as authorized files without granting gg membership and retry duplicates',async()=>{
    await db.pool.query('UPDATE users SET ai_consent_at=now() WHERE id=$1',[a.id]);const atts=await import('../src/modules/attachments.ts'),gg=await import('../src/modules/gg.ts');
    const inputText='```typescript\n'+('const revisión = "íntegra";\n'.repeat(1000))+'```';const file=await atts.upload(a.id,cid,{body:Buffer.from(inputText),name:'review.md',type:'text/markdown'});
    const sent=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'@gg revisa este archivo',attachmentIds:[file.id]});expect(sent.status).toBe(201);
    mock.reply='Respuesta íntegra 😃\n'.repeat(1000);await gg.reply(sent.json.message.id);await gg.reply(sent.json.message.id);expect(mock.history.some(h=>h.content.includes(inputText))).toBe(true);
    const answers=await db.pool.query('SELECT * FROM messages WHERE conversation_id=$1 AND client_message_id=$2',[cid,'gg-reply-'+sent.json.message.id]);expect(answers.rowCount).toBe(1);const attachment=answers.rows[0].attachments[0];expect(attachment.contentType).toBe('text/plain');expect((await req('GET',attachment.url.replace('/api/v1',''),b.token)).bytes.toString()).toBe(mock.reply);
    const member=await db.pool.query('SELECT 1 FROM conversation_memberships WHERE conversation_id=$1 AND user_id=$2',[cid,answers.rows[0].author_id]);expect(member.rowCount).toBe(0);expect((await req('GET',attachment.url.replace('/api/v1',''),d.token)).status).toBe(404);
  });
  it('gg selected source obtains structured real-adapter slots only for the explicit calendar gesture',async()=>{
    const text=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'Necesitamos agendar una revisión'});
    const source='c:'+cid,messageIds=[text.json.message.id];const inferred=await req('POST','/gg/side/suggest',a.token,{source,messageIds});expect(inferred.status).toBe(200);expect(inferred.json.calendar.status).toBe('ready');expect(inferred.json.calendar.checkedAt).toBeTruthy();expect(inferred.json.calendar.busy).toBeUndefined();for(const slot of inferred.json.calendar.slots){const wd=new Intl.DateTimeFormat('en-US',{timeZone:'America/Bogota',weekday:'short'}).format(new Date(slot.startsAt));expect(['Sat','Sun']).not.toContain(wd);}
    const from=new Date(Date.now()+24*3600_000).toISOString(),to=new Date(Date.now()+48*3600_000).toISOString();const before:any=await(await fetch(fakeUrl+'/stats')).json();
    const checked=await req('POST','/gg/side',a.token,{source,text:'Busca tres horarios',quotedMessageIds:messageIds,calendar:{from,to,durationMin:30,timezone:'America/Bogota'}});expect(checked.status).toBe(200);expect(checked.json.message.extra.calendar.status).toBe('ready');expect(checked.json.message.extra.calendar.slots).toHaveLength(3);expect(checked.json.message.extra.calendar.checkedAt).toBeTruthy();expect((await(await fetch(fakeUrl+'/stats')).json() as any).google).toBe(before.google);
    const nextWeek=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'Me das otras dos fechas la próxima semana. Por fa que tengas libre. O 3'});
    const suggested=await req('POST','/gg/side/suggest',a.token,{source,messageIds:[nextWeek.json.message.id]});expect(suggested.status).toBe(200);expect(suggested.json.calendar.status).toBe('ready');expect(suggested.json.calendar.slots.length).toBeGreaterThanOrEqual(3);expect(suggested.json.calendar.slots.length).toBeLessThanOrEqual(5);
    const thread=await req('GET','/gg/side?source='+encodeURIComponent(source),a.token);expect(thread.json.messages.at(-1).body).toContain('Horarios libres comprobados');expect(thread.json.messages.at(-1).body).toContain('30 minutos');
  });
  it('gg rejects oversized total input before downloading or invoking AI, preserves every original, and emits one clear notice',async()=>{
    const atts=await import('../src/modules/attachments.ts'),gg=await import('../src/modules/gg.ts');const content='y'.repeat(64*1024+1);const file=await atts.upload(a.id,cid,{body:Buffer.from(content),name:'oversized.txt',type:'text/plain'});
    const sent=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'@gg revisa íntegro',attachmentIds:[file.id]});expect(sent.status).toBe(201);const stored=(await db.pool.query('SELECT s3_key FROM attachments WHERE id=$1',[file.id])).rows[0];
    const before=mock.respondCalls,logs=async()=>await(await fetch(process.env.S3_ENDPOINT+'/__log')).json() as any[];const readsBefore=(await logs()).filter(x=>x.method==='GET' && x.key.endsWith(stored.s3_key)).length;
    await gg.reply(sent.json.message.id);await gg.reply(sent.json.message.id);expect(mock.respondCalls).toBe(before);expect((await logs()).filter(x=>x.method==='GET' && x.key.endsWith(stored.s3_key))).toHaveLength(readsBefore);
    const notices=(await db.pool.query('SELECT body FROM messages WHERE conversation_id=$1 AND client_message_id=$2',[cid,'gg-reply-'+sent.json.message.id])).rows;expect(notices).toHaveLength(1);expect(notices[0].body).toContain('64 KiB');expect(notices[0].body).toContain('se conserva íntegro');expect((await req('GET',file.url.replace('/api/v1',''),b.token)).bytes.toString()).toBe(content);
    // Aggregate accounting also rejects several individually small files; no attachment is silently filtered.
    const small=await Promise.all([1,2,3].map(async n=>await atts.upload(a.id,cid,{body:Buffer.from('z'.repeat(25*1024)),name:'part-'+n+'.txt',type:'text/plain'})));
    const multiple=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'@gg revisa estos tres',attachmentIds:small.map(x=>x.id)});await gg.reply(multiple.json.message.id);expect(mock.respondCalls).toBe(before);expect((await db.pool.query('SELECT body FROM messages WHERE client_message_id=$1',['gg-reply-'+multiple.json.message.id])).rows[0].body).toContain('64 KiB');
  });
  it('calendar candidates stay inside daily timezone hours and fail held confirmation locks quickly',async()=>{
    const from='2031-01-07T00:00:00-05:00',to='2031-01-09T00:00:00-05:00',base={source:'c:'+cid,from,to,durationMin:60,timezone:'America/Bogota'};
    const slots=await req('POST','/gg/calendar/slots',a.token,base);expect(slots.status).toBe(200);expect(slots.json.slots).toHaveLength(3);
    const local=(at:string)=>new Intl.DateTimeFormat('en-GB',{timeZone:base.timezone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(at));for(const slot of slots.json.slots){expect(local(slot.startsAt)>='09:00').toBe(true);expect(local(slot.endsAt)<='18:00').toBe(true);}expect(local(slots.json.slots[0].startsAt)).toBe('09:00');
    const custom=await req('POST','/gg/calendar/slots',a.token,{...base,startHour:13,endHour:15});expect(custom.json.slots).toHaveLength(3);expect(local(custom.json.slots[0].startsAt)).toBe('13:00');for(const slot of custom.json.slots)expect(local(slot.endsAt)<='15:00').toBe(true);
    expect((await req('POST','/gg/calendar/slots',a.token,{...base,startHour:18,endHour:9})).status).toBe(400);expect((await req('POST','/gg/calendar/slots',a.token,{...base,startHour:-1})).status).toBe(400);
    const lock=await db.pool.connect();try {await lock.query("SELECT pg_advisory_lock(hashtext('gg-calendar:'||$1))",[a.id]);const began=Date.now();const held=await req('POST','/gg/calendar/confirm',a.token,{source:base.source,...slots.json.slots[0],timezone:base.timezone,provider:'google',idempotencyKey:'held-lock-'+run,title:'Intento bloqueado'});expect(held.status).toBe(409);expect(held.json.error.code).toBe('calendar_confirmation_busy');expect(Date.now()-began).toBeLessThan(1000);}finally{await lock.query("SELECT pg_advisory_unlock(hashtext('gg-calendar:'||$1))",[a.id]);lock.release();}
  });
  it('gg does not publish a response or fallback notice after the requesting member is revoked',async()=>{
    const gg=await import('../src/modules/gg.ts');const sent=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'@gg pregunta autorizada'});expect(sent.status).toBe(201);
    const countBefore=(await db.pool.query('SELECT count(*)::int AS n FROM messages WHERE conversation_id=$1 AND author_id=$2',[cid,gg.GG_ID])).rows[0].n;
    mock.afterRespond=async()=>{await db.pool.query('UPDATE conversation_memberships SET removed_at=now() WHERE conversation_id=$1 AND user_id=$2',[cid,a.id]);throw new Error('fixture provider error after revocation');};
    try{await gg.reply(sent.json.message.id);expect((await db.pool.query('SELECT count(*)::int AS n FROM messages WHERE conversation_id=$1 AND author_id=$2',[cid,gg.GG_ID])).rows[0].n).toBe(countBefore);}finally{mock.afterRespond=null;await db.pool.query('UPDATE conversation_memberships SET removed_at=NULL WHERE conversation_id=$1 AND user_id=$2',[cid,a.id]);}
  });
  it('calendar queries are rate-limited by authenticated user rather than by a shared IP',async()=>{
    const body={source:'c:'+cid,from:'2031-01-10T00:00:00-05:00',to:'2031-01-11T00:00:00-05:00',durationMin:30,timezone:'America/Bogota'};
    let limited=false;for(let i=0;i<31;i++)if((await req('POST','/gg/calendar/slots',a.token,body)).status===429)limited=true;expect(limited).toBe(true);
    const own=await req('POST','/gg/calendar/slots',b.token,body);expect(own.status).toBe(200);expect(own.json.status).toBe('needs_connect');
  });

  it('event, task, mail and WhatsApp cards take emoji reactions; plain notices do not',async()=>{
    const {appendMessage}=await import('../src/modules/messages.ts');
    const put=async(kind:string,body:string)=>{const c=await db.pool.connect();try{await c.query('BEGIN');const m=await appendMessage(c,{conversationId:cid,authorId:a.id,kind,body} as any);await c.query('COMMIT');return (m as any).id ?? (m as any).message?.id;}finally{c.release();}};
    for(const k of ['event.created','issue.created','mail.shared','wa.shared']){const id=await put('system',JSON.stringify({k,title:'Tarjeta'}));const r=await req('PUT',`/messages/${id}/reactions/${encodeURIComponent('👍')}`,b.token,{});expect(r.status).toBe(200);}
    const notice=await put('system',JSON.stringify({k:'member.joined'}));expect((await req('PUT',`/messages/${notice}/reactions/${encodeURIComponent('👍')}`,b.token,{})).status).toBe(400);
  });

  it('gg lee el texto de un PDF: en @gg, en el chat con gg sin texto y citado en gg de este chat',async()=>{
    await db.pool.query('UPDATE users SET ai_consent_at=now() WHERE id=$1',[a.id]);
    const {PDFDocument,StandardFonts}=await import('pdf-lib');const doc=await PDFDocument.create();const font=await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage([400,400]).drawText('Contrato Nestle valor 45.000.000 COP vence 30 de octubre',{x:20,y:300,size:10,font});const pdf=Buffer.from(await doc.save());
    const atts=await import('../src/modules/attachments.ts'),gg=await import('../src/modules/gg.ts');
    const file=await atts.upload(a.id,cid,{body:pdf,name:'contrato.pdf',type:'application/pdf'});
    const sent=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'@gg resume este contrato',attachmentIds:[file.id]});expect(sent.status).toBe(201);
    mock.reply='Resumen';await gg.reply(sent.json.message.id);expect(mock.history.some(h=>h.content.includes('45.000.000 COP') && h.content.includes('contrato.pdf'))).toBe(true);
    const only=await atts.upload(a.id,cid,{body:pdf,name:'solo.pdf',type:'application/pdf'});
    const bare=await req('POST',`/conversations/${cid}/messages`,a.token,{clientMessageId:randomUUID(),body:'',attachmentIds:[only.id]});expect(bare.status).toBe(201);
    const side=await req('POST','/gg/side',a.token,{source:'c:'+cid,text:'¿Qué dice este archivo?',quotedMessageIds:[bare.json.message.id]});expect(side.status).toBe(200);
    expect(mock.prompt).toContain('45.000.000 COP');expect(mock.prompt).toContain('solo.pdf');
    expect((await req('POST','/gg/side',b.token,{source:'c:'+cid,text:'¿Qué dice?',quotedMessageIds:[bare.json.message.id]})).status).not.toBe(500);
  });

});
