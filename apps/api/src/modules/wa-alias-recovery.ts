/** Narrow, one-shot recovery of previously known PN/LID candidates.
 * The provider, never the input file, is authoritative. No messages are sent.
 * This operation can only add an alias for a presently locked and unresolved LID.
 */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

type Pair = { lid:string; pn:string };
type Candidate = { accountId:string; userId:string; expiresAt:string; pairs:Pair[] };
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
    if(!uuid.test(value?.accountId) || !uuid.test(value?.userId) || !Number.isFinite(expiry) || (!guardOnly && (expiry<=now || expiry>now+15*60_000)) || !Array.isArray(value?.pairs) || !value.pairs.length || value.pairs.length>5) throw new Error('invalid recovery file');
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
  getLIDForPN:(pn:string)=>Promise<string|null|undefined>;
  normalize:(jid:string)=>string|undefined;
  alive:()=>boolean;
  persist:(pairs:Pair[])=>Promise<void>;
  timeoutMs?:number;
}):Promise<Result> {
  const out={checked:0,confirmed:0,unavailable:0,mismatch:0};
  if(input.accountId!==input.candidate.accountId || input.userId!==input.candidate.userId) return out;
  const confirmed:Pair[]=[];
  for(const pair of input.candidate.pairs){
    if(!input.alive() || Date.parse(input.candidate.expiresAt)<=Date.now() || !input.unresolved.has(pair.lid)) continue;
    out.checked++;
    let lid:string|null|undefined;
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      lid=await Promise.race([input.getLIDForPN(pair.pn),new Promise<never>((_,reject)=>{ timer=setTimeout(()=>reject(new Error('provider timeout')),input.timeoutMs ?? 8000); })]);
    } catch { out.unavailable++; continue; } finally { if(timer) clearTimeout(timer); }
    if(!lid){out.unavailable++;continue;}
    if(input.normalize(lid)!==pair.lid){out.mismatch++;continue;}
    confirmed.push(pair);
  }
  if(confirmed.length && input.alive()) { await input.persist(confirmed); out.confirmed=confirmed.length; }
  return out;
}

/** Accept a single provider response for exactly the queried PN; never use a cache lookup. */
export function providerLidForPN(pn:string, rows:unknown, normalize:(jid:string)=>string|undefined):string|null {
  if(!Array.isArray(rows)) return null;
  const matches=rows.filter(r=>r && typeof r.id==='string' && normalize(r.id)===pn && typeof r.lid==='string');
  if(matches.length!==1) return null;
  const lid=normalize(matches[0].lid);
  return lid && /^\d+@lid$/.test(lid) ? lid : null;
}

/** Bounded retry on the same live socket; caller re-reads lease, scope and unresolved LIDs each time. */
export async function retryLockedAliasRecovery(input:{alive:()=>boolean; wait:()=>Promise<void>; run:()=>Promise<Result|null>; attempts:number}):Promise<void> {
  for(let i=0;i<input.attempts;i++){
    await input.wait();
    if(!input.alive()) return;
    const result=await input.run();
    if(!result || result.unavailable===0) return;
  }
}
