import {randomUUID} from 'node:crypto';
import {getFirestore,type Firestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {channelDocId,channelError,evolutionReconciliationPending} from './whatsappConnections';
import {evolutionInstance} from './evolutionClient';
import {attendanceHash} from './evolutionAttendance';

export type ProvisionScope={tenantId:string;unitId:string};
export type ProvisionStatus='PENDING'|'PROCESSING'|'READY'|'BLOCKED';
export type ProvisionView='REQUIRED'|'PENDING'|'READY'|'BLOCKED';
export interface ProvisionRequest extends ProvisionScope{
 userId:string;expectedOwnerPhone:string;status:ProvisionStatus;
 createdAt:string;updatedAt:string;leaseId:string;leaseUntil:number;
}
export interface ProvisioningRequests{
 status(scope:ProvisionScope):Promise<ProvisionView|null>;
 request(scope:ProvisionScope,userId:string,phone:unknown):Promise<ProvisionView>;
}
export interface ProvisioningBackend{
 ensure(request:ProvisionRequest):Promise<void>;
}
export const EVOLUTION_PROVISIONING_COLLECTION='evolutionProvisioningRequests';
export function provisionPhone(phone:unknown):string{
 if(typeof phone!=='string'||!/^55[1-9][0-9]{9,10}$/.test(phone))throw channelError('EVOLUTION_PROVISION_PHONE_INVALID','VALIDATION');
 return phone;
}
export function provisionView(job:ProvisionRequest,now=Date.now()):ProvisionView{
 if(job.status==='READY')return 'READY';
 if(job.status==='BLOCKED'||job.status==='PROCESSING'&&job.leaseUntil<=now)return 'BLOCKED';
 return 'PENDING';
}
function validJob(scope:ProvisionScope,job:ProvisionRequest|undefined):ProvisionRequest|undefined{
 if(job&&(job.tenantId!==scope.tenantId||job.unitId!==scope.unitId||
  !['PENDING','PROCESSING','READY','BLOCKED'].includes(job.status)||
  typeof job.userId!=='string'||!/^[^/]{1,256}$/.test(job.userId)||
  !Number.isSafeInteger(job.leaseUntil)||typeof job.leaseId!=='string'))
  throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
 if(job)provisionPhone(job.expectedOwnerPhone);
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
   tx.create(ref,{...s,userId,expectedOwnerPhone:phone,status:'PENDING',createdAt:now,updatedAt:now,leaseId:'',leaseUntil:0} satisfies ProvisionRequest);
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
   const [b,m,member,phone]=await Promise.all([tx.get(binding),tx.get(this.meta(s)),tx.get(this.membership(job.userId)),tx.get(this.phone(job.expectedOwnerPhone))]);
   if(!b.exists||b.get('tenantId')!==s.tenantId||b.get('unitId')!==s.unitId||b.get('instanceName')!==evolutionInstance(s.tenantId,s.unitId)||
    b.get('status')!=='UNKNOWN'||b.get('ownerPhone')||b.get('leaseUntil')!==0||b.get('outboundLeaseId')||evolutionReconciliationPending(b.get('reconciliationRequired'))||
    m.get('status')==='ACTIVE'||phone.exists||!member.exists||member.get('tenantId')!==s.tenantId||member.get('role')!=='OWNER'||member.get('status')!=='ACTIVE'){
    tx.update(ref,{status:'BLOCKED',updatedAt:new Date().toISOString()});return null;
   }
   const next={...job,status:'PROCESSING' as const,leaseId:randomUUID(),leaseUntil:Date.now()+180000,updatedAt:new Date().toISOString()};
   tx.update(ref,{status:next.status,leaseId:next.leaseId,leaseUntil:next.leaseUntil,updatedAt:next.updatedAt});return next;
  });
 }
 private async settle(job:ProvisionRequest,ready:boolean):Promise<void>{
  const ref=this.ref(job),binding=this.binding(job);
  await this.db.runTransaction(async tx=>{
   const [row,b,m,member,phone]=await Promise.all([tx.get(ref),tx.get(binding),tx.get(this.meta(job)),tx.get(this.membership(job.userId)),tx.get(this.phone(job.expectedOwnerPhone))]);
   const current=validJob(job,row.data() as ProvisionRequest|undefined);
   if(!current||current.status!=='PROCESSING'||current.leaseId!==job.leaseId)throw channelError('EVOLUTION_PROVISION_LEASE_MISMATCH','CONFLICT');
   const ok=ready&&current.leaseUntil>Date.now()&&current.expectedOwnerPhone===job.expectedOwnerPhone&&current.userId===job.userId&&
    b.get('tenantId')===job.tenantId&&b.get('unitId')===job.unitId&&b.get('instanceName')===evolutionInstance(job.tenantId,job.unitId)&&
    b.get('status')==='UNKNOWN'&&b.get('leaseUntil')===0&&!b.get('ownerPhone')&&!b.get('outboundLeaseId')&&!evolutionReconciliationPending(b.get('reconciliationRequired'))&&
    m.get('status')!=='ACTIVE'&&!phone.exists&&member.get('tenantId')===job.tenantId&&member.get('role')==='OWNER'&&member.get('status')==='ACTIVE';
   const updatedAt=new Date().toISOString();
   tx.update(ref,{status:ok?'READY':'BLOCKED',leaseId:'',leaseUntil:0,updatedAt});
   if(ok)tx.update(binding,{status:'DISCONNECTED',updatedAt});
  });
 }
 /** One bounded cycle; exceptions never cause blind provider writes or retries. */
 async runOnce(backend:ProvisioningBackend,authorize:(job:ProvisionRequest)=>Promise<void>){
  const rows=await this.db.collection(EVOLUTION_PROVISIONING_COLLECTION).where('status','==','PENDING').limit(5).get();
  let ready=0,blocked=0;
  for(const row of rows.docs){
   const raw=row.data() as ProvisionRequest;
   const s={tenantId:raw.tenantId,unitId:raw.unitId};
   if(row.id!==channelDocId(s.tenantId,s.unitId))throw channelError('EVOLUTION_PROVISION_SCOPE_MISMATCH');
   const job=await this.claim(s);if(!job){blocked++;continue;}
   let verified=false;
   try{await authorize(job);await backend.ensure(job);await authorize(job);verified=true;}catch{/* No blind retries of an ambiguous remote mutation. */}
   await this.settle(job,verified);
   if(await this.status(s)==='READY')ready++;else blocked++;
  }
  return {ready,blocked};
 }
}
