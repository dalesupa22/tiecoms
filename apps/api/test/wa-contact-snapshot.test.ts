import { encodeSyncdPatch, proto, newLTHashState, type WASocket, type WAPatchCreate } from 'baileys';
import { describe, expect, it, vi } from 'vitest';
import { contactSnapshotProof, matchVerifiedContactState } from '../src/modules/wa-contact-snapshot.ts';

const name='critical_unblock_low';
const pair={pn:'12025550150@s.whatsapp.net',lid:'123456789@lid'};
const second={pn:'12025550151@s.whatsapp.net',lid:'123456788@lid'};
const id=Buffer.of(1,2).toString('base64');
const getKey=async()=>({keyData:Buffer.alloc(32,1)});
const live=()=>true;
async function synthetic(){
  const base:WAPatchCreate={type:name,operation:proto.SyncdMutation.SyncdOperation.SET,apiVersion:2,
    index:['contact',pair.pn],syncAction:{contactAction:{lidJid:pair.lid}}};
  const {patch,state}=await encodeSyncdPatch(base,id,newLTHashState(),getKey);
  const snapshot:proto.ISyncdSnapshot={records:[patch.mutations![0]!.record!],keyId:patch.keyId,
    version:{version:state.version},mac:patch.snapshotMac};
  const reply={hasMorePatches:false,patches:[] as proto.ISyncdPatch[],snapshot};
  return {reply,base,state};
}

describe('single-use contacts lookup',()=>{
  it('matches only the LID mapping from a verified regular snapshot and respects removals',async()=>{
    const base:WAPatchCreate={type:'regular',operation:proto.SyncdMutation.SyncdOperation.SET,apiVersion:2,
      index:['pnForLidChat',pair.lid],syncAction:{pnForLidChatAction:{pnJid:pair.pn}}};
    const {patch,state}=await encodeSyncdPatch(base,id,newLTHashState(),getKey);
    const snapshot:proto.ISyncdSnapshot={records:[patch.mutations![0]!.record!],keyId:patch.keyId,
      version:{version:state.version},mac:patch.snapshotMac};
    const reply={hasMorePatches:false,patches:[] as proto.ISyncdPatch[],snapshot};
    const proof=()=>matchVerifiedContactState(reply,[pair,second],getKey,1,live,{},'regular');
    expect(await proof()).toEqual(new Map([[pair.lid,'confirmed'],[second.lid,'unavailable']]));
    await expect(matchVerifiedContactState(reply,[pair],getKey,1,live,{},'critical_unblock_low'))
      .rejects.toThrow('Incomplete contact sync');
    const change=await encodeSyncdPatch({...base,operation:proto.SyncdMutation.SyncdOperation.REMOVE,
      syncAction:{pnForLidChatAction:{}}},id,state,getKey);
    reply.patches.push({...change.patch,version:{version:3}});
    expect(await proof()).toBeNull();
    reply.patches[0]!.version={version:2};
    expect((await proof())?.get(pair.lid)).toBe('unavailable');
  });

  it('requests only regular metadata under the scoped mapping check',async()=>{
    const query=vi.fn(async()=>({tag:'iq',attrs:{type:'error'}}));
    const sock={query,authState:{keys:{get:async()=>({})}}} as unknown as WASocket;
    expect(await contactSnapshotProof(sock,[pair,second],live,'regular')).toBeNull();
    expect(query).toHaveBeenCalledOnce();
    const data=JSON.stringify(query.mock.calls);
    expect(data).toContain('"name":"regular"');
    for(const value of ['message',pair.lid,pair.pn,second.lid,second.pn,'critical_unblock_low']) expect(data).not.toContain(value);
  });
  it('requires a complete verified snapshot and checks the minimum version',async()=>{
    const {reply}=await synthetic();
    const proof=await matchVerifiedContactState(reply,[pair,second],getKey,1,live,{});
    expect(proof?.get(pair.lid)).toBe('confirmed');
    expect(proof?.get(second.lid)).toBe('unavailable');
    expect(await matchVerifiedContactState(reply,[pair],getKey,2,live,{})).toBeNull();
    expect(await matchVerifiedContactState({...reply,hasMorePatches:true},[pair],getKey,1,live,{})).toBeNull();
    expect(await matchVerifiedContactState(reply,[pair],getKey,1,()=>false,{})).toBeNull();
  });
  it('refuses an invalid verification receipt, even if the SDK would continue',async()=>{
    const {reply}=await synthetic();
    reply.snapshot.mac=Buffer.alloc(32);
    await expect(matchVerifiedContactState(reply,[pair],getKey,1,live,{})).rejects.toThrow('Incomplete contact sync');
  });
  it('uses the latest verified assignment and refuses a discontinuous patch',async()=>{
    const {reply,base,state}=await synthetic();
    const update=await encodeSyncdPatch({...base,syncAction:{contactAction:{lidJid:second.lid}}},id,state,getKey);
    reply.patches.push({...update.patch,version:{version:3}});
    expect(await matchVerifiedContactState(reply,[pair],getKey,1,live,{})).toBeNull();
    reply.patches[0]!.version={version:2};
    expect((await matchVerifiedContactState(reply,[pair],getKey,1,live,{}))?.get(pair.lid)).toBe('mismatch');
  });
  it('never uses an old assignment after removal',async()=>{
    const {reply,base,state}=await synthetic();
    const change=await encodeSyncdPatch({...base,operation:proto.SyncdMutation.SyncdOperation.REMOVE,syncAction:{contactAction:{}}},id,state,getKey);
    reply.patches.push({...change.patch,version:{version:2}});
    const proof=await matchVerifiedContactState(reply,[pair],getKey,1,live,{});
    expect(proof?.get(pair.lid)).toBe('unavailable');
  });
  it('sends exactly one metadata query, no contact identifiers, no writes or events',async()=>{
    const query=vi.fn(async()=>({tag:'iq',attrs:{type:'error'}}));
    const get=vi.fn(async()=>({})),set=vi.fn();
    const sock={query,authState:{keys:{get,set}}} as unknown as WASocket;
    expect(await contactSnapshotProof(sock,[pair],()=>false)).toBeNull();
    expect(query).not.toHaveBeenCalled();
    expect(await contactSnapshotProof(sock,[pair],live)).toBeNull();
    expect(query).toHaveBeenCalledOnce();
    const data=JSON.stringify(query.mock.calls);
    expect(data).toContain(name);
    for(const value of ['message',pair.lid,pair.pn,'regular','critical_block']) expect(data).not.toContain(value);
    expect(set).not.toHaveBeenCalled();
  });
});
