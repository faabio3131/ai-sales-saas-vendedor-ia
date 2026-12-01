import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';
import {isAbsolute,normalize} from 'node:path';

/** Bounded, owner-only descriptor read. A caller supplies its own error domain;
 * paths and file contents are never included in an error. No final symlinks. */
export function readPrivateControlFile(path:unknown,min:number,max:number,invalid:()=>never):string {
 if(typeof path!=='string'||!isAbsolute(path)||normalize(path)!==path||path.length>4096||process.platform==='win32'||!constants.O_NOFOLLOW||!constants.O_NONBLOCK)return invalid();
 let fd:number;
 try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return invalid();}
 try{
  const before=fstatSync(fd),privateMode=[0o400,0o600].includes(before.mode&0o777);
  if(!before.isFile()||!privateMode||before.nlink!==1||typeof process.getuid!=='function'||before.uid!==process.getuid()||before.size<min||before.size>max)return invalid();
  const buffer=Buffer.alloc(max+1);let bytes=0;
  while(bytes<buffer.length){const n=readSync(fd,buffer,bytes,buffer.length-bytes,bytes);if(n===0)break;bytes+=n;}
  const after=fstatSync(fd);
  if(bytes<min||bytes>max||bytes!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||after.nlink!==1||after.mode!==before.mode||after.uid!==before.uid)return invalid();
  return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytes));
 }catch{return invalid();}finally{closeSync(fd);}
}
