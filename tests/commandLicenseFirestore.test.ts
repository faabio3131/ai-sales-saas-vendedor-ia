import {describe,it,expect,vi} from 'vitest';
import {randomBytes,randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {getFirestore,Timestamp,type Firestore,type Transaction,type DocumentReference} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreCommandLicenseRepository,FirestoreCommandLicenseNonceStore,COMMAND_LICENSE_COLLECTIONS,commandLicenseAdoptionId,commandLicenseInboxId} from '../src/command/licenseFirestore';
import type {CommandLicenseBindingInput,CommandLicenseAdoptionInput,CommandLicenseAdminActor} from '../src/command/licenseFirestore';
import {licenseProjectionFingerprint,licenseHash} from '../src/command/licenseDomain';
import {licenseNow,licenseScope,licensePrincipal,licensePlan,licenseRequest,licenseBodyHash,licenseReceiptRequest,licenseLegacySubscription,licenseTransition,lifecyclePolicy} from './commandLicenseSupport';
import type {CommandLicenseApplyRequest,CommandLicenseResult} from '../src/command/licenseContract';
import {CommandLicenseError,COMMAND_LICENSE_RENEW_SCHEMA,commandLicenseSha256} from '../src/command/licenseContract';
import {COMMAND_LICENSE_ADMIN_SCHEMA,runCommandLicenseAdmin} from '../src/command/licenseAdmin';
import type {Subscription} from '../src/plans/model';
import {FeatureEntitlementService} from '../src/plans/service';
import {FirestoreSubscriptionRepository} from '../src/plans/firestoreRepository';
import {planAllows} from '../src/retail/plan';
import {buildCommandCommercialSnapshot} from '../src/command/readModel';
import * as currentCatalog from '../src/plans/catalog';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('COMMAND_LICENSE_UNSAFE_EMULATOR_TARGET');
const actor={id:'fixture_operator',approvalReference:'fixture:ADR-018-approved'};
async function setup(){
 const db=getFirestore(ensureFirebaseAdminApp()),scope=licenseScope('c04_'+randomUUID().replaceAll('-',''));let time=licenseNow;
 const repository=new FirestoreCommandLicenseRepository(()=>db,()=>time),request=licenseRequest(scope),principal=licensePrincipal();
 await db.collection('tenants').doc(scope.local_tenant_id).create({id:scope.local_tenant_id,status:'ACTIVE'});
 const config={scope,generation:1,keyIds:[principal.keyId],enabled:true,expiresAt:'2027-12-31T00:00:00.000Z',planBinding:licensePlan()};
 await repository.configureBinding(config,0,actor);
 const apply=(input=request)=>repository.apply(input,principal,licenseBodyHash(input),time);
 const receipt=(input=request)=>repository.receipt(licenseReceiptRequest(input),principal,time);
 const current=async()=> (await db.collection('subscriptions').doc(scope.local_tenant_id).get()).data();
 const inbox=async()=> (await db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).where('scope.local_tenant_id','==',scope.local_tenant_id).get()).docs.map(d=>d.data());
 const audits=async()=> (await db.collection(COMMAND_LICENSE_COLLECTIONS.audit).where('scope.local_tenant_id','==',scope.local_tenant_id).get()).docs.map(d=>d.data());
 return {db,scope,repository,request,principal,config,apply,receipt,current,inbox,audits,setTime:(value:number)=>{time=value;},clock:()=>time};
}
function extension(request:CommandLicenseApplyRequest,result:CommandLicenseResult):CommandLicenseApplyRequest{
 if(!result.receipt)throw Error('Receipt fixture missing');
 return {...request,command_id:randomUUID(),revision:result.receipt.revision+1,expected_revision:result.receipt.revision,expected_projection_sha256:result.receipt.projection_sha256,period_end:'2027-01-01T00:00:00.000Z',settlement_reference:{invoice_id:'extension_invoice_fixture',decision_id:'extension_decision_fixture',period_start:request.period_end,period_end:'2027-01-01T00:00:00.000Z'}};
}

