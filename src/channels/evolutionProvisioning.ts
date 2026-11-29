import {randomUUID} from 'node:crypto';
import {getFirestore,type Firestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {channelDocId,channelError,evolutionReconciliationPending} from './whatsappConnections';
import {evolutionInstance} from './evolutionClient';
import {attendanceHash} from './evolutionAttendance';

export type ProvisionScope={tenantId:string;unitId:string};
export type ProvisionStatus='PENDING'|'PROCESSING'|'READY'|'BLOCKED';
export type ProvisionView='REQUIRED'|'PENDING'|'READY'|'BLOCKED';
export type ProvisionCheckpoint='UNSTARTED'|'AUTHORIZING'|'REMOTE_STARTED'|'REMOTE_VERIFIED';
const MAX_PROVISION_ATTEMPTS=3;
const PROVISION_LEASE_MS=180000;
export interface ProvisionRequest extends ProvisionScope{
 userId:string;expectedOwnerPhone:string;status:ProvisionStatus;
 createdAt:string;updatedAt:string;leaseId:string;leaseUntil:number;
 /** Missing checkpoint/attempts on old jobs is ambiguous, never replayed. */
 checkpoint?:ProvisionCheckpoint;attempts?:number;
}
export interface ProvisioningRequests{
 status(scope:ProvisionScope):Promise<ProvisionView|null>;
 request(scope:ProvisionScope,userId:string,phone:unknown):Promise<ProvisionView>;
}
export interface ProvisioningBackend{
 ensure(request:ProvisionRequest):Promise<void>;
 /** Read-only verification of a completed remote phase, never ensure/create. */
 verify?(request:ProvisionRequest):Promise<void>;
}
export const EVOLUTION_PROVISIONING_COLLECTION='evolutionProvisioningRequests';
export function provisionPhone(phone:unknown):string{
 if(typeof phone!=='string'||!/^55[1-9][0-9]{9,10}$/.test(phone))throw channelError('EVOLUTION_PROVISION_PHONE_INVALID','VALIDATION');
 return phone;
}
export function provisionView(job:ProvisionRequest,now=Date.now()):ProvisionView{
 if(job.status==='READY')return 'READY';
 if(job.status==='BLOCKED')return 'BLOCKED';
 if(job.status==='PROCESSING'&&job.leaseUntil<=now){
  const recoverable=(job.checkpoint==='AUTHORIZING'||job.checkpoint==='REMOTE_VERIFIED')&&
   Number.isSafeInteger(job.attempts)&&job.attempts!>=1&&job.attempts!<MAX_PROVISION_ATTEMPTS;
  return recoverable?'PENDING':'BLOCKED';
 }
 return 'PENDING';
}
function validJob(scope:ProvisionScope,job:ProvisionRequest|undefined):ProvisionRequest|undefined{
 if(job&&(job.tenantId!==scope.tenantId||job.unitId!==scope.unitId||
  !['PENDING','PROCESSING','READY','BLOCKED'].includes(job.status)||
  typeof job.userId!=='string'||!/^[^/]{1,256}$/.test(job.userId)||
  !Number.isSafeInteger(job.leaseUntil)||typeof job.leaseId!=='string'))
  throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
 if(job){
  provisionPhone(job.expectedOwnerPhone);
  if(job.checkpoint!==undefined||job.attempts!==undefined){
   const allowed:Record<ProvisionStatus,ProvisionCheckpoint[]>={PENDING:['UNSTARTED'],PROCESSING:['AUTHORIZING','REMOTE_STARTED','REMOTE_VERIFIED'],READY:['REMOTE_VERIFIED'],BLOCKED:['UNSTARTED','AUTHORIZING','REMOTE_STARTED','REMOTE_VERIFIED']};
   if(!job.checkpoint||!allowed[job.status].includes(job.checkpoint)||!Number.isSafeInteger(job.attempts)||job.attempts!<0||job.attempts!>MAX_PROVISION_ATTEMPTS||
    job.status==='PROCESSING'&&job.attempts!<1)throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
  }
 }
 return job;
}
/** No provider or cloud administration credentials in this API-side queue. */
export class FirestoreEvolutionProvisioning implements ProvisioningRequests{
 constructor(private readonly database?:Firestore){}
 private get db(){return this.database??getFirestore(ensureFirebaseAdminApp());}
 private ref(s:ProvisionScope){return this.db.collection(EVOLUTION_PROVISIONING_COLLECTION).doc(channelDocId(s.tenantId,s.unitId));}
 private binding(s:ProvisionScope){return this.db.collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId));}
 private meta(s:ProvisionScope){return this.db.collection('merchantWhatsAppConnections').doc(channelDocId(s.tenantId,s.unitId));}
 private phone(phone:string){return this.db.collection('evolutionPhoneReservations').doc(attendanceHash(phone));}
 private membership(id:string){return this.db.collection('users').doc(id);}
 async status(s:ProvisionScope):Promise<ProvisionView|null>{
  return this.db.runTransaction(async tx=>{
   const [row,b]=await Promise.all([tx.get(this.ref(s)),tx.get(this.binding(s))]);
   const job=validJob(s,row.data() as ProvisionRequest|undefined);
   if(job&&(!b.exists||b.get('tenantId')!==s.tenantId||b.get('unitId')!==s.unitId||b.get('instanceName')!==evolutionInstance(s.tenantId,s.unitId)))throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
   return job?provisionView(job):b.exists?null:'REQUIRED';
  },{readOnly:true});
 }
 async request(s:ProvisionScope,userId:string,raw:unknown):Promise<ProvisionView>{
  const phone=provisionPhone(raw),ref=this.ref(s),binding=this.binding(s);
  if(!/^[^/]{1,256}$/.test(userId))throw channelError('EVOLUTION_OWNER_REQUIRED');
  return this.db.runTransaction(async tx=>{
   const [existing,b,meta,claim,member]=await Promise.all([tx.get(ref),tx.get(binding),tx.get(this.meta(s)),tx.get(this.phone(phone)),tx.get(this.membership(userId))]);
   if(!member.exists||member.get('tenantId')!==s.tenantId||member.get('role')!=='OWNER'||member.get('status')!=='ACTIVE')throw channelError('EVOLUTION_OWNER_REQUIRED');
   if(meta.get('status')==='ACTIVE')throw channelError('EVOLUTION_META_ACTIVE_CONFLICT','CONFLICT');
   const prior=validJob(s,existing.data() as ProvisionRequest|undefined);
   if(prior){
    if(prior.expectedOwnerPhone!==phone)throw channelError('EVOLUTION_PROVISION_PHONE_CONFLICT','CONFLICT');
    return provisionView(prior);
   }
   // Never adopt, replace, or reset an existing legacy session automatically.
   if(b.exists)throw channelError('EVOLUTION_PROVISION_EXISTING_BINDING','CONFLICT');
   if(claim.exists)throw channelError('EVOLUTION_PHONE_OR_CHANNEL_CONFLICT','CONFLICT');
   const now=new Date().toISOString();
   tx.create(ref,{...s,userId,expectedOwnerPhone:phone,status:'PENDING',createdAt:now,updatedAt:now,leaseId:'',leaseUntil:0,checkpoint:'UNSTARTED',attempts:0} satisfies ProvisionRequest);
   // This authority is the existing Meta exclusion gate. No phone claim is
   // created until the actual QR scan and verified owner readback.
   tx.create(binding,{...s,instanceName:evolutionInstance(s.tenantId,s.unitId),status:'UNKNOWN',leaseId:'',leaseUntil:0,updatedAt:now});
   return 'PENDING';
  });
 }
 private async claim(s:ProvisionScope):Promise<ProvisionRequest|null>{
  const ref=this.ref(s),binding=this.binding(s);
  return this.db.runTransaction(async tx=>{
   const row=await tx.get(ref),job=validJob(s,row.data() as ProvisionRequest|undefined);
   if(!job||job.status!=='PENDING')return null;
   if((job.attempts??0)>=MAX_PROVISION_ATTEMPTS){tx.update(ref,{status:'BLOCKED',updatedAt:new Date().toISOString()});return null;}
   const [b,m,member,phone]=await Promise.all([tx.get(binding),tx.get(this.meta(s)),tx.get(this.membership(job.userId)),tx.get(this.phone(job.expectedOwnerPhone))]);
   if(!b.exists||b.get('tenantId')!==s.tenantId||b.get('unitId')!==s.unitId||b.get('instanceName')!==evolutionInstance(s.tenantId,s.unitId)||
    b.get('status')!=='UNKNOWN'||b.get('ownerPhone')||b.get('leaseUntil')!==0||b.get('outboundLeaseId')||evolutionReconciliationPending(b.get('reconciliationRequired'))||
    m.get('status')==='ACTIVE'||phone.exists||!member.exists||member.get('tenantId')!==s.tenantId||member.get('role')!=='OWNER'||member.get('status')!=='ACTIVE'){
    tx.update(ref,{status:'BLOCKED',updatedAt:new Date().toISOString()});return null;
   }
   const next={...job,status:'PROCESSING' as const,leaseId:randomUUID(),leaseUntil:Date.now()+PROVISION_LEASE_MS,updatedAt:new Date().toISOString(),checkpoint:'AUTHORIZING' as const,attempts:(job.attempts??0)+1};
   tx.update(ref,{status:next.status,leaseId:next.leaseId,leaseUntil:next.leaseUntil,updatedAt:next.updatedAt,checkpoint:next.checkpoint,attempts:next.attempts});return next;
  });
 }
 /** Fence the external write boundary, and record completion only after remote readback. */
 private async checkpoint(job:ProvisionRequest,from:ProvisionCheckpoint,to:ProvisionCheckpoint):Promise<boolean>{
  const ref=this.ref(job);
  return this.db.runTransaction(async tx=>{
   const current=validJob(job,(await tx.get(ref)).data() as ProvisionRequest|undefined);
   if(!current||current.status!=='PROCESSING'||current.leaseId!==job.leaseId||current.leaseUntil<=Date.now()||
    current.checkpoint!==from||current.userId!==job.userId||current.expectedOwnerPhone!==job.expectedOwnerPhone)return false;
   tx.update(ref,{checkpoint:to,updatedAt:new Date().toISOString()});return true;
  });
 }
 /** Expired jobs are never blindly replayed. Only a fenced pre-write interruption
  * or a completed remote phase with a fresh READ-ONLY verification may resume. */
 private async recoverExpired(s:ProvisionScope):Promise<{kind:'SKIP'|'REQUEUED'|'BLOCKED'}|{kind:'VERIFY';job:ProvisionRequest}>{
  const ref=this.ref(s);
  return this.db.runTransaction(async tx=>{
   const job=validJob(s,(await tx.get(ref)).data() as ProvisionRequest|undefined);
   const now=Date.now(),updatedAt=new Date(now).toISOString();
   if(!job||job.status!=='PROCESSING'||job.leaseUntil>now)return {kind:'SKIP'} as const;
   const canResume=Number.isSafeInteger(job.attempts)&&job.attempts!>=1&&job.attempts!<MAX_PROVISION_ATTEMPTS;
   if(canResume&&job.checkpoint==='AUTHORIZING'){
    tx.update(ref,{status:'PENDING',checkpoint:'UNSTARTED',leaseId:'',leaseUntil:0,updatedAt});
    return {kind:'REQUEUED'} as const;
   }
   if(canResume&&job.checkpoint==='REMOTE_VERIFIED'){
    const next={...job,leaseId:randomUUID(),leaseUntil:now+PROVISION_LEASE_MS,attempts:job.attempts!+1,updatedAt};
    tx.update(ref,{leaseId:next.leaseId,leaseUntil:next.leaseUntil,attempts:next.attempts,updatedAt});return {kind:'VERIFY',job:next} as const;
   }
   tx.update(ref,{status:'BLOCKED',leaseId:'',leaseUntil:0,updatedAt});
   return {kind:'BLOCKED'} as const;
  });
 }
 private async settle(job:ProvisionRequest,ready:boolean):Promise<boolean>{
  const ref=this.ref(job),binding=this.binding(job);
  return this.db.runTransaction(async tx=>{
   const [row,b,m,member,phone]=await Promise.all([tx.get(ref),tx.get(binding),tx.get(this.meta(job)),tx.get(this.membership(job.userId)),tx.get(this.phone(job.expectedOwnerPhone))]);
   const current=validJob(job,row.data() as ProvisionRequest|undefined);
   if(!current||current.status!=='PROCESSING'||current.leaseId!==job.leaseId||current.leaseUntil<=Date.now())return false;
   const ok=ready&&current.checkpoint==='REMOTE_VERIFIED'&&current.expectedOwnerPhone===job.expectedOwnerPhone&&current.userId===job.userId&&
    b.get('tenantId')===job.tenantId&&b.get('unitId')===job.unitId&&b.get('instanceName')===evolutionInstance(job.tenantId,job.unitId)&&
    b.get('status')==='UNKNOWN'&&b.get('leaseUntil')===0&&!b.get('ownerPhone')&&!b.get('outboundLeaseId')&&!evolutionReconciliationPending(b.get('reconciliationRequired'))&&
    m.get('status')!=='ACTIVE'&&!phone.exists&&member.get('tenantId')===job.tenantId&&member.get('role')==='OWNER'&&member.get('status')==='ACTIVE';
   const updatedAt=new Date().toISOString();
   tx.update(ref,{status:ok?'READY':'BLOCKED',leaseId:'',leaseUntil:0,updatedAt});
   if(ok)tx.update(binding,{status:'DISCONNECTED',updatedAt});
   return ok;
  });
 }
 /** One bounded cycle; ambiguous remote writes are never retried. */
 async runOnce(backend:ProvisioningBackend,authorize:(job:ProvisionRequest)=>Promise<void>){
  let ready=0,blocked=0;
  const expired=await this.db.collection(EVOLUTION_PROVISIONING_COLLECTION).where('status','==','PROCESSING').where('leaseUntil','<=',Date.now()).orderBy('leaseUntil').limit(5).get();
  for(const row of expired.docs){
   const raw=row.data() as ProvisionRequest,s={tenantId:raw.tenantId,unitId:raw.unitId};
   if(row.id!==channelDocId(s.tenantId,s.unitId))throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
   const result=await this.recoverExpired(s);
   if(result.kind==='BLOCKED'){blocked++;continue;}
   if(result.kind!=='VERIFY')continue;
   const job=result.job;
   let verified=false;
   try{
    if(!backend.verify)throw channelError('EVOLUTION_PROVISION_RECONCILIATION_REQUIRED');
    await authorize(job);
    await backend.verify(job);
    await authorize(job);
    verified=true;
   }catch{/* No write to remote resources during recovery. */}
   if(await this.settle(job,verified))ready++;else blocked++;
  }
  const rows=await this.db.collection(EVOLUTION_PROVISIONING_COLLECTION).where('status','==','PENDING').limit(5).get();
  for(const row of rows.docs){
   const raw=row.data() as ProvisionRequest,s={tenantId:raw.tenantId,unitId:raw.unitId};
   if(row.id!==channelDocId(s.tenantId,s.unitId))throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
   const job=await this.claim(s);if(!job)continue;
   let verified=false;
   try{
    await authorize(job);
    // A stale worker cannot start an external mutation after a recovery CAS.
    if(!await this.checkpoint(job,'AUTHORIZING','REMOTE_STARTED'))continue;
    await backend.ensure(job);
    if(!await this.checkpoint(job,'REMOTE_STARTED','REMOTE_VERIFIED'))continue;
    await authorize(job);verified=true;
   }catch{/* Fail closed; no blind replay of an ambiguous remote mutation. */}
   if(await this.settle(job,verified))ready++;else blocked++;
  }
  return {ready,blocked};
 }
}
