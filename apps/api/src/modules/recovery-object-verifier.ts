// Internal proof of actual destination bytes; no bearer token is persisted.
// The storage client uses the configured private bucket and API IAM identity.
import {createHash} from 'node:crypto';
import {getObject} from '../storage.ts';
export type VerifiedHistoricalObject = { readonly __objectProof: unique symbol };
const proofs = new WeakMap<object,{key:string;size:number;sha256:string}>();
export async function verifyHistoricalObject(key:string,size:number,sha256:string):Promise<VerifiedHistoricalObject> {
 if(!key.startsWith('chaggu/recovery/tickets-20261127/')||!Number.isSafeInteger(size)||size<1||size>25*1024*1024||!/^[a-f0-9]{64}$/.test(sha256))throw Error('historical_object_descriptor_invalid');
 const r=await getObject(key);const actual=createHash('sha256').update(r.body).digest('hex');
 if(r.body.length!==size||actual!==sha256)throw Error('historical_object_integrity_mismatch');
 const proof=Object.freeze({}) as VerifiedHistoricalObject;proofs.set(proof as object,{key,size,sha256});return proof;
}
export function consumeHistoricalObject(proof:VerifiedHistoricalObject|undefined,key:string,size:number,sha256:string) {
 const p=proof&&proofs.get(proof as object);
 if(!p||p.key!==key||p.size!==size||p.sha256!==sha256)throw Error('historical_object_proof_missing');
 proofs.delete(proof as object);
}
