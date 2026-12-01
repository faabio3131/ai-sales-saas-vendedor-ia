import {closeSync,constants,fstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {isAbsolute,normalize} from 'node:path';

/** Shared extraction preserved from the first-paid C04 candidate. The caller
 * supplies its error domain; no path, bytes or filesystem error is exposed.
 * Canonical paths also exclude aliases in ancestor directories. */
export function readPrivateControlBytes(path:unknown,min:number,max:number,invalid:()=>never):Buffer {
 if(typeof path!=='string'||!isAbsolute(path)||normalize(path)!==path||path.length>4096||process.platform==='win32'||!constants.O_NOFOLLOW||!constants.O_NONBLOCK||
  !Number.isSafeInteger(min)||!Number.isSafeInteger(max)||min<0||max<min)return invalid();
 let fd:number;
 try{if(realpathSync(path)!==path)return invalid();fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return invalid();}
 try{
  const before=fstatSync(fd),privateMode=[0o400,0o600].includes(before.mode&0o777);
  if(!before.isFile()||!privateMode||before.nlink!==1||typeof process.getuid!=='function'||before.uid!==process.getuid()||before.size<min||before.size>max)return invalid();
  const buffer=Buffer.alloc(max+1);let bytes=0;
  while(bytes<buffer.length){const n=readSync(fd,buffer,bytes,buffer.length-bytes,bytes);if(n===0)break;bytes+=n;}
  const after=fstatSync(fd);
  if(bytes<min||bytes>max||bytes!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.nlink!==1||after.mode!==before.mode||after.uid!==before.uid||realpathSync(path)!==path)return invalid();
  return buffer.subarray(0,bytes);
 }catch{return invalid();}finally{closeSync(fd);}
}

/** Preserve the C08/external helper API; C04 uses bytes to keep a manifest's
 * exact digest and to perform its own strict JSON/UTF-8 validation. */
export function readPrivateControlFile(path:unknown,min:number,max:number,invalid:()=>never):string {
 try{return new TextDecoder('utf-8',{fatal:true}).decode(readPrivateControlBytes(path,min,max,invalid));}
 catch{return invalid();}
}
