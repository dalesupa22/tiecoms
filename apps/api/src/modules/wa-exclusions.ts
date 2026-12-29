import { contactSnapshotProof } from './wa-contact-snapshot.ts';
import { lstat } from 'node:fs/promises';
import { tx } from '../db.ts';
import { readAliasCandidates, verifyLockedAliasCandidates, type Pair } from './wa-alias-recovery.ts';
import { verifyProviderPair, type ProofIssue } from './wa-contact-proof.ts';
import { lockWaLease } from './wa-lease.ts';

const boot=Date.now()-1000*process.uptime();
const claimed=new Set<string>();

// One grant per purpose and process. Neither file reactivates the original
// candidate list. That list remains an exclusion guard even after expiry.
async function readScopedGrant(path:string,purpose:'contacts'|'verify') {
  const marker=path+'.'+purpose;
  const file=await lstat(marker);
  if(!file.isFile() || file.mtimeMs<=boot || file.mtimeMs>Date.now()+500)
    throw new Error('inactive verification grant');
  const base=await readAliasCandidates(path,Date.now(),process.getuid?.(),true);
  const once=await readAliasCandidates(marker);
  if(Date.parse(base.expiresAt)>=Date.now() || base.accountId!==once.accountId || base.userId!==once.userId ||
    (purpose==='verify' && once.pairs.length!==2) ||
    !once.pairs.every(p=>base.pairs.some(q=>p.lid===q.lid && p.pn===q.pn)))
      throw new Error('invalid verification scope');
  return once;
}

