import {describe,it,expect} from 'vitest';
import express from 'express';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {randomUUID} from 'node:crypto';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {SessionService,SESSION_COOKIE_NAME} from '../src/auth/session';
import {createAuthenticationMiddleware} from '../src/auth/middleware';
import {createTenantAuthorizationMiddleware} from '../src/tenancy/middleware';
import {FirestoreTenantMembershipRepository} from '../src/tenancy/firebaseMembershipRepository';
import {createGovernanceRouter} from '../src/governance/routes';
import {FirestoreGovernanceRepository} from '../src/governance/repository';
import {GovernedAutonomyService} from '../src/governance/service';
import {GOVERNED_TOOLS,type GovernedToolPorts,type ToolRequest} from '../src/governance/model';
import {deny} from '../src/governance/validation';
import {errorHandler} from '../src/api/middleware/errorHandler';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('Unsafe emulator configuration');
type Row=Awaited<ReturnType<GovernedToolPorts['orderStatus']>>;
const cmd=(tool:ToolRequest['tool'],payload:Record<string,unknown>,idempotencyKey:string):ToolRequest=>({tool,payload,idempotencyKey});
const publication=(mode='COPILOT',expectedVersion=0)=>({mode,expectedVersion,allowedTools:[...GOVERNED_TOOLS],maxOrderMinor:20000,maxPaymentMinor:10000});
async function harness(){
 const db=getFirestore(ensureFirebaseAdminApp()),tenant='gov_'+randomUUID(),other='gov_'+randomUUID(),owner='auth_'+randomUUID(),foreign='auth_'+randomUUID(),staff='auth_'+randomUUID();
 const member='member_'+randomUUID(),otherMember='member_'+randomUUID();
 await Promise.all([db.collection('users').doc(member).create({tenantId:tenant,authUserId:owner,role:'OWNER',status:'ACTIVE'}),db.collection('users').doc(otherMember).create({tenantId:other,authUserId:foreign,role:'ADMIN',status:'ACTIVE'}),db.collection('users').doc('staff_'+randomUUID()).create({tenantId:tenant,authUserId:staff,role:'STAFF',status:'ACTIVE'})]);
 const rows=new Map<string,Row>(),events:Array<{tenantId:string;unitId:string;tool:string;key?:string}>=[],state={trust:true,consent:true,paymentFail:false,dropResponse:false};
 const key=(t:string,u:string,id:string)=>JSON.stringify([t,u,id]);
 function seed(t=tenant,u='main',status='CONFIRMED'){
  const row:Row={id:'order_123',tenantId:t,unitId:u,customerId:'customer_123',totalMinor:7200,version:1,status,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',...(status==='CONFIRMED'?{customerConfirmation:{evidenceRef:'conversation:conv_123:message_123',totalMinor:7200}}:{})};rows.set(key(t,u,row.id),row);return row;
 }
 const ports:GovernedToolPorts={
  async orderStatus(s,id){const row=rows.get(key(s.tenantId,s.unitId,id));if(!row)deny('AUTONOMY_ORDER_NOT_FOUND','NOT_FOUND');return {...row};},
  async draft(c,u,p,k){if(p.customerId!=='customer_123')deny('AUTONOMY_CUSTOMER_ID_INVALID');events.push({tenantId:c.tenantId,unitId:u,tool:'ORDER_DRAFT',key:k});return seed(c.tenantId,u,'DRAFT');},
  async confirm(c,u,p){const row=rows.get(key(c.tenantId,u,String(p.orderId)))!;events.push({tenantId:c.tenantId,unitId:u,tool:'ORDER_CONFIRM'});row.status='CONFIRMED';row.version++;row.customerConfirmation={evidenceRef:'conversation:conv_123:message_123',totalMinor:7200};return row;},
  async payment(c,u,_p,k){events.push({tenantId:c.tenantId,unitId:u,tool:'PAYMENT_CREATE',key:k});if(state.paymentFail)throw Error('synthetic upstream uncertainty');return {id:'payment_123',status:'PENDING',method:'PIX_MANUAL',version:1};},
  async release(c,u){events.push({tenantId:c.tenantId,unitId:u,tool:'PRODUCTION_RELEASE'});return {version:1,state:'QUEUED',operationMode:'NATIVE_OPERATIONS'};},
  async recovery(c,id){events.push({tenantId:c.tenantId,unitId:'main',tool:'RECOVERY_PREPARE',key:id});return {id:'recovery_123',customerId:'customer_123',status:'PREPARED'};},
  async recoveryCustomer(t,id){return [tenant,other].includes(t)&&id==='candidate_123'?'customer_123':null;},
  async contactConsent(t,u,c){return state.consent?{tenantId:t,unitId:u,customerId:c,channel:'WHATSAPP',preference:'OPT_IN',provenance:'SIGNED_PROVIDER_WEBHOOK',providerEventId:'event_123',recordedAt:new Date().toISOString(),recipient:'5513999999999'}:null;},
  async verifyTrustedInbound(t,u,id,ref){return state.trust&&rows.has(key(t,u,id))&&ref==='conversation:conv_123:message_123';},
  async riskSignals(){return [];},
 };
 const repository=new FirestoreGovernanceRepository(),service=new GovernedAutonomyService(repository,ports),sessions=new SessionService(randomUUID()+randomUUID());
 const app=express();app.use(express.json());
 // Lose only the success response after the actual service has committed its receipt.
 app.use((req,res,next)=>{const json=res.json.bind(res);res.json=(body:unknown)=>{if(state.dropResponse&&req.path.endsWith('/execute')&&(body as {ok?:boolean}).ok){state.dropResponse=false;res.destroy();return res;}return json(body);};next();});
 app.use('/api/autonomy',createAuthenticationMiddleware(sessions),createTenantAuthorizationMiddleware(new FirestoreTenantMembershipRepository()),createGovernanceRouter(service));app.use(errorHandler);
 const server=app.listen(0,'127.0.0.1');await once(server,'listening');const origin='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 async function req(path:string,method='GET',body?:unknown,principal=owner,t=tenant,u='main'){
  const r=await fetch(origin+'/api/autonomy/units/'+u+path,{method,headers:{'x-tenant-id':t,...(principal?{cookie:SESSION_COOKIE_NAME+'='+sessions.create({authUserId:principal})}:{}),...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});
  return {status:r.status,body:await r.json() as {ok:boolean;data:any;error?:{code:string}},cache:r.headers.get('cache-control')};
 }
 const approve=(command:ToolRequest,extra:Record<string,unknown>={})=>req('/approvals','POST',{command,granteeUserId:member,maxAmountMinor:10000,expiresAt:new Date(Date.now()+600000).toISOString(),...extra});
 return {db,tenant,other,owner,foreign,staff,member,otherMember,repository,rows,events,state,seed,req,approve,close:()=>new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve()))};
}
describe.skipIf(!enabled)('Governance workspace authenticated HTTP with real Firestore repository',()=>{
 it('requires current membership and role and keeps CAS policies separate by tenant and unit',async()=>{
  const h=await harness();try{
   expect((await h.req('/policy','GET',undefined,'')).status).toBe(401);
   expect((await h.req('/policy','GET',undefined,h.owner,h.other)).status).toBe(403);
   expect((await h.req('/policy','PUT',publication(),h.staff)).status).toBe(403);
   expect((await h.req('/policy')).body.data).toMatchObject({tenantId:h.tenant,unitId:'main',version:0,allowedTools:[]});expect((await h.req('/policy')).cache).toBe('no-store');
   expect((await h.req('/policy','PUT',{...publication(),tenantId:h.other})).status).toBe(400);
   const race=await Promise.all([h.req('/policy','PUT',publication()),h.req('/policy','PUT',publication())]);expect(race.map(x=>x.status).sort()).toEqual([200,409]);
   expect((await h.req('/policy','PUT',publication('ASSIST'),h.owner,h.tenant,'branch')).status).toBe(200);
   expect((await h.req('/policy','PUT',publication('AUTONOMOUS_GOVERNED'),h.foreign,h.other)).status).toBe(200);
   expect((await h.req('/policy')).body.data.mode).toBe('COPILOT');
   expect((await h.req('/policy','GET',undefined,h.owner,h.tenant,'branch')).body.data.mode).toBe('ASSIST');
   expect((await h.req('/policy','GET',undefined,h.foreign,h.other)).body.data.mode).toBe('AUTONOMOUS_GOVERNED');
   await h.db.collection('users').doc(h.member).update({status:'INACTIVE'});expect((await h.req('/policy')).status).toBe(403);
  }finally{await h.close();}
 },60000);
 it('binds approval to command, actor, unit, version, expiry and revocation, then consumes once',async()=>{
  const h=await harness();try{
   h.seed();await h.req('/policy','PUT',publication());
   const command=cmd('PAYMENT_CREATE',{orderId:'order_123',method:'PIX_MANUAL'},'payment_123');
   expect((await h.req('/execute','POST',command)).body.error?.code).toBe('AUTONOMY_HUMAN_APPROVAL_REQUIRED');
   expect((await h.approve(command,{expiresAt:new Date(Date.now()+3601000).toISOString()})).status).toBe(400);
   const a=(await h.approve(command)).body.data;
   expect((await h.req('/approvals/'+a.id,'GET',undefined,h.foreign,h.other)).status).toBe(404);
   expect((await h.req('/approvals/'+a.id,'GET',undefined,h.owner,h.tenant,'branch')).status).toBe(404);
   expect((await h.req('/approvals/'+a.id,'GET',undefined,h.staff)).status).toBe(403);
   expect((await h.req('/execute','POST',{...command,approvalId:a.id,idempotencyKey:'changed_key'})).body.error?.code).toBe('AUTONOMY_APPROVAL_SCOPE_DENIED');
   expect((await h.req('/execute','POST',{...command,approvalId:a.id},h.staff)).body.error?.code).toBe('AUTONOMY_APPROVAL_SCOPE_DENIED');
   expect((await h.req('/approvals/'+a.id+'/revoke','POST',{})).body.data.status).toBe('REVOKED');
   expect((await h.req('/execute','POST',{...command,approvalId:a.id})).body.error?.code).toBe('AUTONOMY_APPROVAL_SCOPE_DENIED');
   const expired=(await h.approve(command)).body.data;await h.db.collection('governanceApprovals').doc(expired.id).update({expiresAt:new Date(Date.now()-1000).toISOString()});
   expect((await h.req('/execute','POST',{...command,approvalId:expired.id})).body.error?.code).toBe('AUTONOMY_APPROVAL_SCOPE_DENIED');
   const stale=(await h.approve(command)).body.data;await h.req('/policy','PUT',publication('COPILOT',1));
   expect((await h.req('/execute','POST',{...command,approvalId:stale.id})).body.error?.code).toBe('AUTONOMY_APPROVAL_SCOPE_DENIED');
   const current=(await h.approve(command)).body.data,approved={...command,approvalId:current.id};
   const results=await Promise.all([h.req('/execute','POST',approved),h.req('/execute','POST',approved),h.req('/execute','POST',approved)]);
   expect(results.some(x=>x.status===200)).toBe(true);expect(results.every(x=>[200,409].includes(x.status))).toBe(true);
   const replay=await h.req('/execute','POST',approved);expect(replay.status).toBe(200);expect(replay.body.data).toMatchObject({tenantId:h.tenant,unitId:'main',status:'COMPLETED',approvalId:current.id,actorId:h.member});
   expect((await h.req('/approvals/'+current.id)).body.data.status).toBe('CONSUMED');
   expect(h.events.filter(x=>x.tool==='PAYMENT_CREATE')).toHaveLength(1);
   expect((await h.req('/execute','POST',{...approved,payload:{...approved.payload,method:'PIX'}})).body.error?.code).toBe('AUTONOMY_IDEMPOTENCY_CONFLICT');
  }finally{await h.close();}
 },60000);
 it('executes the six existing tools in two synthetic companies while preserving proof and consent gates',async()=>{
  const h=await harness();try{
   for(const [t,principal] of [[h.tenant,h.owner],[h.other,h.foreign]]){
    expect((await h.req('/policy','PUT',publication('AUTONOMOUS_GOVERNED'),principal,t)).status).toBe(200);
    const execute=(c:ToolRequest)=>h.req('/execute','POST',c,principal,t);
    const draft=await execute(cmd('ORDER_DRAFT',{customerId:'customer_123',expectedCatalogVersion:1,lines:[{catalogItemId:'item_123',quantity:1}],fulfillment:{kind:'PICKUP'}},'draft_123'));
    expect(draft.status).toBe(200);expect(draft.body.data.result.status).toBe('DRAFT');
    const status=await execute(cmd('ORDER_STATUS',{orderId:'order_123'},'status_123'));expect(status.body.data.result.totalMinor).toBe(7200);
    const confirm=cmd('ORDER_CONFIRM',{orderId:'order_123',expectedVersion:1,confirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:'conversation:conv_123:message_123',totalMinor:7200}},'confirm_123');
    h.state.trust=false;expect((await execute(confirm)).body.error?.code).toBe('AUTONOMY_CUSTOMER_CHANNEL_UNVERIFIED');h.state.trust=true;
    expect((await execute({...confirm,payload:{...confirm.payload,expectedVersion:2}})).body.error?.code).toBe('AUTONOMY_CONFIRMATION_STALE');
    expect((await execute(confirm)).status).toBe(200);
    expect((await execute(cmd('PAYMENT_CREATE',{orderId:'order_123',method:'PIX_MANUAL'},'payment_123'))).status).toBe(200);
    expect((await execute(cmd('PRODUCTION_RELEASE',{orderId:'order_123'},'release_123'))).body.data.result.state).toBe('QUEUED');
    const recovery=cmd('RECOVERY_PREPARE',{candidateId:'candidate_123'},'recovery_123');h.state.consent=false;
    expect((await execute(recovery)).body.error?.code).toBe('AUTONOMY_RECOVERY_CONSENT_REQUIRED');h.state.consent=true;
    expect((await execute(recovery)).body.data.result).toMatchObject({status:'PREPARED',outboundSent:false});
   }
   const first=await h.repository.getReceipt(h.tenant,'main','payment_123'),second=await h.repository.getReceipt(h.other,'main','payment_123');
   expect(first?.id).not.toBe(second?.id);expect(first?.requestHash).not.toBe(second?.requestHash);
   expect(h.events.filter(e=>e.tenantId===h.tenant)).toHaveLength(5);expect(h.events.filter(e=>e.tenantId===h.other)).toHaveLength(5);
   expect((await h.req('/execute','POST',cmd('ORDER_STATUS',{orderId:'order_123'},'branch_status'),h.owner,h.tenant,'branch')).body.error?.code).toBe('AUTONOMY_TOOL_NOT_ENABLED');
  }finally{await h.close();}
 },60000);
 it('records an uncertain side effect for review and never dispatches it again',async()=>{
  const h=await harness();try{
   h.seed();await h.req('/policy','PUT',publication('AUTONOMOUS_GOVERNED'));h.state.paymentFail=true;
   const command=cmd('PAYMENT_CREATE',{orderId:'order_123',method:'PIX_MANUAL'},'uncertain_123');
   const first=await h.req('/execute','POST',command);expect(first.status).toBe(409);expect(first.body.error?.code).toBe('AUTONOMY_EXECUTION_UNCERTAIN');
   expect(await h.repository.getReceipt(h.tenant,'main',command.idempotencyKey)).toMatchObject({status:'REVIEW_REQUIRED',failureCode:'AUTONOMY_EXECUTION_UNCERTAIN'});
   const read=await h.req('/receipts/'+command.idempotencyKey);expect(read.status).toBe(200);expect(read.body.data.status).toBe('REVIEW_REQUIRED');expect(read.cache).toBe('no-store');
   h.state.paymentFail=false;const replay=await h.req('/execute','POST',command);expect(replay.status).toBe(409);expect(replay.body.error?.code).toBe('AUTONOMY_REPLAY_REQUIRES_HUMAN_REVIEW');
   expect(h.events.filter(x=>x.tool==='PAYMENT_CREATE')).toHaveLength(1);
   expect((await h.req('/execute','POST',{...command,tenantId:h.other})).status).toBe(400);
  }finally{await h.close();}
 },60000);
 it('reconciles a timeout after commit by reading the exact actor receipt without executing again',async()=>{
  const h=await harness();try{
   h.seed();await h.req('/policy','PUT',publication('AUTONOMOUS_GOVERNED'));
   const command=cmd('PAYMENT_CREATE',{orderId:'order_123',method:'PIX_MANUAL'},'timeout_after_commit');h.state.dropResponse=true;
   await expect(h.req('/execute','POST',command)).rejects.toThrow();
   expect(await h.repository.getReceipt(h.tenant,'main',command.idempotencyKey)).toMatchObject({status:'COMPLETED'});
   const read=await h.req('/receipts/'+command.idempotencyKey);expect(read.status).toBe(200);expect(read.cache).toBe('no-store');
   expect(read.body.data).toMatchObject({tenantId:h.tenant,unitId:'main',actorId:h.member,tool:command.tool,idempotencyKey:command.idempotencyKey,status:'COMPLETED',result:{paymentId:'payment_123'}});
   expect((await h.req('/receipts/'+command.idempotencyKey,'GET',undefined,h.staff)).status).toBe(404);
   expect((await h.req('/receipts/'+command.idempotencyKey,'GET',undefined,h.foreign,h.other)).status).toBe(404);
   expect((await h.req('/receipts/'+command.idempotencyKey,'GET',undefined,h.owner,h.tenant,'branch')).status).toBe(404);
   expect((await h.req('/receipts/unknown_request')).status).toBe(404);
   await h.db.collection('governanceToolReceipts').doc(read.body.data.id).update({status:'RESERVED'});
   expect((await h.req('/receipts/'+command.idempotencyKey)).body.data.status).toBe('RESERVED');
   expect(h.events.filter(x=>x.tool==='PAYMENT_CREATE')).toHaveLength(1);
   await h.db.collection('users').doc(h.member).update({status:'INACTIVE'});expect((await h.req('/receipts/'+command.idempotencyKey)).status).toBe(403);
  }finally{await h.close();}
 },60000);
});
