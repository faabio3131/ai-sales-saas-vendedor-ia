import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {getFirestore,type Firestore,type Transaction,type DocumentReference} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {AtendeLicenseContractError,type AtendeLicenseApplyCommand} from '../src/commandLicense/contract';
import {FirestoreCommandLicenseStore} from '../src/commandLicense/firestoreStore';
import {COMMAND_LICENSE_COLLECTIONS,commandLicenseInboxId,commandLicenseProjectionHash} from '../src/commandLicense/model';
import type {Subscription} from '../src/plans/model';
import {FeatureEntitlementService} from '../src/plans/service';
import {FirestoreSubscriptionRepository} from '../src/plans/firestoreRepository';
import {planAllows} from '../src/retail/plan';
import {buildCommandCommercialSnapshot} from '../src/command/readModel';
import {LICENSE_FIXTURE_NOW,licenseFixtureAttempt,licenseFixtureBinding,licenseFixtureCommand,licenseFixtureReceipt} from './helpers/commandLicenseFixtures';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'||
 process.env.GOOGLE_APPLICATION_CREDENTIALS||process.env.GOOGLE_CLOUD_KEYFILE_JSON||process.env.GCLOUD_KEYFILE_PATH))throw Error('Unsafe native license emulator configuration.');
async function setup(initialNow=LICENSE_FIXTURE_NOW){
 const db=getFirestore(ensureFirebaseAdminApp()),command=licenseFixtureCommand(initialNow),tenant=command.scope.local_tenant_id;let now=initialNow;
 const store=new FirestoreCommandLicenseStore(()=>db,()=>now),binding=licenseFixtureBinding(command,initialNow);
 await db.collection('tenants').doc(tenant).create({id:tenant,status:'ACTIVE',privateNote:'DO_NOT_EXPORT'});
 await store.provisionBinding(binding,0,'fixture_operator');
 const attempt=(request=command,keyId='license_fixture_key')=>licenseFixtureAttempt(request,now,keyId);
 const rows=async()=>{
  const [subscription,state]=await db.getAll(db.collection('subscriptions').doc(tenant),db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(tenant));
  const [inbox,audit,nonces,bindingAudit]=await Promise.all([COMMAND_LICENSE_COLLECTIONS.inbox,COMMAND_LICENSE_COLLECTIONS.audit,COMMAND_LICENSE_COLLECTIONS.nonces,COMMAND_LICENSE_COLLECTIONS.bindingAudit].map(name=>db.collection(name).where('tenantId','==',tenant).get()));
  return {subscription:subscription.data(),state:state.data(),inbox:inbox.docs.map(d=>d.data()),audit:audit.docs.map(d=>d.data()),nonces:nonces.docs.map(d=>d.data()),bindingAudit:bindingAudit.docs.map(d=>d.data())};
 };
 return {db,command,tenant,store,binding,attempt,rows,setNow:(value:number)=>{now=value;},clock:()=>now};
}