// Independently fence the lookup and the commit. A transaction never waits for WhatsApp.
// The input file restricts scope, it does not prove any identity.
export async function recoverExclusions(input:{
  path:string; accountId:string; userId:string; owner:string;
  sock:Parameters<typeof verifyProviderPair>[0]; alive:()=>boolean;
  contacts?:Parameters<typeof contactSnapshotProof>[0];
  mapping?:Parameters<typeof contactSnapshotProof>[0];
  scoped?:boolean;
}) {
  const {path,accountId,userId,owner,sock,alive}=input;
  if(!owner || !alive()) return null;
  if(input.contacts && input.scoped || input.mapping && (!input.scoped || !Object.is(input.mapping,sock))) return null;
  const purpose=input.contacts ? 'contacts' : input.scoped ? 'verify' : null;
  const read=()=>purpose ? readScopedGrant(path,purpose) : readAliasCandidates(path);
  if(!purpose) {
    const guard=await readAliasCandidates(path,Date.now(),process.getuid?.(),true);
    if(Date.parse(guard.expiresAt)<=Date.now()) return null;
  }
  const candidate=await read();
  if(candidate.accountId!==accountId || candidate.userId!==userId) return null;
  const active=()=>alive() && Date.parse(candidate.expiresAt)>Date.now();
  const checkScope=async()=>{
    if(!active()) throw new Error('inactive recovery');
    const latest=await read();
    if(latest.accountId!==accountId || latest.userId!==userId ||
       latest.expiresAt!==candidate.expiresAt || latest.pairs.length!==candidate.pairs.length ||
       !latest.pairs.every(({lid,pn})=>candidate.pairs.some(q=>q.lid===lid && q.pn===pn)))
      throw new Error('recovery scope changed');
  };
  async function eligible(pairs:Pair[],write=false) {
    const values=[accountId,pairs.map(p=>p.lid),pairs.map(p=>p.pn),userId,candidate.expiresAt];
    await checkScope();
    return tx(async c=>{
      await lockWaLease(c,accountId,owner);
      const result=await c.query(`SELECT l.jid FROM unnest($2::text[],$3::text[]) AS q(lid,pn)
        JOIN wa_accounts w ON w.id=$1 AND w.user_id=$4 AND w.removed_at IS NULL AND w.status='connected'
        AND w.privacy_hydrated_at IS NOT NULL AND $5::timestamptz>clock_timestamp()
        JOIN wa_chats l ON l.account_id=w.id AND l.jid=q.lid AND l.wa_locked IS TRUE
        LEFT JOIN wa_chats p ON p.account_id=w.id AND p.jid=q.pn
        WHERE (p.wa_locked IS NOT FALSE OR p.wa_lock_revision=0 OR p.wa_lock_revision<l.wa_lock_revision)
        AND NOT EXISTS (SELECT 1 FROM wa_jid_alias a WHERE a.account_id=w.id AND (a.lid=q.lid OR a.pn=q.pn))
        FOR UPDATE OF l`,values);
      const ids=new Set<string>(result.rows.map(r=>r.jid));
      if(!write) return ids;
      if(!active() || ids.size!==pairs.length) throw new Error('ineligible exclusion');
      // Apply the same lock to the phone atomically. No message, history, or chat merge.
      const locked=await c.query(`INSERT INTO wa_chats(account_id,jid,is_group,wa_locked,privacy_only,wa_lock_revision)
        SELECT $1,q.pn,false,true,true,l.wa_lock_revision FROM unnest($2::text[],$3::text[]) AS q(lid,pn)
        JOIN wa_chats l ON l.account_id=$1 AND l.jid=q.lid AND l.wa_locked IS TRUE
        ON CONFLICT (account_id,jid) DO UPDATE SET wa_locked=true,
          wa_lock_revision=GREATEST(wa_chats.wa_lock_revision,EXCLUDED.wa_lock_revision)
        WHERE wa_chats.wa_locked IS NOT FALSE OR wa_chats.wa_lock_revision=0
          OR wa_chats.wa_lock_revision<EXCLUDED.wa_lock_revision`,values.slice(0,3));
      if(locked.rowCount!==pairs.length) throw new Error('conflicting lock');
      await c.query(`INSERT INTO wa_jid_alias(account_id,lid,pn)
        SELECT $1,lid,pn FROM unnest($2::text[],$3::text[]) AS q(lid,pn)`,values.slice(0,3));
      const valid=await c.query(`SELECT count(*)::int AS n FROM wa_chats c JOIN wa_accounts w ON c.account_id=w.id
        WHERE w.id=$1 AND w.lease_owner=$2 AND w.lease_until>clock_timestamp() AND $3::timestamptz>clock_timestamp()
        AND c.jid=ANY($4::text[]) AND c.wa_locked IS TRUE AND NOT wa_chat_visible(w.id,c.jid)`,
        [accountId,owner,candidate.expiresAt,pairs.flatMap(p=>[p.lid,p.pn])]);
      if(!active() || valid.rows[0].n!==pairs.length*2) throw new Error('exclusion failed');
      return ids;
    },1);
  }
  const unresolved=await eligible(candidate.pairs);
  if(!unresolved.size || !active()) return null;
  if(input.contacts) {
    const pairs=candidate.pairs.filter(p=>unresolved.has(p.lid));
    if(pairs.length!==2 || !Object.is(input.contacts,input.sock)) return null;
    await checkScope();
    if(!active() || claimed.has(accountId)) return null;
    claimed.add(accountId);
    const state=await contactSnapshotProof(input.contacts,pairs,active);
    const mismatch=pairs.filter(p=>state?.get(p.lid)==='mismatch').length;
    const proven=pairs.filter(p=>state?.get(p.lid)==='confirmed');
    const complete=proven.length===pairs.length && active();
    if(complete) await eligible(proven,true);
    return {verified:state!==null,checked:pairs.length,confirmed:complete ? pairs.length : 0,
      unavailable:pairs.length-proven.length-mismatch,mismatch};
  }
  if(input.scoped) {
    if(unresolved.size!==candidate.pairs.length || claimed.has('verify:'+accountId)) return null;
    claimed.add('verify:'+accountId);
  }
  // pnForLidChat belongs to regular, not the address book. A partial snapshot
  // is never evidence. Reject a conflict before making any directory query.
  let mapping:Awaited<ReturnType<typeof contactSnapshotProof>>=null;
  if(input.mapping) {
    await checkScope();
    mapping=await contactSnapshotProof(input.mapping,candidate.pairs,active,'regular');
    if(!active()) return null;
    if(mapping) {
      const mismatch=candidate.pairs.filter(pair=>mapping?.get(pair.lid)==='mismatch').length;
      if(mismatch) return {checked:candidate.pairs.length,confirmed:0,unavailable:0,mismatch};
    }
  }
  const issues:Partial<Record<ProofIssue,number>>={};
  const result=await verifyLockedAliasCandidates({
    candidate,accountId,userId,unresolved,alive:active,
    check:async(pn,lid,live)=>{
      await checkScope();
      if(!live() || issues.backoff) return 'unavailable';
      if(mapping?.get(lid)==='confirmed') return 'confirmed';
      // Ask the directory for the exact pair before relying on device metadata.
      const method=input.mapping?'directory':input.scoped?'lid':'contact';
      const notice=(issue:ProofIssue)=>{issues[issue]=(issues[issue]??0)+1;};
      let missing=false;
      const result=await verifyProviderPair(sock,pn,lid,live,issue=>{
        if(issue==='noIdentity' || issue==='missingPhone' || issue==='unsupported') missing=true;
        notice(issue);
      },method);
      // A positive contact result without both identifiers or an unsupported
      // protocol can use one independent proof. Never retry a negative result.
      if(method!=='directory' || !missing || result!=='unavailable' || issues.backoff || !live()) return result;
      await checkScope();
      return verifyProviderPair(sock,pn,lid,live,notice,'devices');
    },
    allOrNothing:input.scoped,
    persist:async pairs=>{await eligible(pairs,true);}
  });
  const metadata=input.mapping ? {snapshotVerified:mapping!==null,
    snapshotMatches:candidate.pairs.filter(pair=>mapping?.get(pair.lid)==='confirmed').length} : {};
  return Object.keys(issues).length ? {...result,...metadata,issues} : {...result,...metadata};
}
