import {describe,it,expect,vi} from 'vitest';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {randomUUID,createHash} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {FirestoreTenantMembershipRepository} from '../src/tenancy/firebaseMembershipRepository';
import {createConversationRouter} from '../src/conversations/routes';
import {createFollowUpsRouter} from '../src/followups/routes';
import {createRecoveryRouter} from '../src/recovery/routes';
import {errorHandler} from '../src/api/middleware/errorHandler';
import {FirestoreOperatorConversationStore,OperatorConversationService} from '../src/conversations/operatorWorkspace';
import {RuntimeOperatorConversationDelivery} from '../src/conversations/operatorRuntime';
import {conversationMediaId} from '../src/conversations/workspaceMedia';
import {stageEvolutionAttendance} from '../src/channels/evolutionAttendanceStore';
import {attendanceIds,attendanceHash} from '../src/channels/evolutionAttendance';
import {channelDocId} from '../src/channels/whatsappConnections';
import {evolutionInstance} from '../src/channels/evolutionClient';
import {takeEvolutionConversation} from '../src/channels/evolutionHandoff';
import type {Conversation} from '../src/conversations/model';
import {FirestoreFollowUpRepository} from '../src/followups/firestoreRepository';
import {FirestoreRecoveryCandidateRepository,FirestoreRecoveryActionRepository} from '../src/recovery/firestoreRepository';
import type {FollowUpRepository} from '../src/followups/contracts';
import type {RecoveryCandidateRepository,RecoveryActionRepository} from '../src/recovery/contracts';
import type {TenantContext} from '../src/types/contracts';
import type {FollowUp} from '../src/followups/model';
import type {RecoveryCandidate,RecoveryAction} from '../src/recovery/model';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('Unsafe emulator configuration');
async function harness(operator?:OperatorConversationService,repositories:{followups?:FollowUpRepository;candidates?:RecoveryCandidateRepository;actions?:RecoveryActionRepository}={}){
 const db=getFirestore(ensureFirebaseAdminApp()),tenant='activity_'+randomUUID().slice(0,20),other='activity_'+randomUUID().slice(0,20),owner='auth_'+randomUUID(),staff='auth_'+randomUUID(),foreign='auth_'+randomUUID();
 const member=db.collection('users').doc('member_'+randomUUID()),staffMember=db.collection('users').doc('member_'+randomUUID());
 await member.create({tenantId:tenant,authUserId:owner,role:'OWNER',status:'ACTIVE'});
 await staffMember.create({tenantId:tenant,authUserId:staff,role:'STAFF',status:'ACTIVE'});
 await db.collection('users').doc('member_'+randomUUID()).create({tenantId:other,authUserId:foreign,role:'OWNER',status:'ACTIVE'});
 const customerId='customer_'+randomUUID(),now=new Date().toISOString();
 await db.collection('subscriptions').doc(tenant).set({id:'sub_'+tenant,tenantId:tenant,planCode:'PRO',status:'ACTIVE',periodStart:'2020-01-01T00:00:00Z',periodEnd:'2099-01-01T00:00:00Z',createdAt:now,updatedAt:now});
 await db.collection('customers').doc(customerId).create({id:customerId,tenantId:tenant,name:'Cliente da central',status:'ACTIVE',externalIdentities:[],createdAt:now,updatedAt:now});
 const sessions=new SessionService(randomUUID()+randomUUID()),auth=createAuthenticationMiddleware(sessions),membership=createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository()),app=express();
 app.use(express.json());app.use('/api/conversations',auth,membership,createConversationRouter(undefined,undefined,{operator}));app.use('/api/followups',auth,membership,createFollowUpsRouter(repositories.followups));app.use('/api/recovery',auth,membership,createRecoveryRouter(repositories.candidates,repositories.actions));app.use(errorHandler);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 async function req(path:string,method='GET',body?:unknown,principal=owner,t=tenant){
  const result=await fetch(origin+'/api'+path,{method,headers:{'x-tenant-id':t,...(principal?{cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:principal})}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:result.status,body:await result.json() as {ok:boolean;data:any;error?:{code:string}},cache:result.headers.get('cache-control')};
 }
 const ctx={tenantId:tenant,userId:member.id,role:'OWNER',requestId:'test'};
 return {db,tenant,other,owner,staff,foreign,member,customerId,now,ctx,req,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
// These adapters interleave a real source/authority mutation after HTTP checks
// and service reads, then call the unchanged production Firestore transaction.
class InterleavingFollowUps extends FirestoreFollowUpRepository{
 beforeCreate?:()=>Promise<unknown>;beforeUpdate?:()=>Promise<unknown>;
 override async createAtomic(record:FollowUp,ctx?:TenantContext){const before=this.beforeCreate;this.beforeCreate=undefined;await before?.();return super.createAtomic(record,ctx);}
 override async updateIfCurrent(record:FollowUp,revision:string,ctx?:TenantContext){const before=this.beforeUpdate;this.beforeUpdate=undefined;await before?.();return super.updateIfCurrent(record,revision,ctx);}
}
class InterleavingCandidates extends FirestoreRecoveryCandidateRepository{
 beforeCreate?:()=>Promise<unknown>;
 override async createOpenAtomic(record:RecoveryCandidate,ctx?:TenantContext){const before=this.beforeCreate;this.beforeCreate=undefined;await before?.();return super.createOpenAtomic(record,ctx);}
}
class InterleavingActions extends FirestoreRecoveryActionRepository{
 beforePrepare?:()=>Promise<unknown>;
 override async prepareAtomic(candidate:RecoveryCandidate,action:RecoveryAction,ctx?:TenantContext){const before=this.beforePrepare;this.beforePrepare=undefined;await before?.();return super.prepareAtomic(candidate,action,ctx);}
}
describe.skipIf(!enabled)('Central authenticated HTTP and Firestore journeys',()=>{
 it('paginates tied activity/history with scoped cursors and sends one human WEB reply under concurrency',async()=>{
  const h=await harness();try{
   expect((await h.req('/conversations?limit=25','GET',undefined,'')).status).toBe(401);
   expect((await h.req('/conversations?limit=25','GET',undefined,h.staff)).status).toBe(403);
   expect((await h.req('/conversations','POST',{customerId:h.customerId,channel:'WHATSAPP'})).status).toBe(403);
   const c=(await h.req('/conversations','POST',{customerId:h.customerId,channel:'WEB'})).body.data as Conversation;
   expect(c).toMatchObject({tenantId:h.tenant,channel:'WEB',handlingMode:'AI'});
   const batch=h.db.batch();for(let i=0;i<31;i++){const id='fixture_'+h.tenant+'_'+String(i).padStart(3,'0');batch.create(h.db.collection('messages').doc(id),{id,tenantId:h.tenant,conversationId:c.id,customerId:c.customerId,direction:'INBOUND',senderType:'CUSTOMER',type:'TEXT',text:'mensagem '+i,occurredAt:h.now});}
   for(let i=0;i<26;i++){const id='conversation_'+h.tenant+'_'+i;batch.create(h.db.collection('conversations').doc(id),{...c,id});}await batch.commit();
   const first=await h.req('/conversations?limit=25');expect(first.status).toBe(200);expect(first.cache).toBe('no-store');expect(first.body.data.items).toHaveLength(25);expect(first.body.data.customers).toEqual([{id:h.customerId,tenantId:h.tenant,name:'Cliente da central'}]);
   const second=await h.req('/conversations?limit=25&cursor='+encodeURIComponent(first.body.data.nextCursor));expect(second.body.data.items).toHaveLength(2);expect(new Set([...first.body.data.items,...second.body.data.items].map(x=>x.id)).size).toBe(27);
   expect((await h.req('/conversations?limit=25&cursor='+encodeURIComponent(first.body.data.nextCursor),'GET',undefined,h.foreign,h.other)).status).toBe(400);
   const history=await h.req('/conversations/'+c.id+'/messages?limit=25'),older=await h.req('/conversations/'+c.id+'/messages?limit=25&cursor='+encodeURIComponent(history.body.data.nextCursor));
   expect(history.body.data.items).toHaveLength(25);expect(older.body.data.items).toHaveLength(6);expect(new Set([...history.body.data.items,...older.body.data.items].map(x=>x.id)).size).toBe(31);
   expect((await h.req('/conversations/'+c.id+'/messages','POST',{direction:'INBOUND',senderType:'CUSTOMER',text:'forged'})).status).toBe(403);
   expect((await h.req('/conversations/'+c.id+'/send','POST',{text:'Olá',idempotencyKey:'test-send-001',expectedUpdatedAt:c.updatedAt})).body.error?.code).toBe('CONVERSATION_HUMAN_REQUIRED');
   const human=await h.req('/conversations/'+c.id+'/handling','POST',{handlingMode:'HUMAN',expectedUpdatedAt:c.updatedAt});expect(human.status).toBe(200);
   expect((await h.req('/conversations/'+c.id+'/handling','POST',{handlingMode:'AI',expectedUpdatedAt:c.updatedAt})).status).toBe(409);
   const body={text:'Resposta humana',idempotencyKey:'test-send-002',expectedUpdatedAt:human.body.data.updatedAt};
   const sends=await Promise.all(Array.from({length:6},()=>h.req('/conversations/'+c.id+'/send','POST',body)));
   expect(sends.some(x=>x.status===200)).toBe(true);expect(sends.every(x=>x.status===200||x.status===409)).toBe(true);
   const duplicate=await h.req('/conversations/'+c.id+'/send','POST',body);expect(duplicate.status).toBe(200);expect(duplicate.body.data.duplicate).toBe(true);expect(duplicate.body.data.message).toMatchObject({tenantId:h.tenant,conversationId:c.id,senderType:'HUMAN',direction:'OUTBOUND',text:body.text});
   expect((await h.db.collection('messages').where('tenantId','==',h.tenant).where('idempotencyKey','==',body.idempotencyKey).get()).size).toBe(1);
   expect((await h.req('/conversations/'+c.id+'/send','POST',{...body,text:'Outra resposta'})).body.error?.code).toBe('CONVERSATION_SEND_IDEMPOTENCY_CONFLICT');
   expect((await h.req('/conversations/'+c.id+'/send','POST',body,h.foreign,h.other)).status).toBe(404);
   await h.member.update({status:'INACTIVE'});expect((await h.req('/conversations?limit=25')).status).toBe(403);
  }finally{await h.close();}
 },60000);
 it('revalidates followup membership and plan after HTTP checks, while allowing historical cancellation without a plan',async()=>{
  const followups=new InterleavingFollowUps(),h=await harness(undefined,{followups});try{
   const subscription=h.db.collection('subscriptions').doc(h.tenant),input={customerId:h.customerId,reason:'Retomar atendimento',scheduledAt:'2026-12-01T12:00:00-03:00',idempotencyKey:'followup-authority-001'};
   followups.beforeCreate=()=>h.member.update({status:'INACTIVE'});
   const denied=await h.req('/followups','POST',input);expect(denied.status).toBe(403);expect(denied.body.error?.code).toBe('CRM_ROLE_DENIED');
   expect((await h.db.collection('followUps').where('tenantId','==',h.tenant).get()).size).toBe(0);
   await h.member.update({status:'ACTIVE'});const created=await h.req('/followups','POST',input);expect(created.status).toBe(201);const f=created.body.data,record=h.db.collection('followUps').doc(f.id);
   followups.beforeUpdate=()=>subscription.update({status:'CANCELLED'});
   const expired=await h.req('/followups/'+f.id+'/execute','POST',{expectedUpdatedAt:f.updatedAt,outcome:'COMPLETED'});expect(expired.status).toBe(403);expect(expired.body.error?.code).toBe('SUBSCRIPTION_INACTIVE');expect((await record.get()).data()).toEqual(f);
   followups.beforeUpdate=()=>h.member.update({role:'STAFF'});
   const revoked=await h.req('/followups/'+f.id+'/cancel','POST',{expectedUpdatedAt:f.updatedAt});expect(revoked.status).toBe(403);expect(revoked.body.error?.code).toBe('CRM_ROLE_DENIED');expect((await record.get()).data()).toEqual(f);
   await h.member.update({role:'OWNER'});const cancelled=await h.req('/followups/'+f.id+'/cancel','POST',{expectedUpdatedAt:f.updatedAt});expect(cancelled.status).toBe(200);expect(cancelled.body.data.status).toBe('CANCELLED');
   const audit=await h.db.collection('activityAudit').where('tenantId','==',h.tenant).get();expect(audit.size).toBe(2);expect(audit.docs.every(d=>d.get('actorId')===h.member.id)).toBe(true);
  }finally{await h.close();}
 },60000);
 it('revalidates recovery authority and live opportunity/customer evidence before each human mutation',async()=>{
  const candidates=new InterleavingCandidates(),actions=new InterleavingActions(),h=await harness(undefined,{candidates,actions});try{
   const subscription=h.db.collection('subscriptions').doc(h.tenant),customer=h.db.collection('customers').doc(h.customerId),opportunityId='opp_'+randomUUID(),opportunity=h.db.collection('opportunities').doc(opportunityId);
   await opportunity.create({id:opportunityId,tenantId:h.tenant,customerId:h.customerId,stage:'PERDIDO',currency:'BRL',createdAt:h.now,updatedAt:h.now});
   candidates.beforeCreate=()=>h.member.update({status:'INACTIVE'});expect((await h.req('/recovery/detect','POST',{})).body.error?.code).toBe('CRM_ROLE_DENIED');await h.member.update({status:'ACTIVE'});
   candidates.beforeCreate=()=>opportunity.update({stage:'FECHADO'});expect((await h.req('/recovery/detect','POST',{})).body.error?.code).toBe('RECOVERY_SOURCE_CHANGED');await opportunity.update({stage:'PERDIDO'});
   candidates.beforeCreate=()=>subscription.update({status:'CANCELLED'});expect((await h.req('/recovery/detect','POST',{})).body.error?.code).toBe('SUBSCRIPTION_INACTIVE');await subscription.update({status:'ACTIVE'});
   expect((await h.db.collection('recoveryCandidates').where('tenantId','==',h.tenant).get()).size).toBe(0);
   const detected=await h.req('/recovery/detect','POST',{});expect(detected.status).toBe(200);expect(detected.body.data).toHaveLength(1);const c=detected.body.data[0],path='/recovery/'+c.id+'/actions',body={expectedUpdatedAt:c.updatedAt};
   actions.beforePrepare=()=>opportunity.update({stage:'FECHADO'});expect((await h.req(path,'POST',body)).body.error?.code).toBe('RECOVERY_SOURCE_CHANGED');await opportunity.update({stage:'PERDIDO'});
   actions.beforePrepare=()=>customer.update({status:'INACTIVE'});expect((await h.req(path,'POST',body)).body.error?.code).toBe('RECOVERY_REFERENCE_NOT_FOUND');await customer.update({status:'ACTIVE'});
   actions.beforePrepare=()=>h.member.update({role:'STAFF'});expect((await h.req(path,'POST',body)).body.error?.code).toBe('CRM_ROLE_DENIED');await h.member.update({role:'OWNER'});
   actions.beforePrepare=()=>subscription.update({status:'CANCELLED'});expect((await h.req(path,'POST',body)).body.error?.code).toBe('SUBSCRIPTION_INACTIVE');await subscription.update({status:'ACTIVE'});
   expect((await h.db.collection('recoveryActions').where('tenantId','==',h.tenant).get()).size).toBe(0);expect((await h.db.collection('recoveryCandidates').doc(c.id).get()).data()).toEqual(c);
   const prepared=await h.req(path,'POST',body);expect(prepared.status).toBe(201);expect(prepared.body.data.status).toBe('APPROVAL_REQUIRED');
   expect((await h.db.collection('messages').where('tenantId','==',h.tenant).get()).size).toBe(0);
   const audit=await h.db.collection('activityAudit').where('tenantId','==',h.tenant).get();expect(audit.size).toBe(2);expect(audit.docs.every(d=>d.get('actorId')===h.member.id)).toBe(true);
  }finally{await h.close();}
 },60000);
 it('creates scoped followups, rejects conflicting reuse and lost updates, and prepares recovery without sending',async()=>{
  const h=await harness();try{
   const c=(await h.req('/conversations','POST',{customerId:h.customerId,channel:'WEB'})).body.data as Conversation;
   const input={customerId:h.customerId,conversationId:c.id,reason:'Retornar orçamento',scheduledAt:'2026-12-01T12:00:00-03:00',idempotencyKey:'followup-http-001'};
   const created=await Promise.all([h.req('/followups','POST',input),h.req('/followups','POST',input)]);expect(created.every(x=>x.status===201)).toBe(true);expect(created[0].body.data.id).toBe(created[1].body.data.id);const f=created[0].body.data;
   expect((await h.req('/followups','POST',{...input,reason:'Outra ação'})).status).toBe(409);
   expect((await h.req('/followups','POST',{...input,idempotencyKey:'followup-http-foreign',conversationId:'foreign'})).status).toBe(404);
   expect((await h.req('/followups?limit=25')).body.data.items).toHaveLength(1);
   expect((await h.req('/followups/'+f.id+'/execute','POST',{outcome:'COMPLETED'})).status).toBe(400);
   const outcomes=await Promise.all([h.req('/followups/'+f.id+'/execute','POST',{expectedUpdatedAt:f.updatedAt,outcome:'COMPLETED'}),h.req('/followups/'+f.id+'/cancel','POST',{expectedUpdatedAt:f.updatedAt})]);expect(outcomes.map(x=>x.status).sort()).toEqual([200,409]);
   expect((await h.req('/followups?limit=25','GET',undefined,h.staff)).status).toBe(403);
   const opportunity='opp_'+randomUUID();await h.db.collection('opportunities').doc(opportunity).create({id:opportunity,tenantId:h.tenant,customerId:h.customerId,stage:'PERDIDO',currency:'BRL',createdAt:h.now,updatedAt:h.now});
   const detected=await h.req('/recovery/detect','POST',{});expect(detected.status).toBe(200);expect(detected.body.data).toHaveLength(1);const candidate=detected.body.data[0];
   const prepared=await h.req('/recovery/'+candidate.id+'/actions','POST',{expectedUpdatedAt:candidate.updatedAt});expect(prepared.status).toBe(201);expect(prepared.body.data).toMatchObject({candidateId:candidate.id,status:'APPROVAL_REQUIRED',requiresHumanApproval:true});
   const candidates=await h.req('/recovery?limit=25');expect(candidates.body.data.items[0].status).toBe('ACTION_PREPARED');
   const usage=(await h.db.collection('usageCounters').where('tenantId','==',h.tenant).get()).docs.map(d=>d.data());
   expect(usage.find(d=>d.metric==='recoveryActions')).toMatchObject({value:1});
   const completed=outcomes.find(x=>x.status===200)?.body.data.status==='COMPLETED';
   if(completed)expect(usage.find(d=>d.metric==='followUps')).toMatchObject({value:1});else expect(usage.find(d=>d.metric==='followUps')).toBeUndefined();
   expect((await h.req('/recovery/'+candidate.id+'/actions','POST',{expectedUpdatedAt:candidate.updatedAt})).status).toBe(409);
   expect((await h.db.collection('messages').where('tenantId','==',h.tenant).get()).size).toBe(0);
  }finally{await h.close();}
 },60000);
 it('serves only integrity-checked private media bound to authorized conversation and message',async()=>{
  const h=await harness();try{
   const c=(await h.req('/conversations','POST',{customerId:h.customerId,channel:'WEB'})).body.data as Conversation;
   const messageId='media_'+randomUUID(),mediaRef='provider-opaque-123',content=Buffer.from('%PDF-1.4\nSynthetic attachment');
   await h.db.collection('messages').doc(messageId).create({id:messageId,tenantId:h.tenant,conversationId:c.id,customerId:h.customerId,direction:'INBOUND',senderType:'CUSTOMER',type:'DOCUMENT',mediaRef,occurredAt:h.now});
   const id=conversationMediaId(h.tenant,c.id,messageId,mediaRef),asset=h.db.collection('conversationMediaAssets').doc(id);
   await asset.create({schemaVersion:1,id,tenantId:h.tenant,conversationId:c.id,messageId,mediaRef,contentType:'application/pdf',fileName:'documento.pdf',contentBase64:content.toString('base64'),sha256:createHash('sha256').update(content).digest('hex')});
   const path='/conversations/'+c.id+'/messages/'+messageId+'/media',ok=await h.req(path);expect(ok.status).toBe(200);expect(ok.cache).toBe('no-store');expect(ok.body.data).toMatchObject({tenantId:h.tenant,conversationId:c.id,messageId,contentType:'application/pdf',contentBase64:content.toString('base64')});expect(ok.body.data.mediaRef).toBeUndefined();
   expect((await h.req(path,'GET',undefined,h.staff)).status).toBe(403);expect((await h.req(path,'GET',undefined,h.foreign,h.other)).status).toBe(404);
   await asset.update({tenantId:h.other});expect((await h.req(path)).status).toBe(502);
   await asset.update({tenantId:h.tenant,sha256:'0'.repeat(64)});expect((await h.req(path)).status).toBe(502);
   await asset.delete();expect((await h.req(path)).status).toBe(404);
   expect((await h.db.collection('activityAudit').where('tenantId','==',h.tenant).where('action','==','CONVERSATION_MEDIA_READ').get()).size).toBe(1);
  }finally{await h.close();}
 },60000);
 it('uses authenticated Evolution evidence, existing ChannelService and fencing; ambiguity never resends',async()=>{
  const db=getFirestore(ensureFirebaseAdminApp()),env={...process.env,NODE_ENV:'test',EVOLUTION_PAIRING_ENABLED:'true',EVOLUTION_INBOUND_ENABLED:'true',EVOLUTION_ATTENDANCE_ENABLED:'true',PUBLIC_APP_URL:'https://app.atendevendeia.com.br'},store=new FirestoreOperatorConversationStore(db,Date.now,env);
  let scope={tenantId:'',unitId:'main'},ownerPhone='5511888888888';let mode:'success'|'fail'='success';let release:(()=>void)|undefined,entered:(()=>void)|undefined;
  const client={state:vi.fn(async()=> 'open' as const),ownerPhone:vi.fn(async()=>ownerPhone),verifyWebhook:vi.fn(async()=>{}),sendText:vi.fn(async()=>{entered?.();if(release)await new Promise<void>(resolve=>{release=resolve;});if(mode==='fail')throw Error('provider-timeout');return 'synthetic_ack_001';})};
  const vault={load:async()=>({...scope,instanceName:evolutionInstance(scope.tenantId,scope.unitId),expectedOwnerPhone:ownerPhone,apiKey:'x'.repeat(40),webhookToken:'y'.repeat(40)})};
  const operator=new OperatorConversationService(store,new RuntimeOperatorConversationDelivery(db,store,vault,client,env)),h=await harness(operator);scope={tenantId:h.tenant,unitId:'main'};
  try{
   const event={externalMessageId:'synthetic_event_'+randomUUID().replace(/-/g,''),sender:'5511999999999',text:'Olá, preciso de atendimento',occurredAt:new Date().toISOString()},epoch=randomUUID(),ids=attendanceIds(scope,event);
   await db.runTransaction(tx=>stageEvolutionAttendance(db,tx,scope,event,Date.now(),epoch));
   const binding=db.collection('merchantEvolutionConnections').doc(channelDocId(h.tenant,'main'));
   await binding.set({...scope,instanceName:ids.instanceName,status:'CONNECTED',ownerPhone,sessionEpoch:epoch,leaseUntil:0});
   await db.collection('evolutionPhoneReservations').doc(attendanceHash(ownerPhone)).set({...scope,instanceName:ids.instanceName,ownerPhone});
   let c=(await h.req('/conversations/'+ids.conversationId)).body.data as Conversation;
   const human=await h.req('/conversations/'+c.id+'/handling','POST',{handlingMode:'HUMAN',expectedUpdatedAt:c.updatedAt});expect(human.status).toBe(200);c=human.body.data;
   const path='/conversations/'+c.id+'/send',body={text:'Olá, estou acompanhando seu atendimento',idempotencyKey:'evolution-human-send-01',expectedUpdatedAt:c.updatedAt};
   const inbox=db.collection('evolutionInboundInbox').doc(ids.id),original=(await inbox.get()).data()!;
   await inbox.update({sessionEpoch:randomUUID()});expect((await h.req(path,'POST',body)).body.error?.code).toBe('CONVERSATION_CHANNEL_UNVERIFIED');await inbox.set(original);
   await inbox.delete();expect((await h.req(path,'POST',body)).body.error?.code).toBe('CONVERSATION_CHANNEL_UNVERIFIED');await inbox.set(original);
   const preference=db.collection('evolutionContactPreferences').doc(attendanceHash(scope.tenantId,scope.unitId,event.sender));await preference.set({...scope,recipient:event.sender,preference:'OPT_OUT'});
   expect((await h.req(path,'POST',body)).status).toBe(403);expect(client.sendText).not.toHaveBeenCalled();await preference.delete();
   release=()=>{};const started=new Promise<void>(resolve=>{entered=resolve;}),pending=h.req(path,'POST',body);await started;
   expect((await h.req(path,'POST',body)).status).toBe(409);
   await expect(takeEvolutionConversation(h.ctx,'main',c.id,db)).rejects.toMatchObject({code:'EVOLUTION_BUSY'});
   expect((await h.req('/conversations/'+c.id+'/handling','POST',{handlingMode:'AI',expectedUpdatedAt:c.updatedAt})).status).toBe(409);
   release!();release=undefined;const sent=await pending;expect(sent.status).toBe(200);expect(client.sendText).toHaveBeenCalledTimes(1);
   expect((await h.req(path,'POST',body)).body.data.duplicate).toBe(true);expect(client.sendText).toHaveBeenCalledTimes(1);
   c=sent.body.data.conversation;mode='fail';const uncertain={...body,idempotencyKey:'evolution-human-send-02',expectedUpdatedAt:c.updatedAt};
   expect((await h.req(path,'POST',uncertain)).body.error?.code).toBe('CONVERSATION_SEND_UNCERTAIN');expect(client.sendText).toHaveBeenCalledTimes(2);
   expect((await h.req(path,'POST',uncertain)).body.error?.code).toBe('CONVERSATION_SEND_UNCERTAIN');expect(client.sendText).toHaveBeenCalledTimes(2);
   c=(await h.req('/conversations/'+c.id)).body.data;expect(c.handlingMode).toBe('HANDOFF');
   expect((await db.collection('conversationOperatorOutbox').where('tenantId','==',h.tenant).where('status','==','UNKNOWN').get()).size).toBe(1);
   const resumed=await h.req('/conversations/'+c.id+'/handling','POST',{handlingMode:'HUMAN',expectedUpdatedAt:c.updatedAt});expect(resumed.status).toBe(200);c=resumed.body.data;
   const crashedInput={...body,idempotencyKey:'evolution-human-crash-03',expectedUpdatedAt:c.updatedAt},crashed=await store.reserve(h.ctx,c.id,crashedInput);
   expect('record' in crashed).toBe(true);if(!('record' in crashed))throw Error('Missing reservation');
   await db.collection('conversationOperatorOutbox').doc(crashed.record.id).update({createdAt:new Date(Date.now()-61000).toISOString()});await binding.update({outboundLeaseUntil:Date.now()-1000});
   expect((await h.req(path,'POST',crashedInput)).body.error?.code).toBe('CONVERSATION_SEND_UNCERTAIN');expect(client.sendText).toHaveBeenCalledTimes(2);
   expect((await binding.get()).get('outboundLeaseId')).toBe('');expect((await db.collection('conversationOperatorOutbox').doc(crashed.record.id).get()).get('status')).toBe('UNKNOWN');
   expect((await h.req(path,'POST',crashedInput)).body.error?.code).toBe('CONVERSATION_SEND_UNCERTAIN');expect(client.sendText).toHaveBeenCalledTimes(2);
  }finally{release?.();await h.close();}
 },60000);
});
