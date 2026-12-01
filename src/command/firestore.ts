import {getFirestore,Timestamp,type Firestore,type DocumentSnapshot} from 'firebase-admin/firestore';
import {readQuotaTenantInTransaction} from '../plans/quotaFirestore';
import {createHash} from 'node:crypto';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {COMMAND_READ_LIMITS,type CommandReadNonceStore,type CommandReadRepository} from './contracts';
import {commandFailure,commandId,commandIso} from './security';

const defaultDb=()=>getFirestore(ensureFirebaseAdminApp());
export class FirestoreCommandReadRepository implements CommandReadRepository {
 constructor(private readonly database:()=>Firestore=defaultDb){}
 private tenants(ids:readonly string[]){if(ids.length<1||ids.length>COMMAND_READ_LIMITS.maxLocalTenants||!ids.every(commandId)||new Set(ids).size!==ids.length)commandFailure('COMMAND_READ_SOURCE_INVALID');}
 private verifyTenants(ids:readonly string[],rows:readonly DocumentSnapshot[]){
  if(rows.length!==ids.length)commandFailure('COMMAND_READ_SOURCE_INVALID');
  for(let i=0;i<ids.length;i++){
   const row=rows[i];
   if(!row.exists||row.id!==ids[i]||row.get('id')!==ids[i]||row.get('tenantId')!==undefined&&row.get('tenantId')!==ids[i])commandFailure('COMMAND_READ_TENANT_UNAVAILABLE');
  }
 }
 async quotas(tenantIds:readonly string[],now:number){
  this.tenants(tenantIds);const db=this.database();
  return db.runTransaction(async tx=>{const rows=[];for(const id of tenantIds)rows.push(await readQuotaTenantInTransaction(db,tx,id,now));return rows;});
 }
 async subscriptions(tenantIds:readonly string[]){
  this.tenants(tenantIds);const db=this.database(),rows=await db.getAll(...tenantIds.map(id=>db.collection('tenants').doc(id)),...tenantIds.map(id=>db.collection('subscriptions').doc(id)));
  this.verifyTenants(tenantIds,rows.slice(0,tenantIds.length));
  return rows.slice(tenantIds.length).map((row,i)=>({tenantId:tenantIds[i],subscription:row.exists?row.data()??null:null}));
 }
 async usage(tenantIds:readonly string[],start:string,asOf:string,maxEvents:number):Promise<readonly unknown[]>{
  this.tenants(tenantIds);
  if(!commandIso(start)||!commandIso(asOf)||start>asOf||!Number.isSafeInteger(maxEvents)||maxEvents<1||maxEvents>COMMAND_READ_LIMITS.maxUsageEvents)commandFailure('COMMAND_READ_SOURCE_INVALID');
  const db=this.database(),result:unknown[]=[];
  this.verifyTenants(tenantIds,await db.getAll(...tenantIds.map(id=>db.collection('tenants').doc(id))));
  // One exact-tenant query at a time bounds total materialized records to the
  // advertised global limit plus one. No collection-wide scans or totals from
  // a partial page, and no dependency on a client-supplied tenant selector.
  for(const tenantId of tenantIds){
   const page=await db.collection('cognitiveUsageEvents').where('tenantId','==',tenantId).where('occurredAt','>=',start).where('occurredAt','<=',asOf).orderBy('occurredAt','asc').limit(maxEvents-result.length+1).get();
   result.push(...page.docs.map(row=>row.data()));
   if(result.length>maxEvents)commandFailure('COMMAND_READ_CAPACITY_EXCEEDED');
  }
  return result;
 }
}

export class FirestoreCommandReadNonceStore implements CommandReadNonceStore {
 constructor(private readonly database:()=>Firestore=defaultDb){}
 async claim(bindingId:string,nonce:string,acceptedAtMs:number,retainUntilMs:number):Promise<boolean>{
  if(!/^[a-f0-9]{64}$/.test(bindingId)||!/^[a-f0-9]{32}$/.test(nonce)||!Number.isSafeInteger(acceptedAtMs)||!Number.isSafeInteger(retainUntilMs)||retainUntilMs<acceptedAtMs+330000)commandFailure('COMMAND_READ_AUTH_DENIED',401);
  const id=createHash('sha256').update(JSON.stringify([bindingId,nonce])).digest('hex');
  try{
   await this.database().collection('commandReadNonces').doc(id).create({bindingId,acceptedAt:Timestamp.fromMillis(acceptedAtMs),expiresAt:Timestamp.fromMillis(retainUntilMs)});
   return true;
  }catch(error){
   if(error&&typeof error==='object'&&'code' in error&&(error.code===6||error.code==='already-exists'))return false;
   throw error;
  }
 }
}
