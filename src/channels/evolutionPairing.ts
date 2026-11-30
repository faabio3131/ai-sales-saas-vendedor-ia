import {randomUUID} from 'node:crypto';
import {getFirestore,FieldValue} from 'firebase-admin/firestore';
import {Router,type Request} from 'express';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';
import {FirestoreBusinessProfileRepository} from '../business/firestoreRepository';
import {FeatureEntitlementService} from '../plans/service';
import {FirestoreSubscriptionRepository} from '../plans/firestoreRepository';
import type {TenantContext} from '../types/contracts';
import {channelDocId,channelError,evolutionReconciliationPending,FirestoreWhatsAppConnectionStore} from './whatsappConnections';
import {EvolutionV2Client,GoogleEvolutionVault,evolutionInstance,evolutionTokenEqual,evolutionEventId,
 type EvolutionVault} from './evolutionClient';
import {stageEvolutionAttendance} from './evolutionAttendanceStore';
import {attendanceHash,sameAttendanceSession,validSessionEpoch} from './evolutionAttendance';
import {takeEvolutionConversation} from './evolutionHandoff';
import {FirestoreEvolutionProvisioning,EVOLUTION_PROVISIONING_COLLECTION,provisionPhone,type ProvisioningRequests,type ProvisionView} from './evolutionProvisioning';

