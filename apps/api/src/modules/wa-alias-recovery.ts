/** Narrow, one-shot recovery of previously known PN/LID candidates.
 * The provider, never the input file, is authoritative. No messages are sent.
 * This operation can only add an alias for a presently locked and unresolved LID.
 */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

export type Pair = { lid:string; pn:string };
export type Candidate = { accountId:string; userId:string; expiresAt:string; pairs:Pair[] };
type Result = { checked:number; confirmed:number; unavailable:number; mismatch:number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function readAliasCandidates(path:string, now=Date.now(), uid=process.getuid?.(), guardOnly=false):Promise<Candidate> {
  if (!path.startsWith('/') || uid===undefined) throw new Error('invalid recovery file');
  const fh=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const st=await fh.stat();
    if(!st.isFile() || st.uid!==uid || (st.mode & 0o077)!==0 || st.nlink!==1 || st.size>4096) throw new Error('invalid recovery file');
    const value=JSON.parse(await fh.readFile({encoding:'utf8'}));
    const expiry=Date.parse(value?.expiresAt);
    if(!uuid.test(value?.accountId) || !uuid.test(value?.userId) || !Number.isFinite(expiry) || (!guardOnly && (expiry<=now || expiry>now+10*60_000)) || !Array.isArray(value?.pairs) || !value.pairs.length || value.pairs.length>5) throw new Error('invalid recovery file');
    const lids=new Set<string>(), pns=new Set<string>();
    for(const p of value.pairs){
      if(!p || !/^\d+@lid$/.test(p.lid) || !/^\d+@s\.whatsapp\.net$/.test(p.pn) || lids.has(p.lid) || pns.has(p.pn)) throw new Error('invalid recovery file');
      lids.add(p.lid);pns.add(p.pn);
    }
    return value as Candidate;
  } finally { await fh.close(); }
}

export async function verifyLockedAliasCandidates(input:{
  candidate:Candidate; accountId:string; userId:string; unresolved:Set<string>;
  check:(pn:string,lid:string,alive:()=>boolean)=>Promise<'confirmed'|'unavailable'|'mismatch'>;
  alive:()=>boolean;
  persist:(pairs:Pair[])=>Promise<void>;
  timeoutMs?:number;
  allOrNothing?:boolean;
}):Promise<Result> {
  const out={checked:0,confirmed:0,unavailable:0,mismatch:0};
  const {candidate,accountId,userId}=input;
  if(accountId!==candidate.accountId || userId!==candidate.userId) return out;
  const expiry=Date.parse(candidate.expiresAt);
  const active=()=>input.alive() && expiry>Date.now() && expiry<=Date.now()+600_000;
  const confirmed:Pair[]=[];
  for (const pair of candidate.pairs) {
    if (!active() || !input.unresolved.has(pair.lid)) continue;
    out.checked++;
    let timer:ReturnType<typeof setTimeout>|undefined;
    let done=false;
    const deadline=Math.min(expiry,Date.now()+(input.timeoutMs ?? 20_000));
    const alive=()=>!done && active() && Date.now()<deadline;
    try {
      const proof=await Promise.race([
        input.check(pair.pn,pair.lid,alive),
        new Promise<'unavailable'>(resolve=>{timer=setTimeout(()=>resolve('unavailable'),deadline-Date.now());})
      ]);
      if (proof==='confirmed' && alive()) confirmed.push(pair);
      else if(proof==='mismatch') out.mismatch++;
      else out.unavailable++;
    } catch {out.unavailable++;}
    finally {done=true;clearTimeout(timer);}
  }
  if(confirmed.length && active() && !out.mismatch && (!input.allOrNothing || confirmed.length===candidate.pairs.length)) {
    await input.persist(confirmed);
    out.confirmed=confirmed.length;
  }
  return out;
}

/** Bounded retry on the same live socket; caller re-reads lease, scope and unresolved LIDs each time. */
export async function retryLockedAliasRecovery(input:{alive:()=>boolean; wait:()=>Promise<void>; run:()=>Promise<Result|null>; attempts:number}):Promise<void> {
  for(let i=0;i<input.attempts;i++){
    await input.wait();
    if(!input.alive()) return;
    const result=await input.run();
    if(!result || result.mismatch || result.unavailable===0) return;
  }
}