describe.skipIf(!enabled)('native C04 real Firestore atomic license receiver',()=>{
 it('commits the canonical subscription, state, immutable receipt, nonce and audit together and serves every entitlement reader',async()=>{
  const now=Date.now(),h=await setup(now),applied=await h.store.apply(h.command,h.attempt()),rows=await h.rows(),sub=rows.subscription as Subscription;
  expect(applied.result).toBe('APPLIED');expect(rows.inbox).toHaveLength(1);expect(rows.audit).toHaveLength(1);expect(rows.nonces).toHaveLength(1);
  expect(sub).toMatchObject({id:h.command.license_id,tenantId:h.tenant,planCode:'BASIC',status:'ACTIVE',effectiveLimits:{aiActionsPerMonth:500},
   commandCatalog:{version:h.command.plan_binding.catalog_version,sha256:h.command.plan_binding.catalog_sha256},commandLicense:{scope:h.command.scope,commandId:h.command.command_id}});
  expect(rows.state?.projectionSha256).toBe(commandLicenseProjectionHash(sub));expect(rows.inbox[0].receipt).toEqual(applied.receipt);
  expect(rows.nonces[0].expiresAt.toMillis()).toBeGreaterThanOrEqual(now+330_000);
  expect(await new FeatureEntitlementService(new FirestoreSubscriptionRepository()).canUse(h.tenant,'AI_CHAT')).toBe(true);
  expect(planAllows(sub,h.tenant,now,'AI_CHAT')).toBe(true);
  expect(buildCommandCommercialSnapshot([h.tenant],[{tenantId:h.tenant,subscription:sub}],new Date(now).toISOString()).entitlements[0].limits.aiActionsPerMonth).toBe(500);
  expect(JSON.stringify(applied)).not.toContain('DO_NOT_EXPORT');
 },60_000);
 it('deduplicates simultaneous attempts across independent stores without losing any nonce/audit',async()=>{
  const h=await setup(),outcomes=await Promise.allSettled(Array.from({length:4},()=>new FirestoreCommandLicenseStore(()=>h.db,h.clock).apply(h.command,h.attempt())));
  expect(outcomes.every(row=>row.status==='fulfilled')).toBe(true);
  const results=outcomes.map(row=>{if(row.status==='rejected')throw row.reason;return row.value;});
  expect(results.filter(row=>row.result==='APPLIED')).toHaveLength(1);expect(results.filter(row=>row.result==='ALREADY_APPLIED')).toHaveLength(3);
  for(const row of results)expect(row.receipt).toEqual(results[0].receipt);
  const rows=await h.rows();expect(rows.inbox).toHaveLength(1);expect(rows.nonces).toHaveLength(4);expect(rows.audit).toHaveLength(4);
 },60_000);
 it('admits one transport nonce across concurrent requests and never relies on TTL cleanup',async()=>{
  const h=await setup(),attempt=h.attempt(),outcomes=await Promise.allSettled([h.store.apply(h.command,attempt),h.store.apply(h.command,attempt)]);
  expect(outcomes.filter(row=>row.status==='fulfilled')).toHaveLength(1);
  expect(outcomes.find(row=>row.status==='rejected')).toMatchObject({reason:{code:'ATENDE_LICENSE_REPLAY_DENIED'}});
  h.setNow(LICENSE_FIXTURE_NOW+900_000);
  const replay={...h.attempt(),identity:{...h.attempt().identity,nonce:attempt.identity.nonce}};
  await expect(h.store.apply(h.command,replay)).rejects.toMatchObject({code:'ATENDE_LICENSE_REPLAY_DENIED'});
  const rows=await h.rows();expect(rows.nonces).toHaveLength(1);expect(rows.audit).toHaveLength(1);
 },60_000);
 it('uses one revision CAS for two different first-grant commands',async()=>{
  const h=await setup(),other={...h.command,command_id:randomUUID(),license_id:randomUUID()};
  const results=await Promise.allSettled([h.store.apply(h.command,h.attempt()),h.store.apply(other,h.attempt(other))]);
  expect(results.filter(row=>row.status==='fulfilled')).toHaveLength(1);expect(results.find(row=>row.status==='rejected')).toMatchObject({reason:{code:'ATENDE_LICENSE_REVISION_CONFLICT'}});
  const rows=await h.rows();expect(rows.state?.revision).toBe(1);expect(rows.inbox).toHaveLength(1);expect(rows.audit).toHaveLength(2);
  expect(rows.audit.filter(row=>row.outcome==='REJECTED')).toHaveLength(1);
 },60_000);
 it('rejects reused command IDs with a different body or tenant without exposing/replacing the original receipt',async()=>{
  const h=await setup(),applied=await h.store.apply(h.command,h.attempt()),changed={...h.command,period_end:new Date(LICENSE_FIXTURE_NOW+2*86400_000).toISOString()};
  await expect(h.store.apply(changed,h.attempt(changed))).rejects.toMatchObject({code:'ATENDE_LICENSE_RECEIPT_CONFLICT'});
  const foreign={...h.command,license_id:randomUUID(),scope:{...h.command.scope,local_tenant_id:'c04_'+randomUUID().replaceAll('-',''),write_binding_id:randomUUID(),subscription_id:randomUUID(),customer_id:randomUUID(),customer_binding_id:randomUUID()}};
  await h.db.collection('tenants').doc(foreign.scope.local_tenant_id).create({id:foreign.scope.local_tenant_id});
  await h.store.provisionBinding(licenseFixtureBinding(foreign),0,'fixture_operator');
  await expect(h.store.apply(foreign,h.attempt(foreign))).rejects.toMatchObject({code:'ATENDE_LICENSE_RECEIPT_CONFLICT'});
  expect((await h.db.collection('subscriptions').doc(foreign.scope.local_tenant_id).get()).exists).toBe(false);
  expect((await h.rows()).inbox[0].receipt).toEqual(applied.receipt);
 },60_000);
 it('recognizes the exact historical ACK after expiry and rotation only through current permitted credentials',async()=>{
  const h=await setup(),applied=await h.store.apply(h.command,h.attempt());
  await h.store.provisionBinding({...h.binding,scope:{...h.command.scope,binding_generation:2},keyIds:['rotated_key']},1,'fixture_operator');
  h.setNow(LICENSE_FIXTURE_NOW+2*86400_000);
  await expect(h.store.apply(h.command,h.attempt())).rejects.toMatchObject({code:'ATENDE_LICENSE_SCOPE_DENIED'});
  const replay=await h.store.apply(h.command,h.attempt(h.command,'rotated_key'));
  expect(replay.result).toBe('ALREADY_APPLIED');expect(replay.receipt).toEqual(applied.receipt);
  const query={...licenseFixtureReceipt(h.command),scope:{...h.command.scope,binding_generation:2}};
  const receipt=await h.store.receipt(query,licenseFixtureAttempt(query,h.clock(),'rotated_key'));
  expect(receipt.receipt).toEqual(applied.receipt);expect(receipt.scope.binding_generation).toBe(2);expect(receipt.receipt?.scope.binding_generation).toBe(1);
  const drift=await h.db.collection('subscriptions').doc(h.tenant).update({status:'CANCELLED'});expect(drift).toBeDefined();
  expect((await h.store.receipt(query,licenseFixtureAttempt(query,h.clock(),'rotated_key'))).current).toBeNull();
  expect((await h.rows()).inbox).toHaveLength(1);
 },60_000);
 it('requires the current generation for a new grant and exact stable identity during rotation',async()=>{
  const h=await setup();await h.store.provisionBinding({...h.binding,scope:{...h.command.scope,binding_generation:2}},1,'fixture_operator');
  await expect(h.store.apply(h.command,h.attempt())).rejects.toMatchObject({code:'ATENDE_LICENSE_BINDING_CHANGED'});
  const current={...h.command,scope:{...h.command.scope,binding_generation:2}};
  expect((await h.store.apply(current,h.attempt(current))).result).toBe('APPLIED');
  await expect(h.store.provisionBinding({...h.binding,scope:{...h.command.scope,binding_generation:3,write_binding_id:randomUUID()}},2,'fixture_operator')).rejects.toMatchObject({code:'ATENDE_LICENSE_BINDING_CHANGED'});
 },60_000);
 it('revokes at the same generation with an idempotent audit and fences all historical access until a new generation is explicitly provisioned',async()=>{
  const h=await setup(),applied=await h.store.apply(h.command,h.attempt());
  const revoke=await h.store.revokeBinding(h.tenant,1,'fixture_operator');expect(revoke.enabled).toBe(false);expect(revoke.scope.binding_generation).toBe(1);
  expect(await h.store.revokeBinding(h.tenant,1,'fixture_operator')).toEqual(revoke);expect((await h.rows()).bindingAudit).toHaveLength(2);
  await expect(h.store.apply(h.command,h.attempt())).rejects.toMatchObject({code:'ATENDE_LICENSE_SCOPE_DENIED'});
  const query=licenseFixtureReceipt(h.command);
  await expect(h.store.receipt(query,licenseFixtureAttempt(query))).rejects.toMatchObject({code:'ATENDE_LICENSE_SCOPE_DENIED'});
  await h.store.provisionBinding({...h.binding,scope:{...h.command.scope,binding_generation:2}},1,'fixture_operator');
  expect((await h.store.apply(h.command,h.attempt())).receipt).toEqual(applied.receipt);
 },60_000);
 it('serializes a revocation competing with apply and denies every request after the revocation commits',async()=>{
  const h=await setup(),results=await Promise.allSettled([h.store.apply(h.command,h.attempt()),h.store.revokeBinding(h.tenant,1,'fixture_operator')]);
  expect(results[1].status).toBe('fulfilled');
  if(results[0].status==='rejected')expect(results[0].reason).toMatchObject({code:'ATENDE_LICENSE_SCOPE_DENIED'});
  const rows=await h.rows();expect(rows.inbox).toHaveLength(results[0].status==='fulfilled'?1:0);
  await expect(h.store.apply(h.command,h.attempt())).rejects.toMatchObject({code:'ATENDE_LICENSE_SCOPE_DENIED'});
 },60_000);
 it('returns NOT_FOUND as an observation and later admits the exact command once; no empty receipt acts as success',async()=>{
  const h=await setup(),query=licenseFixtureReceipt(h.command),before=await h.store.receipt(query,licenseFixtureAttempt(query));
  expect(before).toMatchObject({result:'NOT_FOUND',receipt:null,current:null});
  expect((await h.rows()).subscription).toBeUndefined();expect((await h.rows()).inbox).toHaveLength(0);
  expect((await h.store.apply(h.command,h.attempt())).result).toBe('APPLIED');
  expect((await h.store.receipt(query,licenseFixtureAttempt(query))).result).toBe('ALREADY_APPLIED');
 },60_000);
 it('does not overwrite or adopt any pre-existing local subscription',async()=>{
  const h=await setup(),local={id:'local_subscription',tenantId:h.tenant,planCode:'PRO',status:'ACTIVE',periodStart:'2020-01-01T00:00:00.000Z',periodEnd:'2099-01-01T00:00:00.000Z',effectiveLimits:{aiActionsPerMonth:3}};
  await h.db.collection('subscriptions').doc(h.tenant).create(local);
  await expect(h.store.apply(h.command,h.attempt())).rejects.toMatchObject({code:'ATENDE_LICENSE_SUBSCRIPTION_EXISTS'});
  const rows=await h.rows();expect(rows.subscription).toEqual(local);expect(rows.state).toBeUndefined();expect(rows.inbox).toHaveLength(0);expect(rows.audit[0].outcome).toBe('REJECTED');
 },60_000);
 it.each(['tenant_missing','tenant_foreign','binding_scope','binding_expired','key_revoked'] as const)('denies current authorization failure %s before any grant',async reason=>{
  const h=await setup();
  if(reason==='tenant_missing')await h.db.collection('tenants').doc(h.tenant).delete();
  if(reason==='tenant_foreign')await h.db.collection('tenants').doc(h.tenant).update({id:'foreign'});
  if(reason==='binding_scope')await h.db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(h.tenant).update({'scope.customer_id':randomUUID()});
  if(reason==='binding_expired')h.setNow(Date.parse(h.binding.expiresAt));
  if(reason==='key_revoked')await h.db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(h.tenant).update({keyIds:['different_key']});
  await expect(h.store.apply(h.command,h.attempt())).rejects.toBeInstanceOf(AtendeLicenseContractError);
  const rows=await h.rows();expect(rows.subscription).toBeUndefined();expect(rows.state).toBeUndefined();expect(rows.inbox).toHaveLength(0);expect(rows.nonces).toHaveLength(0);
 },60_000);
 it('rejects foreign/missing binding uniformly before reading that tenant, subscription, state or inbox',async()=>{
  const h=await setup(),other=await setup(),reads:string[]=[];
  const watched={collection:h.db.collection.bind(h.db),runTransaction:<T>(callback:(tx:Transaction)=>Promise<T>)=>h.db.runTransaction(tx=>callback(new Proxy(tx,{
   get(target,property){
    if(property==='get')return (ref:DocumentReference)=>{reads.push(ref.path);return target.get(ref);};
    if(property==='getAll')return (...refs:DocumentReference[])=>{reads.push(...refs.map(ref=>ref.path));return target.getAll(...refs);};
    const value=Reflect.get(target,property);return typeof value==='function'?value.bind(target):value;
   },
  })))} as unknown as Firestore;
  const store=new FirestoreCommandLicenseStore(()=>watched,h.clock);
  for(const localTenant of [other.tenant,'c04_missing_'+randomUUID().replaceAll('-','')]){
   reads.length=0;
   const foreign={...h.command,scope:{...h.command.scope,local_tenant_id:localTenant}};
   await expect(store.apply(foreign,h.attempt(foreign))).rejects.toMatchObject({code:'ATENDE_LICENSE_SCOPE_DENIED',status:403});
   expect(reads).toEqual([COMMAND_LICENSE_COLLECTIONS.bindings+'/'+localTenant]);
  }
  expect((await other.rows()).audit).toHaveLength(0);expect((await other.rows()).subscription).toBeUndefined();
 },60_000);
 it.each(['catalog_version','catalog_digest','period_future','period_expired','settlement_future','settlement_expired'] as const)('audits and consumes a nonce while rejecting an unproven new grant: %s',async reason=>{
  const h=await setup(),changed:AtendeLicenseApplyCommand=structuredClone(h.command);
  const value=changed as unknown as {plan_binding:{catalog_version:string;catalog_sha256:string};period_start:string;period_end:string;settlement_reference:{observed_at:string;expires_at:string}};
  if(reason==='catalog_version')value.plan_binding.catalog_version='unknown-v2';
  if(reason==='catalog_digest')value.plan_binding.catalog_sha256='0'.repeat(64);
  if(reason==='period_future')value.period_start=new Date(LICENSE_FIXTURE_NOW+1000).toISOString();
  if(reason==='period_expired')value.period_end=new Date(LICENSE_FIXTURE_NOW).toISOString();
  if(reason==='settlement_future'){value.settlement_reference.observed_at=new Date(LICENSE_FIXTURE_NOW+1000).toISOString();value.settlement_reference.expires_at=new Date(LICENSE_FIXTURE_NOW+2000).toISOString();}
  if(reason==='settlement_expired')value.settlement_reference.expires_at=new Date(LICENSE_FIXTURE_NOW).toISOString();
  await expect(h.store.apply(changed,h.attempt(changed))).rejects.toBeInstanceOf(AtendeLicenseContractError);
  const rows=await h.rows();expect(rows.subscription).toBeUndefined();expect(rows.state).toBeUndefined();expect(rows.inbox).toHaveLength(0);expect(rows.nonces).toHaveLength(1);expect(rows.audit[0].outcome).toBe('REJECTED');
 },60_000);
 it('rolls back every staged domain write when the private authority expires before commit',async()=>{
  const h=await setup(),attempt=h.attempt();let calls=0;
  attempt.assertCurrentAuthority=()=>{if(++calls===2)throw new AtendeLicenseContractError('ATENDE_LICENSE_AUTH_DENIED',401);};
  await expect(h.store.apply(h.command,attempt)).rejects.toMatchObject({code:'ATENDE_LICENSE_AUTH_DENIED'});
  const rows=await h.rows();expect(rows.subscription).toBeUndefined();expect(rows.state).toBeUndefined();expect(rows.inbox).toHaveLength(0);expect(rows.nonces).toHaveLength(0);expect(rows.audit).toHaveLength(0);
 },60_000);
 it('never reopens an old operation when its receipt is missing but the revision state survives',async()=>{
  const h=await setup();await h.store.apply(h.command,h.attempt());
  await h.db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).doc(commandLicenseInboxId(h.command.scope,h.command.command_id)).delete();
  const query=licenseFixtureReceipt(h.command);expect((await h.store.receipt(query,licenseFixtureAttempt(query))).result).toBe('NOT_FOUND');
  await expect(h.store.apply(h.command,h.attempt())).rejects.toMatchObject({code:'ATENDE_LICENSE_REVISION_CONFLICT'});
  expect((await h.rows()).state?.revision).toBe(1);expect((await h.rows()).inbox).toHaveLength(0);
 },60_000);
});
