import {describe,it,expect} from 'vitest';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {getFirestore,Timestamp} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreCommandReadNonceStore,FirestoreCommandReadRepository} from '../src/command/firestore';
import {CommandReadService} from '../src/command/readModel';
import {COMMAND_READ_SCHEMA,type CommandReadBinding} from '../src/command/contracts';

const enabled=process.env.T10_FIRESTORE_EMULATOR==='true';
if(enabled&&(process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.NODE_ENV!=='test'))throw Error('Unsafe emulator configuration');
const asOf='2026-11-30T12:00:00.000Z',now=Date.parse(asOf),start='2026-11-23T12:00:00.000Z';
async function setup(){
 const db=getFirestore(ensureFirebaseAdminApp()),a='command_a_'+randomUUID().replaceAll('-',''),b='command_b_'+randomUUID().replaceAll('-','');
 const subscription=(tenantId:string,status='ACTIVE')=>({id:'sub_'+tenantId,tenantId,planCode:'PRO',status,periodStart:'2026-11-01T00:00:00.000Z',periodEnd:'2026-12-01T00:00:00.000Z',updatedAt:'2026-11-20T00:00:00.000Z',secret:'DO_NOT_EXPORT_SUBSCRIPTION_SECRET'});
 await db.collection('tenants').doc(a).set({id:a,name:'Private company alpha',email:'private-alpha@example.invalid',status:'ACTIVE'});
 await db.collection('tenants').doc(b).set({id:b,name:'Private company beta',email:'private-beta@example.invalid',status:'ACTIVE'});
 await db.collection('subscriptions').doc(a).set(subscription(a));await db.collection('subscriptions').doc(b).set(subscription(b,'PAST_DUE'));
 const repository=new FirestoreCommandReadRepository(()=>db),service=new CommandReadService(repository,()=>now);
 const binding=(ids:readonly string[],domain:'commercial'|'usage'='commercial'):CommandReadBinding=>({keyId:`test_key_${domain}`,commandTenantId:'fm_test',commandProductId:'product_test',commandSourceId:`source_test_${domain}`,localTenantIds:ids,secretFile:`/unused-${domain}`,enabled:true,expiresAt:'2026-12-01T00:00:00.000Z',kinds:['health',domain]});
 const event=async(tenantId:string,extra:Record<string,unknown>={})=>db.collection('cognitiveUsageEvents').doc('command_event_'+randomUUID()).create({tenantId,requestId:'private_request',capability:'FAST_CHAT',provider:'gemini',model:'gemini-test',outcome:'SUCCESS',occurredAt:'2026-11-30T11:00:00.000Z',inputTokens:10,outputTokens:4,cost:{status:'UNKNOWN'},privatePrompt:'DO_NOT_EXPORT_PROMPT',...extra});
 return {db,a,b,repository,service,binding,event};
}