export type EvolutionStatus='DISABLED'|'NOT_PROVISIONED'|'DISCONNECTED'|'PAIRING'|'CONNECTED'|'UNKNOWN';
export type EvolutionOverview={status:EvolutionStatus;connected:boolean;qrCode?:string;expiresInSeconds?:number;commercialEnabled:false;reconciliationRequired?:boolean;selfService?:ProvisionView;confirmationAvailable?:true};
type Scope={tenantId:string;unitId:string};
type LifecyclePurpose='connect'|'confirm'|'logout'|'maintenance';
type LogoutEvidence={kind:'PROVIDER_RECEIPT_AND_CLOSE';operationId:string;instanceName:string;ownerPhoneHash:string;verifiedAt:string};
type Binding=Scope&{instanceName:string;status:EvolutionStatus;leaseId:string;leaseUntil:number;updatedAt:string;ownerPhone?:string;reconciliationRequired?:boolean;outboundLeaseId?:string;outboundLeaseUntil?:number;leasePurpose?:LifecyclePurpose;sessionEpoch?:string;sessionStartedAt?:string;logoutEvidence?:LogoutEvidence};
type VerifiedIngressSession={ownerPhone:string;sessionEpoch?:string;sessionStartedAt?:string};
export interface EvolutionStore{
 acquire(s:Scope,leaseId:string,requireExclusive?:boolean,purpose?:'connect'|'confirm'|'logout'):Promise<boolean>;
 finish(s:Scope,leaseId:string,status?:EvolutionStatus,ownerPhone?:string):Promise<void>;
 get(s:Scope):Promise<Binding|null>;
 persist(s:Scope,id:string,event:EvolutionInbound,verified?:VerifiedIngressSession):Promise<boolean>;
}
function db(){return getFirestore(ensureFirebaseAdminApp());}
function scopeRef(s:Scope){return db().collection('merchantEvolutionConnections').doc(channelDocId(s.tenantId,s.unitId));}
function assertBinding(s:Scope,b:Binding|undefined):void{
 if(b&&(b.tenantId!==s.tenantId||b.unitId!==s.unitId||b.instanceName!==evolutionInstance(s.tenantId,s.unitId)))
  throw channelError('EVOLUTION_BINDING_MISMATCH');
}
export class FirestoreEvolutionStore implements EvolutionStore{
 async get(s:Scope){const b=(await scopeRef(s).get()).data() as Binding|undefined;assertBinding(s,b);return b??null;}
 async acquire(s:Scope,leaseId:string,requireExclusive=true,purpose?:'connect'|'confirm'|'logout'){
  const ref=scopeRef(s);return db().runTransaction(async tx=>{
   const [bindingRow,provision]=await Promise.all([tx.get(ref),tx.get(db().collection(EVOLUTION_PROVISIONING_COLLECTION).doc(channelDocId(s.tenantId,s.unitId)))]);
   const b=bindingRow.data() as Binding|undefined;assertBinding(s,b);
   if(provision.exists&&(!b||provision.get('tenantId')!==s.tenantId||provision.get('unitId')!==s.unitId||provision.get('status')!=='READY'))throw channelError('EVOLUTION_PROVISION_RECONCILIATION_REQUIRED','CONFLICT');
   if(b&&(b.leaseUntil>Date.now()||b.outboundLeaseId))throw channelError('EVOLUTION_BUSY','CONFLICT');
   // Reject a stale/repeated disconnect without writing UNKNOWN or calling the provider.
   // Missing local state is not a receipt of remote revocation.
   if(purpose==='logout'&&(!b||b.status==='DISCONNECTED'&&!b.ownerPhone&&!evolutionReconciliationPending(b.reconciliationRequired)))
    throw channelError('EVOLUTION_NO_ACTIVE_BINDING','CONFLICT');
   if(requireExclusive){
    const meta=await tx.get(db().collection('merchantWhatsAppConnections').doc(channelDocId(s.tenantId,s.unitId)));
    if(meta.get('status')==='ACTIVE')throw channelError('EVOLUTION_META_ACTIVE_CONFLICT','CONFLICT');
   }
   // Preserve confirmed active state. An operation from a closed/new binding can
   // change the remote session before settlement; UNKNOWN blocks Meta even after a crash.
   const status:EvolutionStatus=b?.status==='CONNECTED'||b?.status==='PAIRING'?b.status:'UNKNOWN';
   // A lifecycle lease excludes reserved sends. Keep a sticky per-unit pause
   // across reconnection and confirmation; only verified logout may clear it.
   const pause=evolutionReconciliationPending(b?.reconciliationRequired)||purpose==='logout'||
    (!!b?.ownerPhone&&(purpose==='connect'||purpose==='confirm'&&b.status!=='CONNECTED'));
   const next:Binding={...b,...s,instanceName:evolutionInstance(s.tenantId,s.unitId),status,
    ...(pause?{reconciliationRequired:true}:{}),leaseId,leasePurpose:purpose??'maintenance',leaseUntil:Date.now()+120000,updatedAt:new Date().toISOString()};
   // Evidence from a previous logout must never authorize a later session change.
   delete next.logoutEvidence;
   tx.set(ref,next);
   return pause;
  });
 }
 async finish(s:Scope,leaseId:string,status?:EvolutionStatus,ownerPhone?:string){
  const ref=scopeRef(s);await db().runTransaction(async tx=>{
   const b=(await tx.get(ref)).data() as Binding|undefined;assertBinding(s,b);
   if(!b||b.leaseId!==leaseId||b.leaseUntil<=Date.now())throw channelError('EVOLUTION_LEASE_EXPIRED','CONFLICT');
   if(status==='CONNECTED'){
    if(!ownerPhone||!/^55[1-9][0-9]{9,10}$/.test(ownerPhone))throw channelError('EVOLUTION_OWNER_UNVERIFIED');
    const phone=db().collection('evolutionPhoneReservations').doc(attendanceHash(ownerPhone));
    const meta=db().collection('merchantWhatsAppConnections').doc(channelDocId(s.tenantId,s.unitId));
    const [claim,other]=await Promise.all([tx.get(phone),tx.get(meta)]);
    if(claim.exists&&(claim.get('tenantId')!==s.tenantId||claim.get('unitId')!==s.unitId)||
     b.ownerPhone&&b.ownerPhone!==ownerPhone||other.get('status')==='ACTIVE')throw channelError('EVOLUTION_PHONE_OR_CHANNEL_CONFLICT','CONFLICT');
    tx.set(phone,{...s,instanceName:b.instanceName,ownerPhone,verifiedAt:new Date().toISOString()});
   }
   // DISCONNECTED requires the explicit logout lifecycle lease. The service
   // reaches this settlement only after the validated provider receipt/readback.
   if(status==='DISCONNECTED'&&b.leasePurpose!=='logout')
    throw channelError('EVOLUTION_LOGOUT_UNCONFIRMED','CONFLICT');
   if(status==='DISCONNECTED'&&b.ownerPhone){
    const phone=db().collection('evolutionPhoneReservations').doc(attendanceHash(b.ownerPhone));
    const claim=await tx.get(phone);
    if(!claim.exists||claim.get('tenantId')!==s.tenantId||claim.get('unitId')!==s.unitId||
      claim.get('instanceName')!==b.instanceName||claim.get('ownerPhone')!==b.ownerPhone)
     throw channelError('EVOLUTION_PHONE_OR_CHANNEL_CONFLICT','CONFLICT');
    tx.delete(phone);
   }
   const updatedAt=new Date().toISOString();
   // Evidence records the provider contract, not a claim of real-device
   // revocation. Never record the old phone or token in this evidence.
   const logoutEvidence:LogoutEvidence|undefined=status==='DISCONNECTED'&&b.ownerPhone?
    {kind:'PROVIDER_RECEIPT_AND_CLOSE',operationId:leaseId,instanceName:b.instanceName,ownerPhoneHash:attendanceHash(b.ownerPhone),verifiedAt:updatedAt}:undefined;
   const preserveEpoch=!!b.ownerPhone&&validSessionEpoch(b.sessionEpoch)&&typeof b.sessionStartedAt==='string'&&Number.isFinite(Date.parse(b.sessionStartedAt));
   tx.update(ref,{...(status===undefined?{}:{status}),leaseId:'',leaseUntil:0,leasePurpose:FieldValue.delete(),updatedAt,
    ...(status==='DISCONNECTED'?{ownerPhone:FieldValue.delete(),reconciliationRequired:FieldValue.delete(),sessionEpoch:FieldValue.delete(),sessionStartedAt:FieldValue.delete(),
     logoutEvidence:logoutEvidence??FieldValue.delete()}:
     {...(ownerPhone?{ownerPhone}:{}),...(status==='CONNECTED'?{sessionEpoch:preserveEpoch?b.sessionEpoch!:randomUUID(),sessionStartedAt:preserveEpoch?b.sessionStartedAt!:updatedAt}:{}),
      ...(status==='UNKNOWN'&&b.ownerPhone?{reconciliationRequired:true}:{})})});
  });
 }
 async persist(s:Scope,id:string,event:EvolutionInbound,verified?:VerifiedIngressSession){
  const database=db(),ref=database.collection('evolutionInboundInbox').doc(evolutionEventId(s.tenantId,s.unitId,id));
  const binding=scopeRef(s);
  return database.runTransaction(async tx=>{
   const [prior,row]=await Promise.all([tx.get(ref),tx.get(binding)]);
   const b=row.data() as Binding|undefined;assertBinding(s,b);
   if(!b||!b.ownerPhone||b.ownerPhone===event.sender)throw channelError('EVOLUTION_SESSION_NOT_VERIFIED');
   if(b.status!=='CONNECTED'||evolutionReconciliationPending(b.reconciliationRequired)||b.leaseUntil>Date.now())throw channelError('EVOLUTION_SESSION_BUSY','CONFLICT');
   if(verified&&(b.ownerPhone!==verified.ownerPhone||!sameAttendanceSession(b.sessionEpoch,verified.sessionEpoch)||b.sessionStartedAt!==verified.sessionStartedAt))throw channelError('EVOLUTION_INGRESS_SESSION_CHANGED','CONFLICT');
   if(verified&&b.sessionEpoch!==undefined&&!inVerifiedSession(event.occurredAt,b.sessionStartedAt))throw channelError('EVOLUTION_EVENT_BEFORE_SESSION','VALIDATION');
   if(prior.exists){
    if(prior.get('tenantId')!==s.tenantId||prior.get('unitId')!==s.unitId||
     prior.get('externalMessageId')!==id||prior.get('sender')!==event.sender||prior.get('text')!==event.text||prior.get('occurredAt')!==event.occurredAt)throw channelError('EVOLUTION_INBOX_CONFLICT','CONFLICT');
    return false;
   }
   const claim=await tx.get(database.collection('evolutionPhoneReservations').doc(attendanceHash(b.ownerPhone)));
   const meta=await tx.get(database.collection('merchantWhatsAppConnections').doc(channelDocId(s.tenantId,s.unitId)));
   if(!claim.exists||claim.get('tenantId')!==s.tenantId||claim.get('unitId')!==s.unitId||meta.get('status')==='ACTIVE')
    throw channelError('EVOLUTION_PHONE_OR_CHANNEL_CONFLICT');
   if(id!==event.externalMessageId)throw channelError('EVOLUTION_EVENT_SCOPE_MISMATCH');
   await stageEvolutionAttendance(database,tx,s,event,Date.now(),b.sessionEpoch);
   return true;
  });
 }
}
export interface EvolutionInbound{externalMessageId:string;sender:string;text:string;occurredAt:string;}
/** Provider timestamps have second precision. Ignore the pairing second itself:
 * we cannot prove whether an event in that second predates the verified session. */