describe('C04 private admin validation before storage',()=>{
 it.each(['key-string','extra-input','extra-actor','overflow','dry-run-string'])('rejects %s without opening Firestore',async kind=>{
  const repository=new FirestoreCommandLicenseRepository(()=>{throw Error('DATABASE_MUST_NOT_OPEN');},()=>licenseNow);
  const input:Record<string,unknown>={scope:licenseScope(),generation:1,keyIds:['license_key_fixture'],enabled:true,expiresAt:'2027-12-31T00:00:00.000Z',planBinding:licensePlan()};
  if(kind==='key-string')input.keyIds='abc';if(kind==='extra-input')input.unreviewed=true;
  const operator=kind==='extra-actor'?{...actor,unreviewed:true}:actor;
  await expect(repository.configureBinding(input as unknown as CommandLicenseBindingInput,kind==='overflow'?Number.MAX_SAFE_INTEGER:0,operator as CommandLicenseAdminActor,kind==='dry-run-string'?'false' as unknown as boolean:true)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_INVALID'});
 });
 it('rejects adoption extra fields and exhausted revocation revisions before storage',async()=>{
  const repository=new FirestoreCommandLicenseRepository(()=>{throw Error('DATABASE_MUST_NOT_OPEN');},()=>licenseNow);
  const input={id:'adoption_fixture',scope:licenseScope(),licenseId:'license_fixture',planBinding:licensePlan(),expectedProjectionSha256:'a'.repeat(64),expiresAt:'2026-12-01T00:00:00.000Z',unreviewed:true};
  await expect(repository.configureAdoption(input as CommandLicenseAdoptionInput,0,actor,true)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_INVALID'});
  await expect(repository.revokeAdoption(licenseScope(),'adoption_fixture',Number.MAX_SAFE_INTEGER,actor,true)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADMIN_INVALID'});
 });
});

describe.skipIf(!enabled)('C04 isolated transactional Firestore receiver',()=>{
 it('C06 fences expired suspension durably and refuses late apply without advancing the predecessor',async()=>{
  const h=await setup(),grant=await h.apply(),at=Date.parse(h.request.period_end);
  await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);
  const request=licenseTransition(h.request,grant,'SUSPEND',at),hash=commandLicenseSha256(JSON.stringify(request));
  h.setTime(at);
  await expect(h.repository.fence(request,h.principal,hash,at)).rejects.toMatchObject({code:'COMMAND_LICENSE_FENCE_DENIED'});
  h.setTime(at+300001);const before=await h.current();
  const [one,two]=await Promise.all([h.repository.fence(request,h.principal,hash,h.clock()),h.repository.fence(request,h.principal,hash,h.clock())]);
  expect(one).toEqual(two);expect(one).toMatchObject({outcome:'FENCED',receipt:null,current:{revision:1},fence:{body_sha256:hash,command_id:request.command_id}});
  await expect(h.repository.transition(request,h.principal,hash,h.clock())).rejects.toMatchObject({code:'COMMAND_LICENSE_FENCED'});
  await expect(h.repository.fence(request,h.principal,'a'.repeat(64),h.clock())).rejects.toMatchObject({code:'COMMAND_LICENSE_IDEMPOTENCY_CONFLICT'});
  expect(await h.current()).toEqual(before);
  expect((await h.audits()).filter(a=>a.event==='LICENSE_FENCED')).toHaveLength(1);
  const next=licenseTransition(h.request,grant,'SUSPEND',h.clock());
  expect(await h.repository.transition(next,h.principal,commandLicenseSha256(JSON.stringify(next)),h.clock())).toMatchObject({outcome:'APPLIED',receipt:{revision:2}});
 },60000);
 it('C06 concurrent apply and fence at the proof deadline can commit only one inbox record',async()=>{
  const h=await setup(),grant=await h.apply(),at=Date.parse(h.request.period_end);
  await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);
  const request=licenseTransition(h.request,grant,'SUSPEND',at),hash=commandLicenseSha256(JSON.stringify(request));
  // Separate fixed clocks model two in-flight server attempts around the TTL boundary.
  const apply=new FirestoreCommandLicenseRepository(()=>h.db,()=>at+300000);
  const retire=new FirestoreCommandLicenseRepository(()=>h.db,()=>at+300001);
  const [application,withdrawal]=await Promise.allSettled([
    apply.transition(request,h.principal,hash,at+300000),
    retire.fence(request,h.principal,hash,at+300001),
  ]);
  expect(withdrawal.status).toBe('fulfilled');
  if(withdrawal.status!=='fulfilled')throw withdrawal.reason;
  const inbox=(await h.inbox()).filter(row=>row.command_id===request.command_id);
  expect(inbox).toHaveLength(1);
  if(withdrawal.value.outcome==='FENCED'){
   expect(application.status).toBe('rejected');
   expect(inbox[0]).toMatchObject({schema_version:'atendevendeia.command.license.fence-record.v1',body_sha256:hash});
   expect(await h.current()).toMatchObject({status:'ACTIVE'});
   await expect(apply.transition(request,h.principal,hash,at+300000)).rejects.toMatchObject({code:'COMMAND_LICENSE_FENCED'});
  }else{
   expect(withdrawal.value.outcome).toBe('ALREADY_APPLIED');
   expect(application.status).toBe('fulfilled');
   expect(inbox[0]).toEqual(withdrawal.value.receipt);
   expect(await h.current()).toMatchObject({status:'PAST_DUE'});
  }
  expect((await h.audits()).filter(a=>a.commandId===request.command_id&&['LICENSE_FENCED','LICENSE_APPLIED'].includes(a.event))).toHaveLength(1);
 },60000);
 it('C06 a committed suspension wins over a later fence and retains its receipt',async()=>{
  const h=await setup(),grant=await h.apply(),at=Date.parse(h.request.period_end);
  await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);h.setTime(at);
  const request=licenseTransition(h.request,grant,'SUSPEND',at),hash=commandLicenseSha256(JSON.stringify(request));
  const applied=await h.repository.transition(request,h.principal,hash,at);h.setTime(at+300001);
  expect(await h.repository.fence(request,h.principal,hash,h.clock())).toMatchObject({outcome:'ALREADY_APPLIED',receipt:applied.receipt});
  expect((await h.audits()).filter(a=>a.event==='LICENSE_FENCED')).toHaveLength(0);
 },60000);
 it('exposes the committed pinned grant through canonical service, T12/Evolution gating and C08 readers',async()=>{
  const h=await setup(),now=Date.now();h.setTime(now);
  await h.repository.configureBinding({...h.config,expiresAt:new Date(now+365*86400000).toISOString()},1,actor);
  h.request.period_start=new Date(now-3600000).toISOString();h.request.period_end=new Date(now+86400000).toISOString();
  h.request.settlement_reference={...h.request.settlement_reference,period_start:h.request.period_start,period_end:h.request.period_end};
  const result=await h.apply(),subscription=await h.current() as unknown as Subscription;
  expect(result.outcome).toBe('APPLIED');expect(result.receipt?.projection_sha256).toBe(licenseProjectionFingerprint(subscription));
  const mutable=vi.spyOn(currentCatalog,'getPlanDefinition').mockImplementation(code=>({code,features:['QUOTE'],limits:{aiActionsPerMonth:1,followUpsPerMonth:0,recoveryActionsPerMonth:0}}));
  try{
   const service=new FeatureEntitlementService(new FirestoreSubscriptionRepository());
   expect(await service.canUse(h.scope.local_tenant_id,'AI_CHAT')).toBe(true);expect(await service.getLimits(h.scope.local_tenant_id)).toEqual({aiActionsPerMonth:10000,followUpsPerMonth:3000,recoveryActionsPerMonth:1000});
   expect(planAllows(subscription,h.scope.local_tenant_id,now,'AI_CHAT')).toBe(true);expect(planAllows(subscription,'foreign',now,'AI_CHAT')).toBe(false);
   expect(buildCommandCommercialSnapshot([h.scope.local_tenant_id],[{tenantId:h.scope.local_tenant_id,subscription}],new Date(now).toISOString()).entitlements[0]).toMatchObject({active:true,limits:{aiActionsPerMonth:10000}});
   expect(await h.current()).toEqual(subscription);
  }finally{mutable.mockRestore();}
 },60000);
 it('runs the private manifest CLI against real transactions with dry-run then explicit revocation',async()=>{
  const h=await setup(),directory=mkdtempSync(join(tmpdir(),'command-license-admin-emulator-')),path=join(directory,'manifest.json');
  try{
   const manifest={schema_version:COMMAND_LICENSE_ADMIN_SCHEMA,operation:'configure_binding',target:{project_id:'demo-atendevende-t10',emulator_host:'127.0.0.1:8089'},actor,expected_version:1,input:{...h.config,enabled:false}};
   writeFileSync(path,JSON.stringify(manifest),{mode:0o600});
   const env={NODE_ENV:'test',FIREBASE_PROJECT_ID:'demo-atendevende-t10',FIRESTORE_EMULATOR_HOST:'127.0.0.1:8089',COMMAND_LICENSE_ADMIN_ENABLED:'true'},dependencies={repository:()=>h.repository};
   expect(await runCommandLicenseAdmin(['--manifest',path],env,dependencies)).toMatchObject({mode:'DRY_RUN',committed:false,candidate_version:2,binding_enabled:false});
   expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(h.scope.local_tenant_id).get()).data()).toMatchObject({enabled:true,version:1});
   expect((await h.audits()).filter(a=>a.event==='LICENSE_BINDING_CONFIGURED')).toHaveLength(1);
   expect(await runCommandLicenseAdmin(['--manifest',path,'--apply'],env,dependencies)).toMatchObject({mode:'APPLY',committed:true,candidate_version:2,binding_enabled:false});
   await expect(h.apply()).rejects.toMatchObject({code:'COMMAND_LICENSE_SCOPE_DENIED'});
   expect((await h.audits()).filter(a=>a.event==='LICENSE_BINDING_CONFIGURED')).toHaveLength(2);
   await expect(runCommandLicenseAdmin(['--manifest',path,'--apply'],env,dependencies)).rejects.toMatchObject({code:'COMMAND_LICENSE_BINDING_CONFLICT'});
  }finally{rmSync(directory,{recursive:true,force:true});}
 },60000);
 it('applies once across concurrent instances and atomically records subscription, origin, receipt and audit',async()=>{
  const h=await setup(),workers=Array.from({length:6},()=>new FirestoreCommandLicenseRepository(()=>h.db,h.clock));
  const results=await Promise.all(workers.map(r=>r.apply(h.request,h.principal,licenseBodyHash(h.request),licenseNow)));
  expect(results.filter(r=>r.outcome==='APPLIED')).toHaveLength(1);expect(results.filter(r=>r.outcome==='ALREADY_APPLIED')).toHaveLength(5);
  const subscription=await h.current(),state=(await h.db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(h.scope.local_tenant_id).get()).data();
  expect(subscription).toMatchObject({source:'COMMAND_C04',tenantId:h.scope.local_tenant_id,planCode:'PRO',status:'ACTIVE'});
  expect(state?.projectionSha256).toBe(licenseProjectionFingerprint(subscription));expect(await h.inbox()).toHaveLength(1);expect((await h.audits()).filter(a=>a.event==='LICENSE_APPLIED')).toHaveLength(1);
  for(const collection of ['users','businessProfiles','businessCapabilityAssignments','merchantPaymentConnections','merchantEvolutionConnections'])expect((await h.db.collection(collection).doc(h.scope.local_tenant_id).get()).exists).toBe(false);
 },60000);
 it('scopes a command id to its issuer and denies reuse on a second independently authorized tenant',async()=>{
  const a=await setup(),b=await setup();b.request.command_id=a.request.command_id;
  const results=await Promise.allSettled([a.apply(),b.apply()]);expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const failed=results.find(x=>x.status==='rejected');expect(failed&&failed.status==='rejected'?failed.reason:null).toMatchObject({code:'COMMAND_LICENSE_IDEMPOTENCY_CONFLICT'});
  expect([await a.current(),await b.current()].filter(Boolean)).toHaveLength(1);
 },60000);
 it('admits one of two different first-grant operations through the initial revision CAS',async()=>{
  const h=await setup(),other={...h.request,command_id:randomUUID(),license_id:'other_license_fixture'};
  const results=await Promise.allSettled([h.apply(),h.apply(other)]);expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  const rejected=results.find(r=>r.status==='rejected');expect(rejected&&rejected.status==='rejected'?rejected.reason.message:'').toMatch(/COMMAND_LICENSE_(PROJECTION|REVISION)_CONFLICT/);
  expect(await h.inbox()).toHaveLength(1);expect((await h.audits()).filter(a=>a.event==='LICENSE_APPLIED')).toHaveLength(1);
  expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(h.scope.local_tenant_id).get()).get('revision')).toBe(1);
 },60000);
 it('rejects a foreign or absent binding before reading tenant, subscription, state, adoption or inbox',async()=>{
  const h=await setup(),other=await setup(),reads:string[]=[],run=h.db.runTransaction.bind(h.db);
  const watched=new Proxy(h.db,{get(target,key){if(key==='runTransaction')return (callback:(tx:Transaction)=>Promise<unknown>)=>run(tx=>callback(new Proxy(tx,{get(transaction,member){
   if(member==='get')return (ref:DocumentReference)=>{reads.push(ref.path);return transaction.get(ref);};
   if(member==='getAll')return (...refs:DocumentReference[])=>{reads.push(...refs.map(ref=>ref.path));return transaction.getAll(...refs);};
   const value=Reflect.get(transaction,member,transaction);return typeof value==='function'?value.bind(transaction):value;
  }})));const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}}) as Firestore;
  const repository=new FirestoreCommandLicenseRepository(()=>watched,h.clock);
  for(const tenant of [other.scope.local_tenant_id,'c04_missing_'+randomUUID().replaceAll('-','')]){
   const request={...h.request,scope:{...h.scope,local_tenant_id:tenant},adoption_reference:{adoption_id:'foreign_approval',version:1}};
   reads.length=0;await expect(repository.apply(request,h.principal,licenseBodyHash(request),licenseNow)).rejects.toMatchObject({code:'COMMAND_LICENSE_SCOPE_DENIED',status:403});
   expect(reads).toEqual([COMMAND_LICENSE_COLLECTIONS.bindings+'/'+tenant]);
   reads.length=0;await expect(repository.receipt(licenseReceiptRequest(request),h.principal,licenseNow)).rejects.toMatchObject({code:'COMMAND_LICENSE_SCOPE_DENIED',status:403});
   expect(reads).toEqual([COMMAND_LICENSE_COLLECTIONS.bindings+'/'+tenant]);
  }
  expect(await other.current()).toBeUndefined();expect(await other.inbox()).toHaveLength(0);
 },60000);
 it('serializes competing revisions and recognizes historical application after restart and expiration',async()=>{
  const h=await setup(),first=await h.apply(),next=extension(h.request,first),other={...next,command_id:randomUUID()};
  const results=await Promise.allSettled([h.apply(next),h.apply(other)]);expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(await h.inbox()).toHaveLength(2);
  const before=await h.current();h.setTime(Date.parse('2027-02-01T00:00:00.000Z'));
  const restarted=new FirestoreCommandLicenseRepository(()=>h.db,h.clock),history=await restarted.apply(h.request,h.principal,licenseBodyHash(h.request),h.clock());
  expect(history).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{revision:1},current:{revision:2,integrity:'CONSISTENT'}});expect(await h.current()).toEqual(before);
  expect(await restarted.receipt(licenseReceiptRequest(h.request),h.principal,h.clock())).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{body_sha256:licenseBodyHash(h.request)}});
 },60000);
 it('does not call an expired ACTIVE projection a renewable or reactivate it',async()=>{
  const h=await setup(),first=await h.apply(),next=extension(h.request,first),before=await h.current();h.setTime(Date.parse(h.request.period_end));
  await expect(h.apply(next)).rejects.toMatchObject({code:'COMMAND_LICENSE_REVISION_CONFLICT'});expect(await h.current()).toEqual(before);expect(await h.inbox()).toHaveLength(1);
 },60000);
 it('C06 renews paid contiguous coverage after expiration once, preserving old receipt and rejecting competing revision',async()=>{
  const h=await setup(),first=await h.apply(),renewal={...extension(h.request,first),schema_version:COMMAND_LICENSE_RENEW_SCHEMA as typeof COMMAND_LICENSE_RENEW_SCHEMA};
  h.setTime(Date.parse(h.request.period_end)+1);
  const before=await h.current(),results=await Promise.all([h.apply(renewal),h.apply(renewal)]);
  expect(results.map(r=>r.outcome).sort()).toEqual(['ALREADY_APPLIED','APPLIED']);
  expect(await h.current()).toMatchObject({id:before?.id,createdAt:before?.createdAt,periodEnd:renewal.period_end,status:'ACTIVE'});
  expect(await h.inbox()).toHaveLength(2);
  expect(await h.receipt(h.request)).toMatchObject({receipt:{revision:1},current:{revision:2,integrity:'CONSISTENT'}});
  await expect(h.apply({...renewal,command_id:randomUUID()})).rejects.toMatchObject({code:'COMMAND_LICENSE_PROJECTION_CONFLICT'});
 },60000);
 it('C06 applies transitions and quota fences on the existing projection and receipt chain',async()=>{
  const h=await setup(),first=await h.apply(),at=Date.parse(h.request.period_end)+1;
  h.setTime(at);
  const suspend=licenseTransition(h.request,first,'SUSPEND',at),hash=(x:unknown)=>commandLicenseSha256(JSON.stringify(x));
  await expect(h.repository.transition(suspend,h.principal,hash(suspend),at)).rejects.toMatchObject({code:'COMMAND_LICENSE_LIFECYCLE_POLICY_DENIED'});
  await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);
  const [a,b]=await Promise.all([h.repository.transition(suspend,h.principal,hash(suspend),at),h.repository.transition(suspend,h.principal,hash(suspend),at)]);
  expect([a.outcome,b.outcome].sort()).toEqual(['ALREADY_APPLIED','APPLIED']);
  expect(await h.current()).toMatchObject({status:'PAST_DUE'});
  const reactivate=licenseTransition(suspend,a,'REACTIVATE',at);
  const next=await h.repository.transition(reactivate,h.principal,hash(reactivate),at);
  expect(next.receipt?.revision).toBe(3);expect(await h.current()).toMatchObject({status:'ACTIVE',periodStart:h.request.period_end,periodEnd:reactivate.period_end});
  const refund=licenseTransition(reactivate,next,'REFUND_REVOKE',at);
  await h.repository.transition(refund,h.principal,hash(refund),at);
  expect(await h.current()).toMatchObject({status:'CANCELLED'});expect(await h.inbox()).toHaveLength(4);
  expect(await h.receipt(h.request)).toMatchObject({receipt:{revision:1},current:{revision:4,integrity:'CONSISTENT'}});
 },60000);
 it.each(['REACTIVATE','REFUND_REVOKE'] as const)('C06 %s fence is durable and never admits a late expired command',async action=>{
  const h=await setup(),first=await h.apply(),at=Date.parse(h.request.period_end)+1;
  h.setTime(at);await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);
  const hash=(x:unknown)=>commandLicenseSha256(JSON.stringify(x));
  const suspend=licenseTransition(h.request,first,'SUSPEND',at);
  let prior=h.request as typeof h.request|typeof suspend,receipt=first;
  if(action==='REACTIVATE'){receipt=await h.repository.transition(suspend,h.principal,hash(suspend),at);prior=suspend;}
  const request=licenseTransition(prior,receipt,action,at);
  await expect(h.repository.fence(request,h.principal,hash(request),at)).rejects.toMatchObject({code:'COMMAND_LICENSE_FENCE_DENIED'});
  h.setTime(at+300001);
  const [a,b]=await Promise.all([h.repository.fence(request,h.principal,hash(request),h.clock()),h.repository.fence(request,h.principal,hash(request),h.clock())]);
  expect(a).toEqual(b);expect(a).toMatchObject({outcome:'FENCED',fence:{command_id:request.command_id,body_sha256:hash(request)}});
  await expect(h.repository.transition(request,h.principal,hash(request),h.clock())).rejects.toMatchObject({code:'COMMAND_LICENSE_FENCED'});
  await expect(h.repository.fence(request,h.principal,'b'.repeat(64),h.clock())).rejects.toMatchObject({code:'COMMAND_LICENSE_IDEMPOTENCY_CONFLICT'});
  expect(await h.current()).toMatchObject({status:action==='REACTIVATE'?'PAST_DUE':'ACTIVE'});
  const fresh=licenseTransition(prior,receipt,action,h.clock());
  const applied=await h.repository.transition(fresh,h.principal,hash(fresh),h.clock());
  expect(applied.outcome).toBe('APPLIED');
  h.setTime(h.clock()+300001);
  expect(await h.repository.fence(fresh,h.principal,hash(fresh),h.clock())).toMatchObject({outcome:'ALREADY_APPLIED',receipt:applied.receipt});
  expect(await h.current()).toMatchObject({status:action==='REACTIVATE'?'ACTIVE':'CANCELLED'});
  expect((await h.audits()).filter(a=>a.event==='LICENSE_FENCED'&&a.commandId===request.command_id)).toHaveLength(1);
 },60000);
 it('C06 migration fencing retains old plan and permits exactly one fresh destination command',async()=>{
  const h=await setup(),first=await h.apply(),at=Date.parse(h.request.period_end)+1;h.setTime(at);
  await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);
  const change=licenseTransition(h.request,first,'MIGRATE_PLAN',at),hash=commandLicenseSha256(JSON.stringify(change));
  const apply=new FirestoreCommandLicenseRepository(()=>h.db,()=>at+300000);
  const retire=new FirestoreCommandLicenseRepository(()=>h.db,()=>at+300001);
  const [application,withdrawal]=await Promise.allSettled([apply.transition(change,h.principal,hash,at+300000),retire.fence(change,h.principal,hash,at+300001)]);
  expect(withdrawal.status).toBe('fulfilled');
  if(withdrawal.status!=='fulfilled')throw withdrawal.reason;
  const inbox=(await h.inbox()).filter(row=>row.command_id===change.command_id);expect(inbox).toHaveLength(1);
  if(withdrawal.value.outcome==='FENCED'){
   expect(application.status).toBe('rejected');
   expect(await h.current()).toMatchObject({planCode:h.request.plan_binding.local_plan_code});
   await expect(apply.transition(change,h.principal,hash,at+300000)).rejects.toMatchObject({code:'COMMAND_LICENSE_FENCED'});
   h.setTime(at+300001);const next=licenseTransition(h.request,first,'MIGRATE_PLAN',h.clock());
   expect(await h.repository.transition(next,h.principal,commandLicenseSha256(JSON.stringify(next)),h.clock())).toMatchObject({outcome:'APPLIED',receipt:{revision:2}});
  }else{
   expect(withdrawal.value.outcome).toBe('ALREADY_APPLIED');expect(application.status).toBe('fulfilled');expect(inbox[0]).toEqual(withdrawal.value.receipt);
  }
  expect(await h.current()).toMatchObject({planCode:'PREMIUM',periodStart:h.request.period_end});
  expect((await h.audits()).filter(a=>a.commandId===change.command_id&&['LICENSE_FENCED','LICENSE_APPLIED'].includes(a.event))).toHaveLength(1);
 },60000);
 it('C06 migration changes the authorized mapping atomically and rejects old binding reuse',async()=>{
  const h=await setup(),first=await h.apply(),at=Date.parse(h.request.period_end)+1;h.setTime(at);
  await h.repository.configureBinding({...h.config,lifecyclePolicy:lifecyclePolicy()},1,actor);
  const change=licenseTransition(h.request,first,'MIGRATE_PLAN',at),hash=commandLicenseSha256(JSON.stringify(change));
  const applied=await h.repository.transition(change,h.principal,hash,at);
  expect(applied.receipt).toMatchObject({revision:2,binding_version:3});
  expect(await h.current()).toMatchObject({planCode:'PREMIUM',periodStart:h.request.period_end});
  expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(h.scope.local_tenant_id).get()).data()).toMatchObject({version:3,planBinding:change.plan_binding});
  await expect(h.repository.configureBinding(h.config,3,actor)).rejects.toMatchObject({code:'COMMAND_LICENSE_BINDING_CONFLICT'});
 },60000);
 it('detects out-of-band edits and reports historical proof separately from current integrity',async()=>{
  const h=await setup(),first=await h.apply(),next=extension(h.request,first);await h.db.collection('subscriptions').doc(h.scope.local_tenant_id).update({updatedAt:'2026-11-30T12:00:01.000Z'});
  const changed=await h.current();await expect(h.apply(next)).rejects.toMatchObject({code:'COMMAND_LICENSE_PROJECTION_CONFLICT'});expect(await h.current()).toEqual(changed);
  expect(await h.receipt()).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{projection_sha256:first.receipt?.projection_sha256},current:{integrity:'MISMATCH'}});
 },60000);
 it('does not infer a tenant from binding or an orphan subscription',async()=>{
  const h=await setup();await h.db.collection('tenants').doc(h.scope.local_tenant_id).delete();
  await expect(h.apply()).rejects.toMatchObject({code:'COMMAND_LICENSE_TENANT_UNAVAILABLE'});expect(await h.inbox()).toHaveLength(0);expect(await h.current()).toBeUndefined();
 },60000);
 it('adopts only the specifically approved snapshot and consumes approval in the same transaction',async()=>{
  const h=await setup(),legacy=licenseLegacySubscription(h.scope);await h.db.collection('subscriptions').doc(h.scope.local_tenant_id).create(legacy);
  const input={id:'adoption_'+h.scope.local_tenant_id,scope:h.scope,licenseId:h.request.license_id,planBinding:h.request.plan_binding,expectedProjectionSha256:licenseProjectionFingerprint(legacy),expiresAt:'2026-12-01T00:00:00.000Z'};
  const dry=await h.repository.configureAdoption(input,0,actor,true);expect(dry.changed).toBe(false);expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(h.scope,input.id)).get()).exists).toBe(false);
  await h.repository.configureAdoption(input,0,actor);h.request.expected_projection_sha256=input.expectedProjectionSha256;h.request.adoption_reference={adoption_id:input.id,version:1};
  await h.apply();expect(await h.current()).toMatchObject({id:legacy.id,createdAt:legacy.createdAt,source:'COMMAND_C04'});
  const ticket=(await h.db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(h.scope,input.id)).get()).data();expect(ticket).toMatchObject({state:'CONSUMED',version:2,consumedByCommandId:h.request.command_id});
  await expect(h.repository.revokeAdoption(h.scope,input.id,2,actor)).rejects.toMatchObject({code:'COMMAND_LICENSE_ADOPTION_CONFLICT'});
  h.setTime(Date.parse('2026-12-02T00:00:00.000Z'));expect((await h.apply()).outcome).toBe('ALREADY_APPLIED');
 },60000);
 it('serializes adoption revocation with grant instead of using an approval read outside the transaction',async()=>{
  const h=await setup(),legacy=licenseLegacySubscription(h.scope);await h.db.collection('subscriptions').doc(h.scope.local_tenant_id).create(legacy);
  const input={id:'adoption_'+h.scope.local_tenant_id,scope:h.scope,licenseId:h.request.license_id,planBinding:h.request.plan_binding,expectedProjectionSha256:licenseProjectionFingerprint(legacy),expiresAt:'2026-12-01T00:00:00.000Z'};
  await h.repository.configureAdoption(input,0,actor);h.request.expected_projection_sha256=input.expectedProjectionSha256;h.request.adoption_reference={adoption_id:input.id,version:1};
  const results=await Promise.allSettled([h.repository.revokeAdoption(h.scope,input.id,1,actor),h.apply()]);
  expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
  const ticket=(await h.db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(h.scope,input.id)).get()).data(),subscription=await h.current();
  if(ticket?.state==='REVOKED'){expect(subscription).toEqual(legacy);expect(await h.inbox()).toHaveLength(0);}else{expect(ticket?.state).toBe('CONSUMED');expect(subscription?.source).toBe('COMMAND_C04');}
 },60000);
 it.each(['inactive','expired','custom','unknown-field'])('refuses unsafe %s adoption without modifying existing records',async kind=>{
  const h=await setup(),legacy=licenseLegacySubscription(h.scope),data:Record<string,unknown>={...legacy};if(kind==='inactive')data.status='CANCELLED';if(kind==='expired')data.periodEnd=new Date(licenseNow).toISOString();if(kind==='custom')data.effectiveLimits={aiActionsPerMonth:50001};if(kind==='unknown-field')data.extra='do not drop';await h.db.collection('subscriptions').doc(h.scope.local_tenant_id).create(data);
  const digest=kind==='unknown-field'?'a'.repeat(64):licenseProjectionFingerprint(data);
  await expect(h.repository.configureAdoption({id:'adoption_'+h.scope.local_tenant_id,scope:h.scope,licenseId:h.request.license_id,planBinding:h.request.plan_binding,expectedProjectionSha256:digest,expiresAt:'2026-12-01T00:00:00.000Z'},0,actor)).rejects.toThrow(/COMMAND_LICENSE_(ADOPTION_INVALID|SOURCE_INVALID)/);
  expect(await h.current()).toEqual(data);expect(await h.inbox()).toHaveLength(0);
 },60000);
 it('fences stale key generations and requires CAS for private binding administration',async()=>{
  const h=await setup();await expect(h.repository.configureBinding(h.config,0,actor)).rejects.toMatchObject({code:'COMMAND_LICENSE_BINDING_CONFLICT'});
  const rotated={...h.config,keyIds:['license_key_rotated'],generation:2};const dry=await h.repository.configureBinding(rotated,1,actor,true);expect(dry.changed).toBe(false);
  expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(h.scope.local_tenant_id).get()).get('version')).toBe(1);
  await h.repository.configureBinding(rotated,1,actor);await expect(h.apply()).rejects.toMatchObject({code:'COMMAND_LICENSE_SCOPE_DENIED'});
  const principal={...h.principal,keyId:'license_key_rotated',generation:2};expect((await h.repository.apply(h.request,principal,licenseBodyHash(h.request),licenseNow)).receipt?.binding_version).toBe(2);
  await expect(h.repository.configureBinding({...rotated,scope:{...h.scope,command_subscription_id:'other_subscription'}},2,actor)).rejects.toMatchObject({code:'COMMAND_LICENSE_BINDING_CONFLICT'});
 },60000);
 it('makes binding revocation effective before any later grant or receipt and preserves already granted history',async()=>{
  const h=await setup();const results=await Promise.allSettled([h.apply(),h.repository.configureBinding({...h.config,enabled:false},1,actor)]);
  expect(results[1].status).toBe('fulfilled');await expect(h.apply()).rejects.toMatchObject({code:'COMMAND_LICENSE_SCOPE_DENIED'});await expect(h.receipt()).rejects.toMatchObject({code:'COMMAND_LICENSE_SCOPE_DENIED'});
  if(results[0].status==='fulfilled'){expect(await h.current()).toMatchObject({source:'COMMAND_C04'});expect(await h.inbox()).toHaveLength(1);}else{expect(await h.current()).toBeUndefined();expect(await h.inbox()).toHaveLength(0);}
 },60000);
 it('rolls back all queued domain writes when a failure is injected before transaction commit',async()=>{
  const h=await setup(),run=h.db.runTransaction.bind(h.db);
  const database=new Proxy(h.db,{get(target,key){if(key==='runTransaction')return (fn:(tx:Transaction)=>Promise<unknown>)=>run(tx=>{
   let writes=0;const proxy=new Proxy(tx,{get(transaction,member){const value=Reflect.get(transaction,member,transaction);if(['set','create','update'].includes(String(member)))return (...args:unknown[])=>{const result=Reflect.apply(value,transaction,args);if(++writes===3)throw Error('INJECTED_BEFORE_COMMIT');return result;};return typeof value==='function'?value.bind(transaction):value;}});return fn(proxy);
  });const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}}) as Firestore;
  const failed=new FirestoreCommandLicenseRepository(()=>database,h.clock);await expect(failed.apply(h.request,h.principal,licenseBodyHash(h.request),licenseNow)).rejects.toThrow('INJECTED_BEFORE_COMMIT');
  expect(await h.current()).toBeUndefined();expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(h.scope.local_tenant_id).get()).exists).toBe(false);expect(await h.inbox()).toHaveLength(0);expect((await h.audits()).filter(a=>a.event==='LICENSE_APPLIED')).toHaveLength(0);
 },60000);
 it('revalidates private authority after staged writes and rolls back on revocation before commit',async()=>{
  const h=await setup(),run=h.db.runTransaction.bind(h.db);let writes=0;
  const watched=new Proxy(h.db,{get(target,key){if(key==='runTransaction')return (callback:(tx:Transaction)=>Promise<unknown>)=>run(tx=>callback(new Proxy(tx,{get(transaction,member){
   const value=Reflect.get(transaction,member,transaction);if(['set','create','update'].includes(String(member)))return (...args:unknown[])=>{writes++;return Reflect.apply(value,transaction,args);};return typeof value==='function'?value.bind(transaction):value;
  }})));const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}}) as Firestore;
  const repository=new FirestoreCommandLicenseRepository(()=>watched,h.clock),attempt={assertCurrentAuthority(){if(writes>0)throw new CommandLicenseError('COMMAND_LICENSE_AUTH_DENIED',401);}};
  await expect(repository.apply(h.request,h.principal,licenseBodyHash(h.request),licenseNow,attempt)).rejects.toMatchObject({code:'COMMAND_LICENSE_AUTH_DENIED'});expect(writes).toBeGreaterThan(0);
  expect(await h.current()).toBeUndefined();expect(await h.inbox()).toHaveLength(0);expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(h.scope.local_tenant_id).get()).exists).toBe(false);expect((await h.audits()).filter(a=>a.event==='LICENSE_APPLIED')).toHaveLength(0);
 },60000);
 it('checks private authority again on a Firestore retry before any new binding read',async()=>{
  const h=await setup(),run=h.db.runTransaction.bind(h.db);let permitted=true,attempts=0,checks=0,reads=0;
  const watched=new Proxy(h.db,{get(target,key){if(key==='runTransaction')return (callback:(tx:Transaction)=>Promise<unknown>)=>run(tx=>{
   attempts++;return callback(new Proxy(tx,{get(transaction,member){
    if(member==='get')return (ref:DocumentReference)=>{reads++;return transaction.get(ref);};
    if(member==='getAll')return async(...refs:DocumentReference[])=>{const result=await transaction.getAll(...refs);if(attempts===1){permitted=false;throw Object.assign(new Error('synthetic-transaction-aborted'),{code:10});}return result;};
    const value=Reflect.get(transaction,member,transaction);return typeof value==='function'?value.bind(transaction):value;
   }}));
  });const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;}}) as Firestore;
  const repository=new FirestoreCommandLicenseRepository(()=>watched,h.clock),attempt={assertCurrentAuthority(){checks++;if(!permitted)throw new CommandLicenseError('COMMAND_LICENSE_AUTH_DENIED',401);}};
  await expect(repository.apply(h.request,h.principal,licenseBodyHash(h.request),licenseNow,attempt)).rejects.toMatchObject({code:'COMMAND_LICENSE_AUTH_DENIED'});
  expect(attempts).toBe(2);expect(reads).toBe(1);expect(checks).toBeGreaterThanOrEqual(3);expect(await h.current()).toBeUndefined();expect(await h.inbox()).toHaveLength(0);
 },60000);
 it('does not reopen an old operation when its inbox is missing and revision state survives',async()=>{
  const h=await setup();await h.apply();const before=await h.current();
  await h.db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).doc(commandLicenseInboxId(h.scope,h.request.command_id)).delete();
  expect(await h.receipt()).toMatchObject({outcome:'NOT_FOUND',receipt:null,current:{revision:1,integrity:'CONSISTENT'}});
  await expect(h.apply()).rejects.toMatchObject({code:'COMMAND_LICENSE_PROJECTION_CONFLICT'});expect(await h.current()).toEqual(before);expect(await h.inbox()).toHaveLength(0);
  expect((await h.db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(h.scope.local_tenant_id).get()).get('revision')).toBe(1);
 },60000);
 it.each(['foreign-subscription','foreign-state'])('preserves incompatible first-paid candidate %s records and blocks reinterpretation',async kind=>{
  const h=await setup(),scope={command_tenant_id:h.scope.command_tenant_id,command_product_id:h.scope.command_product_id,command_source_id:h.scope.command_source_id,customer_id:h.scope.command_customer_id,customer_binding_id:h.scope.customer_binding_id,subscription_id:h.scope.command_subscription_id,local_tenant_id:h.scope.local_tenant_id,write_binding_id:randomUUID(),binding_generation:1};
  const metadata={licenseId:h.request.license_id,revision:1,scope,commandId:h.request.command_id,bodySha256:licenseBodyHash(h.request),projectionSha256:'a'.repeat(64),appliedAt:new Date(licenseNow).toISOString()};
  const record=kind==='foreign-subscription'?{...licenseLegacySubscription(h.scope),commandCatalog:{version:h.request.plan_binding.catalog_version,sha256:h.request.plan_binding.catalog_sha256},commandLicense:metadata}:{schemaVersion:1,...metadata};
  const collection=kind==='foreign-subscription'?'subscriptions':COMMAND_LICENSE_COLLECTIONS.state;
  await h.db.collection(collection).doc(h.scope.local_tenant_id).create(record);
  await expect(h.apply()).rejects.toMatchObject({code:'COMMAND_LICENSE_PROJECTION_CONFLICT'});
  expect(await h.receipt()).toMatchObject({outcome:'NOT_FOUND',receipt:null,current:{integrity:'MISMATCH'}});
  expect((await h.db.collection(collection).doc(h.scope.local_tenant_id).get()).data()).toEqual(record);expect(await h.inbox()).toHaveLength(0);
  if(kind==='foreign-state')expect(await h.current()).toBeUndefined();
 },60000);
 it('reconciles an acknowledged-lost commit by the exact durable receipt without another mutation',async()=>{
  const h=await setup();await h.apply();const before=await h.current(),restarted=new FirestoreCommandLicenseRepository(()=>h.db,h.clock);
  const result=await restarted.receipt(licenseReceiptRequest(h.request),h.principal,licenseNow);expect(result).toMatchObject({outcome:'ALREADY_APPLIED',receipt:{command_id:h.request.command_id,body_sha256:licenseBodyHash(h.request)}});
  expect((await restarted.apply(h.request,h.principal,licenseBodyHash(h.request),licenseNow)).outcome).toBe('ALREADY_APPLIED');expect(await h.current()).toEqual(before);
  const absent={...h.request,command_id:randomUUID()};expect(await restarted.receipt(licenseReceiptRequest(absent),h.principal,licenseNow)).toMatchObject({outcome:'NOT_FOUND',receipt:null});
 },60000);
 it('reserves nonces durably across instances and never relies on expired TTL cleanup',async()=>{
  const h=await setup(),binding=licenseHash(h.scope),nonce=randomBytes(16).toString('hex'),stores=Array.from({length:5},()=>new FirestoreCommandLicenseNonceStore(()=>h.db));
  expect((await Promise.all(stores.map(s=>s.claim(binding,nonce,licenseNow,licenseNow+330000)))).filter(Boolean)).toHaveLength(1);
  const rows=await h.db.collection(COMMAND_LICENSE_COLLECTIONS.nonces).where('bindingId','==',binding).get();expect(rows.size).toBe(1);await rows.docs[0].ref.update({expiresAt:Timestamp.fromMillis(licenseNow-1)});
  expect(await stores[0].claim(binding,nonce,licenseNow+600000,licenseNow+930000)).toBe(false);expect(await stores[0].claim(licenseHash(['other',h.scope]),nonce,licenseNow,licenseNow+330000)).toBe(true);
 },60000);
});
