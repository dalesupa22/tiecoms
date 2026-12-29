import {
  decodePatches, decodeSyncdSnapshot, extractSyncdPatches, getBinaryNodeChildren, S_WHATSAPP_NET,
  type BinaryNode, type ChatMutation, type WASocket, proto,
} from 'baileys';
import { matchContactExclusions, type IdentityCollection } from './wa-contact-matches.ts';
import type { Pair } from './wa-alias-recovery.ts';

type ContactState=Awaited<ReturnType<typeof extractSyncdPatches>>[IdentityCollection];
type FetchKey=Parameters<typeof decodeSyncdSnapshot>[2];
type Proof=ReturnType<typeof matchContactExclusions>;

// Run the standard decoder with strict verification and without triggering any SDK events.
// Baileys can return partial data after a warning. Reject all partial results.
export async function matchVerifiedContactState(
  state:ContactState, pairs:readonly Pair[], getKey:FetchKey, floor:number, alive:()=>boolean, options:RequestInit,
  name:IdentityCollection='critical_unblock_low',
):Promise<Proof|null> {
  const {snapshot,patches,hasMorePatches}=state;
  if(!alive() || hasMorePatches || !snapshot || !snapshot.records?.length) return null;
  const reject=()=>{throw new Error('Incomplete contact sync');};
  const skip=()=>{};
  const silent={level:'silent',child:()=>silent,trace:skip,debug:skip,info:skip,warn:reject,error:reject};
  const decoded=await decodeSyncdSnapshot(name,snapshot,getKey,undefined,true,silent);
  const records=Object.values(decoded.mutationMap);
  if(!alive() || records.length!==snapshot.records.length) return null;
  let current=decoded.state;
  const latest=new Map<string,ChatMutation>();
  for(const m of records) latest.set(JSON.stringify(m.index),m);
  if(latest.size!==records.length) return null;
  for(const patch of patches){
    if(!alive() || patch.externalMutations || !patch.mutations?.length ||
        Number(patch.version?.version)!==current.version+1) return null;
    const operations=patch.mutations.map(m=>m.operation);
    const verified=await decodePatches(name,[patch],current,getKey,options,undefined,silent,true);
    const updates=Object.values(verified.mutationMap);
    if(updates.length!==operations.length || verified.state.version!==current.version+1) return null;
    for(const [i,m] of updates.entries()){
      const index=JSON.stringify(m.index);
      if(operations[i]===proto.SyncdMutation.SyncdOperation.SET) latest.set(index,m);
      else if(operations[i]===proto.SyncdMutation.SyncdOperation.REMOVE) latest.delete(index);
      else return null;
    }
    current=verified.state;
  }
  if(!alive() || !Number.isSafeInteger(current.version) || current.version<floor) return null;
  return matchContactExclusions(pairs,latest.values(),name);
}

// The caller must consume the specific single-use authorization before invoking this function.
// No resyncAppState, writes to the key store, chat history queries or contact upserts.
export async function contactSnapshotProof(sock:Pick<WASocket,'query'|'authState'>,pairs:readonly Pair[],alive:()=>boolean,
  name:IdentityCollection='critical_unblock_low') {
  if(!alive() || !pairs.length) return null;
  const deadline=Date.now()+45_000;
  const live=()=>alive() && Date.now()<deadline;
  const options={signal:AbortSignal.timeout(45_000)};
  const keys=sock.authState.keys;
  const floor=async()=>Number((await keys.get('app-state-sync-version',[name]))[name]?.version ?? 0);
  const cache=new Map<string,ReturnType<FetchKey>>();
  const fetchKey:FetchKey=async id=>{
    if(!live()) return null;
    if(!cache.has(id)) cache.set(id,Promise.resolve(keys.get('app-state-sync-key',[id])).then(v=>v[id]));
    return cache.get(id);
  };
  try {
    const version=await floor();
    if(!live() || !Number.isSafeInteger(version) || version<0) return null;
    const result:BinaryNode=await sock.query({tag:'iq',attrs:{to:S_WHATSAPP_NET,xmlns:'w:sync:app:state',type:'set'},
      content:[{tag:'sync',attrs:{},content:[{tag:'collection',attrs:{name,version:'0',return_snapshot:'true'}}]}]},15_000);
    if(!live() || result.tag!=='iq' || result.attrs.type!=='result') return null;
    const sync=getBinaryNodeChildren(result,'sync');
    if(sync.length!==1) return null;
    const blocks=getBinaryNodeChildren(sync[0]!,'collection');
    if(blocks.length!==1 || blocks[0]!.attrs.name!==name || blocks[0]!.attrs.type==='error' ||
       blocks[0]!.attrs.has_more_patches==='true' || getBinaryNodeChildren(blocks[0]!,'snapshot').length!==1) return null;
    const state=(await extractSyncdPatches(result,options))[name];
    if(!state || !live()) return null;
    const proof=await matchVerifiedContactState(state,pairs,fetchKey,version,live,options,name);
    return live() && await floor()===version && live() ? proof : null;
  } catch { return null; }
  finally { cache.clear(); }
}