export function inVerifiedSession(occurredAt:string,startedAt:unknown):boolean{
 const occurred=Date.parse(occurredAt),start=typeof startedAt==='string'?Date.parse(startedAt):NaN;
 return Number.isFinite(occurred)&&Number.isFinite(start)&&occurred>Math.floor(start/1000)*1000;
}
function record(value:unknown):Record<string,unknown>|null{return value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:null;}
const individual=/^([1-9][0-9]{9,14})@s\.whatsapp\.net$/;
export function parseEvolutionInbound(body:unknown,instance:string,now=Date.now()):EvolutionInbound[]{
 const root=record(body);
 if(!root||root.instance!==instance)throw channelError('EVOLUTION_EVENT_SCOPE_MISMATCH');
 if(root.event==='messages.update'||root.event==='MESSAGES_UPDATE')return [];
 if(root.event!=='messages.upsert'&&root.event!=='MESSAGES_UPSERT')throw channelError('EVOLUTION_EVENT_UNSUPPORTED','VALIDATION');
 const rows=Array.isArray(root.data)?root.data:[root.data];
 if(rows.length>50)throw channelError('EVOLUTION_EVENT_LIMIT','VALIDATION');
 const result:EvolutionInbound[]=[];
 for(const raw of rows){
  const row=record(raw),key=record(row?.key),msg=record(row?.message);
  if(!row||!key||!msg||key.fromMe!==false||typeof key.id!=='string'||!/^[A-Za-z0-9_-]{1,200}$/.test(key.id))continue;
  const jid=typeof key.remoteJid==='string'?key.remoteJid:'';
  // LID without authoritative telephone mapping, broadcasts and groups fail closed.
  const phone=individual.exec(jid)?.[1];
  if(!phone)continue;
  if(typeof key.remoteJidAlt==='string'&&individual.test(key.remoteJidAlt)&&key.remoteJidAlt!==jid)continue;
  const text=msg.conversation??record(msg.extendedTextMessage)?.text;
  const timestamp=typeof row.messageTimestamp==='number'?row.messageTimestamp:
   typeof row.messageTimestamp==='string'&&/^[0-9]{10}$/.test(row.messageTimestamp)?Number(row.messageTimestamp):NaN;
  if(typeof text!=='string'||!text.trim()||text.length>4096||!Number.isSafeInteger(timestamp)||
   timestamp*1000<now-24*3600000||timestamp*1000>now+300000)continue;
  result.push({externalMessageId:key.id,sender:phone,text:text.trim(),occurredAt:new Date(timestamp*1000).toISOString()});
 }
 return result;
}
type Client=Pick<EvolutionV2Client,'state'|'configureWebhook'|'verifyWebhook'|'qr'|'logout'|'ownerPhone'>&Partial<Pick<EvolutionV2Client,'verifyPrivatePairingSettings'>>;
type Dependencies={
 store:EvolutionStore;vault:EvolutionVault;client:Client;
 authorizeUnit:(s:Scope,requirePlan:boolean)=>Promise<void>;
 metaActive:(s:Scope)=>Promise<boolean>;pairingEnabled:()=>boolean;inboundEnabled:()=>boolean;
 callback:(s:Scope)=>string;
 provisioning?:ProvisioningRequests;
 selfServiceEnabled?:()=>boolean;
};
function overview(status:EvolutionStatus,pause=false):EvolutionOverview{return {status,connected:status==='CONNECTED',commercialEnabled:false,...(pause?{reconciliationRequired:true}:{})};}
export class EvolutionPairingService{
 constructor(private readonly deps:Dependencies){}
 private async scope(ctx:TenantContext|undefined,u:string,requirePlan=true):Promise<Scope>{
  if(!ctx?.userId||ctx.role!=='OWNER')throw channelError('EVOLUTION_OWNER_REQUIRED');
  const s={tenantId:ctx.tenantId,unitId:u};channelDocId(s.tenantId,s.unitId);
  await this.deps.authorizeUnit(s,requirePlan);
  return s;
 }
 private async credential(s:Scope){return this.deps.vault.load(s.tenantId,s.unitId);}
 private provisioningOverview(state:ProvisionView):EvolutionOverview{return {...overview('NOT_PROVISIONED'),selfService:state};}
 private async provisioningState(s:Scope):Promise<ProvisionView|null>{
  if(!this.deps.provisioning)return null;
  const state=await this.deps.provisioning.status(s);
  // Existing pending jobs remain guarded even if creation of new jobs is disabled.
  return state==='REQUIRED'&&this.deps.selfServiceEnabled?.()!==true?null:state;
 }
 private async releaseAfterFailure(s:Scope,lease:string){
  // A settlement failure must never erase the original provider failure or unlock Meta.
  try{await this.deps.store.finish(s,lease);}catch{/* expired/failed lease remains conservative */}
 }
 async status(ctx:TenantContext|undefined,u:string):Promise<EvolutionOverview>{
  const s=await this.scope(ctx,u,false);
  if(!this.deps.pairingEnabled())return overview('DISABLED');
  const provision=await this.provisioningState(s);
  if(provision&&provision!=='READY')return this.provisioningOverview(provision);
  const c=await this.credential(s);if(!c){if(provision==='READY')throw channelError('EVOLUTION_VAULT_UNAVAILABLE','PROVIDER');return overview('NOT_PROVISIONED');}
  const binding=await this.deps.store.get(s);
  const pause=evolutionReconciliationPending(binding?.reconciliationRequired);
  const selfService=provision==='READY'?{selfService:provision}:{};
  if(binding&&binding.leaseUntil>Date.now())return {...overview('PAIRING',pause),...selfService};
  const state=await this.deps.client.state(c);
  if(state==='open'){
   if(!binding||binding.status!=='CONNECTED'){
    // Read-only hint: remote open is NOT a verified owner or connected session.
    // Only a fresh self-service pairing without a reconciliation/outbound fence
    // can be automatically confirmed through the existing authorized POST.
    const ready=provision==='READY'&&binding?.status==='PAIRING'&&!pause&&!binding.outboundLeaseId;
    return {...overview('PAIRING',pause),...selfService,...(ready?{confirmationAvailable:true as const}:{})};
   }
   if(await this.deps.client.ownerPhone(c)!==binding.ownerPhone)throw channelError('EVOLUTION_OWNER_UNVERIFIED');
   await this.deps.client.verifyWebhook(c,this.deps.callback(s));
   return {...overview('CONNECTED',pause),...selfService};
  }
  const waiting=provision==='READY'&&binding?.status==='PAIRING'&&!pause;
  return {...overview(state==='connecting'||waiting?'PAIRING':binding&&binding.status!=='DISCONNECTED'?'UNKNOWN':'DISCONNECTED',pause),...selfService};
 }
 async connect(ctx:TenantContext|undefined,u:string,phone?:unknown):Promise<EvolutionOverview>{
  const s=await this.scope(ctx,u);
  if(!this.deps.pairingEnabled())return overview('DISABLED');
  if(await this.deps.metaActive(s))throw channelError('EVOLUTION_META_ACTIVE_CONFLICT','CONFLICT');
  const provision=await this.provisioningState(s);
  if(provision==='REQUIRED'){
   if(phone===undefined)return this.provisioningOverview('REQUIRED');
   return this.provisioningOverview(await this.deps.provisioning!.request(s,ctx!.userId!,provisionPhone(phone)));
  }
  if(provision&&provision!=='READY')return this.provisioningOverview(provision);
  const c=await this.credential(s);if(!c){if(provision==='READY')throw channelError('EVOLUTION_VAULT_UNAVAILABLE','PROVIDER');return overview('NOT_PROVISIONED');}
  if(phone!==undefined&&provisionPhone(phone)!==c.expectedOwnerPhone)throw channelError('EVOLUTION_PROVISION_PHONE_CONFLICT','CONFLICT');
  const lease=randomUUID();const pause=await this.deps.store.acquire(s,lease,true,'connect');
  try{
   if(provision==='READY'){
    if(!this.deps.client.verifyPrivatePairingSettings)throw channelError('EVOLUTION_PROVISION_RECONCILIATION_REQUIRED','CONFLICT');
    await this.deps.client.verifyPrivatePairingSettings(c);
   }
   await this.deps.client.configureWebhook(c,this.deps.callback(s));
   const state=await this.deps.client.state(c);
   if(state==='open'){
    const ownerPhone=await this.deps.client.ownerPhone(c);
    await this.deps.store.finish(s,lease,'CONNECTED',ownerPhone);return overview('CONNECTED',pause);
   }
   const qrCode=await this.deps.client.qr(c);
   await this.deps.store.finish(s,lease,'PAIRING');
   return {...overview('PAIRING',pause),qrCode,expiresInSeconds:30,...(provision==='READY'?{selfService:provision}:{})};
  }catch(e){await this.releaseAfterFailure(s,lease);throw e;}
 }
 async confirm(ctx:TenantContext|undefined,u:string):Promise<EvolutionOverview>{
  const s=await this.scope(ctx,u);
  if(!this.deps.pairingEnabled())return overview('DISABLED');
  if(await this.deps.metaActive(s))throw channelError('EVOLUTION_META_ACTIVE_CONFLICT','CONFLICT');
  const provision=await this.provisioningState(s);if(provision&&provision!=='READY')return this.provisioningOverview(provision);
  const c=await this.credential(s);if(!c)return overview('NOT_PROVISIONED');
  const lease=randomUUID();const pause=await this.deps.store.acquire(s,lease,true,'confirm');
  try{
   const state=await this.deps.client.state(c);
   if(state==='open'){
    if(provision==='READY'){
     if(!this.deps.client.verifyPrivatePairingSettings)throw channelError('EVOLUTION_PROVISION_RECONCILIATION_REQUIRED','CONFLICT');
     await this.deps.client.verifyPrivatePairingSettings(c);
    }
    await this.deps.client.verifyWebhook(c,this.deps.callback(s));
    const ownerPhone=await this.deps.client.ownerPhone(c);
    await this.deps.store.finish(s,lease,'CONNECTED',ownerPhone);return overview('CONNECTED',pause);
   }
   // A closed observation is not an explicit logout; it could be a transient loss of connection.
   const status=state==='connecting'?'PAIRING':'UNKNOWN';
   await this.deps.store.finish(s,lease,status);
   return overview(status,pause||evolutionReconciliationPending((await this.deps.store.get(s))?.reconciliationRequired));
  }catch(e){await this.releaseAfterFailure(s,lease);throw e;}
 }
 async disconnect(ctx:TenantContext|undefined,u:string):Promise<EvolutionOverview>{
  const s=await this.scope(ctx,u,false);
  if(!this.deps.pairingEnabled())return overview('DISABLED');
  const provision=await this.provisioningState(s);if(provision&&provision!=='READY')return this.provisioningOverview(provision);
  const c=await this.credential(s);if(!c)return overview('NOT_PROVISIONED');
  const lease=randomUUID();await this.deps.store.acquire(s,lease,false,'logout');
  try{
   await this.deps.client.logout(c);
   // logout() requires a successful remote operation plus scoped close readback.
   await this.deps.store.finish(s,lease,'DISCONNECTED');return overview('DISCONNECTED');
  }catch(e){
   if(e instanceof ApplicationError&&['EVOLUTION_LOGOUT_RECONCILIATION_REQUIRED','EVOLUTION_LOGOUT_UNCONFIRMED'].includes(e.code)){
    // A close observation after HTTP 400 or an incomplete receipt is ambiguous.
    // Keep ownerPhone/reservation and Meta exclusion; only settle the operation lease.
    try{await this.deps.store.finish(s,lease,'UNKNOWN');}
    catch{await this.releaseAfterFailure(s,lease);}
   }else await this.releaseAfterFailure(s,lease);
   throw e;
  }
 }
 async inbound(t:string,u:string,auth:unknown,body:unknown):Promise<{accepted:number;duplicates:number}>{
  const s={tenantId:t,unitId:u};channelDocId(t,u);
  if(!this.deps.pairingEnabled()||!this.deps.inboundEnabled()||typeof auth!=='string'||!/^[A-Za-z0-9_=-]{32,256}$/.test(auth))
   throw channelError('EVOLUTION_INBOUND_DISABLED');
  const existing=await this.deps.store.get(s);
  if(!existing)throw channelError('EVOLUTION_SESSION_NOT_VERIFIED');
  const c=await this.credential(s);
  if(!c||!evolutionTokenEqual(auth,c.webhookToken))throw channelError('EVOLUTION_WEBHOOK_UNAUTHORIZED');
  const events=parseEvolutionInbound(body,c.instanceName);
  // Authenticate and validate instance before dropping echoes/status events;
  // no remote readback for events which cannot create an inbound message.
  if(!events.length)return {accepted:0,duplicates:0};
  if(existing.status!=='CONNECTED'||evolutionReconciliationPending(existing.reconciliationRequired)||existing.leaseUntil>Date.now())throw channelError('EVOLUTION_SESSION_BUSY','CONFLICT');
  await this.deps.authorizeUnit(s,true);
  if(await this.deps.metaActive(s))throw channelError('EVOLUTION_META_ACTIVE_CONFLICT');
  const b=await this.deps.store.get(s);
  if(!b||b.status!=='CONNECTED'||evolutionReconciliationPending(b.reconciliationRequired)||b.leaseUntil>Date.now()||await this.deps.client.state(c)!=='open')
   throw channelError('EVOLUTION_SESSION_BUSY','CONFLICT');
  await this.deps.client.verifyWebhook(c,this.deps.callback(s));
  if(!b.ownerPhone||b.ownerPhone!==c.expectedOwnerPhone||await this.deps.client.ownerPhone(c)!==b.ownerPhone)throw channelError('EVOLUTION_OWNER_UNVERIFIED');
  if(existing.ownerPhone!==b.ownerPhone||!sameAttendanceSession(existing.sessionEpoch,b.sessionEpoch)||existing.sessionStartedAt!==b.sessionStartedAt)throw channelError('EVOLUTION_INGRESS_SESSION_CHANGED','CONFLICT');
  const verified={ownerPhone:b.ownerPhone,sessionEpoch:b.sessionEpoch,sessionStartedAt:b.sessionStartedAt};
  let accepted=0,duplicates=0;
  for(const e of events){
   if(b.sessionEpoch!==undefined&&!inVerifiedSession(e.occurredAt,b.sessionStartedAt))continue;
   if(await this.deps.store.persist(s,e.externalMessageId,e,verified))accepted++;else duplicates++;
  }
  return {accepted,duplicates};
 }
}
function service(){
 const profiles=new FirestoreBusinessProfileRepository(),plans=new FeatureEntitlementService(new FirestoreSubscriptionRepository());
 const meta=new FirestoreWhatsAppConnectionStore();
 return new EvolutionPairingService({
  store:new FirestoreEvolutionStore(),vault:new GoogleEvolutionVault(),
  provisioning:new FirestoreEvolutionProvisioning(),selfServiceEnabled:()=>process.env.EVOLUTION_SELF_SERVICE_ENABLED==='true',
  client:new EvolutionV2Client(process.env.EVOLUTION_API_ORIGIN??''),
  async authorizeUnit(s,requirePlan){
   const p=await profiles.effective(s.tenantId,s.unitId,new Date().toISOString());
   if(!p)throw channelError('EVOLUTION_UNIT_NOT_CONFIGURED');
   if(requirePlan&&!await plans.canUse(s.tenantId,'AI_CHAT'))throw channelError('EVOLUTION_PLAN_REQUIRED');
  },
  async metaActive(s){return (await meta.get(s.tenantId,s.unitId))?.status==='ACTIVE';},
  pairingEnabled:()=>process.env.EVOLUTION_PAIRING_ENABLED==='true',
  inboundEnabled:()=>process.env.EVOLUTION_INBOUND_ENABLED==='true',
  callback:s=>{
   if(process.env.PUBLIC_APP_URL!=='https://app.atendevendeia.com.br')
    throw channelError('EVOLUTION_CALLBACK_ORIGIN_INVALID');
   return process.env.PUBLIC_APP_URL+'/api/channels/webhooks/evolution/'+s.tenantId+'/'+s.unitId;
  },
 });
}
export function createEvolutionRouter(s=service()):Router{
 const r=Router();r.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
 r.get('/units/:unitId',async(req,res,next)=>{try{res.json({ok:true,data:await s.status(req.tenantContext,req.params.unitId)});}catch(e){next(e);}});
 r.post('/units/:unitId/connect',async(req,res,next)=>{try{res.json({ok:true,data:await s.connect(req.tenantContext,req.params.unitId,req.body?.expectedOwnerPhone)});}catch(e){next(e);}});
 r.post('/units/:unitId/confirm',async(req,res,next)=>{try{res.json({ok:true,data:await s.confirm(req.tenantContext,req.params.unitId)});}catch(e){next(e);}});
 r.post('/units/:unitId/conversations/:id/handoff',async(req,res,next)=>{try{res.json({ok:true,data:await takeEvolutionConversation(req.tenantContext,req.params.unitId,req.params.id)});}catch(e){next(e);}});
 r.post('/units/:unitId/disconnect',async(req,res,next)=>{try{res.json({ok:true,data:await s.disconnect(req.tenantContext,req.params.unitId)});}catch(e){next(e);}});
 return r;
}
export function createEvolutionWebhookRouter(s=service()):Router{
 const r=Router();r.post('/:tenantId/:unitId',async(req:Request,res)=>{
  try{res.status(200).json({ok:true,...await s.inbound(req.params.tenantId,req.params.unitId,req.headers['x-av-evolution-auth'],req.body)});}
  catch(e){const code=(e as {category?:string})?.category;
   res.status(code==='FORBIDDEN'||code==='VALIDATION'?401:503).json({ok:false});}
 });return r;
}