describe.skipIf(!enabled)('Command C08 isolated Firestore boundary',()=>{
 it('reads proven local tenants independently and leaves business records untouched',async()=>{
  const h=await setup(),beforeA=(await h.db.collection('subscriptions').doc(h.a).get()).data(),beforeB=(await h.db.collection('subscriptions').doc(h.b).get()).data();
  await h.db.collection('customers').doc('private_'+h.a).create({tenantId:h.a,email:'consumer@example.invalid',name:'Consumer private'});
  await h.db.collection('payments').doc('private_'+h.a).create({tenantId:h.a,amountMinor:999999,status:'CONFIRMED'});
  const first=await h.service.read(h.binding([h.a]),{schema_version:COMMAND_READ_SCHEMA,kind:'commercial'}),second=await h.service.read(h.binding([h.b]),{schema_version:COMMAND_READ_SCHEMA,kind:'commercial'});
  expect(first.data).toMatchObject({customers:[{external_id:h.a}],summary:{local_tenant_count:1,active_subscription_count:1},billing_transactions:[],product_accounts:[],trials:[]});
  expect(second.data).toMatchObject({customers:[{external_id:h.b}],summary:{local_tenant_count:1,active_subscription_count:0,inactive_subscription_count:1}});
  const text=JSON.stringify(first);for(const value of [h.b,'consumer@example.invalid','Private company alpha','private-alpha@example.invalid','DO_NOT_EXPORT_SUBSCRIPTION_SECRET','999999'])expect(text).not.toContain(value);
  expect((await h.db.collection('subscriptions').doc(h.a).get()).data()).toEqual(beforeA);expect((await h.db.collection('subscriptions').doc(h.b).get()).data()).toEqual(beforeB);
  await h.db.collection('subscriptions').doc(h.a).delete();
  expect((await h.service.read(h.binding([h.a]),{schema_version:COMMAND_READ_SCHEMA,kind:'commercial'})).data).toMatchObject({summary:{local_tenant_count:1,missing_subscription_count:1},entitlements:[{reason:'MISSING_SUBSCRIPTION',active:false}]});
 },60000);
 it('never invents a tenant from configuration or from an orphan subscription',async()=>{
  const h=await setup();await h.db.collection('tenants').doc(h.a).delete();
  await expect(h.repository.subscriptions([h.a,h.b])).rejects.toMatchObject({code:'COMMAND_READ_TENANT_UNAVAILABLE'});
  await expect(h.repository.usage([h.a],start,asOf,5000)).rejects.toMatchObject({code:'COMMAND_READ_TENANT_UNAVAILABLE'});
  await h.db.collection('tenants').doc(h.a).set({id:h.b,tenantId:h.a});
  await expect(h.repository.subscriptions([h.a])).rejects.toMatchObject({code:'COMMAND_READ_TENANT_UNAVAILABLE'});
  await h.db.collection('tenants').doc(h.a).set({id:h.a,tenantId:h.b});
  await expect(h.repository.subscriptions([h.a])).rejects.toMatchObject({code:'COMMAND_READ_TENANT_UNAVAILABLE'});
  await h.db.collection('tenants').doc(h.a).set({id:h.a});await h.db.collection('subscriptions').doc(h.a).update({tenantId:h.b});
  await expect(h.service.read(h.binding([h.a]),{schema_version:COMMAND_READ_SCHEMA,kind:'commercial'})).rejects.toMatchObject({code:'COMMAND_READ_SOURCE_INVALID'});
 },60000);
 it('counts only the allowlisted complete usage window with missing measurements and global capacity enforced',async()=>{
  const h=await setup();await h.event(h.a);await h.event(h.a,{inputTokens:null,outputTokens:null,cost:null});await h.event(h.a,{occurredAt:'2026-11-22T00:00:00.000Z'});await h.event(h.b,{inputTokens:900});
  const read=await h.service.read(h.binding([h.a],'usage'),{schema_version:COMMAND_READ_SCHEMA,kind:'usage',window_days:7});
  expect(read.data).toMatchObject({metering:'RECORDED_EVENTS_ONLY',quota_enforcement:'NOT_INTEGRATED',totals:{event_count:2,input_tokens_known:10,input_tokens_missing_events:1,unknown_cost_events:2}});
  expect(JSON.stringify(read)).not.toContain('DO_NOT_EXPORT_PROMPT');expect(JSON.stringify(read)).not.toContain(h.a);expect(JSON.stringify(read)).not.toContain(h.b);
  await expect(h.repository.usage([h.a,h.b],start,asOf,1)).rejects.toMatchObject({code:'COMMAND_READ_CAPACITY_EXCEEDED'});
  await h.event(h.a,{outputTokens:-1});await expect(h.service.read(h.binding([h.a],'usage'),{schema_version:COMMAND_READ_SCHEMA,kind:'usage'})).rejects.toMatchObject({code:'COMMAND_READ_SOURCE_INVALID'});
 },60000);
 it('reads quota only for explicitly authorized local tenants and represents inactive limits as null',async()=>{
  const h=await setup(),binding=h.binding([h.a,h.b],'usage');
  const request={schema_version:COMMAND_READ_SCHEMA,kind:'quota'} as const;
  await expect(h.service.read(binding,request)).rejects.toMatchObject({code:'COMMAND_READ_SCOPE_DENIED'});
  const authorized={...binding,kinds:['health','usage','quota'] as const};
  const read=await h.service.read(authorized,request);
  expect(read.data).toMatchObject({schema_version:'atendevendeia.fmcc.quota.v1',period_key:'2026-11',tenants:[{tenantId:h.a,active:true,metrics:[{metric:'aiActions',used:0,limit:10000,remaining:10000,thresholds:[],blocked:false},{metric:'followUps',used:0,limit:3000,remaining:3000,thresholds:[],blocked:false},{metric:'recoveryActions',used:0,limit:1000,remaining:1000,thresholds:[],blocked:false}]},{tenantId:h.b,active:false,metrics:['aiActions','followUps','recoveryActions'].map(metric=>({metric,used:0,limit:null,remaining:null,thresholds:[],blocked:true}))}]});
  await h.db.collection('tenants').doc(h.b).delete();await expect(h.service.read(authorized,request)).rejects.toThrow();
 },60000);
 it('claims one nonce durably across instances and denies an expired record without relying on TTL cleanup',async()=>{
  const h=await setup(),binding=createHash('sha256').update(h.a).digest('hex'),nonce=randomBytes(16).toString('hex');
  const stores=Array.from({length:6},()=>new FirestoreCommandReadNonceStore(()=>h.db));
  const claimed=await Promise.all(stores.map(store=>store.claim(binding,nonce,now,now+330000)));
  expect(claimed.filter(Boolean)).toHaveLength(1);
  const rows=await h.db.collection('commandReadNonces').where('bindingId','==',binding).get();expect(rows.size).toBe(1);
  expect(rows.docs[0].get('expiresAt').toMillis()).toBe(now+330000);
  await rows.docs[0].ref.update({expiresAt:Timestamp.fromMillis(now-1000)});
  expect(await stores[0].claim(binding,nonce,now+600000,now+930000)).toBe(false);
  const other=createHash('sha256').update(h.b).digest('hex');expect(await stores[0].claim(other,nonce,now,now+330000)).toBe(true);
 },60000);
});
