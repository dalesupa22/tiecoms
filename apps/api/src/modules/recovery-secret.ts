// Private one-shot HMAC material, supplied in a separate anonymous descriptor.
// Never reads the key from environment, argv, log or ordinary linked files.
import fs from 'node:fs';
let secret:Buffer|undefined;
export function initializeRecoverySecret(fd:number):void {
 if(secret)throw Error('historical_secret_already_initialized');
 const s=fs.fstatSync(fd);
 if(!s.isFile()||s.uid!==process.getuid!()||(s.mode&0o077)!==0||s.nlink!==0||s.size<32||s.size>256)throw Error('historical_secret_fd_invalid');
 const b=fs.readFileSync(fd),t=fs.fstatSync(fd);
 if(b.length!==s.size||s.dev!==t.dev||s.ino!==t.ino||s.size!==t.size||s.mtimeMs!==t.mtimeMs){b.fill(0);throw Error('historical_secret_fd_invalid');}
 secret=b;
}
export function getRecoverySecret():Buffer {if(!secret)throw Error('historical_secret_unavailable');return secret;}
export function destroyRecoverySecret():void {secret?.fill(0);secret=undefined;}
