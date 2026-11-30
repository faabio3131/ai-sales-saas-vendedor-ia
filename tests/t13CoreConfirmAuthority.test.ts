import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {Firestore,DocumentData} from 'firebase-admin/firestore';
import {FirestoreEvolutionAttendanceStore,stageEvolutionAttendance} from '../src/channels/evolutionAttendanceStore';
import {attendanceHash,attendanceIds,type AttendanceJob,type AttendanceReply,type AttendanceAuthorization} from '../src/channels/evolutionAttendance';
import {EvolutionCoreDraftAuthority} from '../src/governance/evolutionCoreDraft';
import {foodOrderPreview} from '../src/channels/evolutionFoodOrderPreview';
import {channelDocId} from '../src/channels/whatsappConnections';
import {evolutionInstance} from '../src/channels/evolutionClient';
import {receiptId} from '../src/governance/validation';
import type {Order} from '../src/orders/model';

type Snap={exists:boolean;data():DocumentData|undefined;get(k:string):unknown};
type Ref={path:string;collection(name:string):{doc(id:string):Ref};get():Promise<Snap>};
/** Synthetic, local transaction double. The emulator suite independently tests real contention. */
function database(){
 const rows=new Map<string,DocumentData>();
 const snapshot=(path:string):Snap=>{
  const row=rows.get(path);
  return {exists:row!==undefined,data:()=>row===undefined?undefined:structuredClone(row),get:k=>row?.[k]};
 };
 const ref=(path:string):Ref=>({path,collection:name=>({doc:id=>ref(path+'/'+name+'/'+id)}),get:async()=>snapshot(path)});
 const db={collection:(name:string)=>({doc:(id:string)=>ref(name+'/'+id)}),
  runTransaction:async<T>(callback:(tx:unknown)=>Promise<T>)=>{
   const staged:Array<(next:Map<string,DocumentData>)=>void>=[];
   const tx={
    get:async(r:Ref)=>{if(staged.length)throw Error('read after write');return snapshot(r.path);},
    create:(r:Ref,v:DocumentData)=>staged.push(next=>{if(next.has(r.path))throw Error('create conflict');next.set(r.path,structuredClone(v));}),
    set:(r:Ref,v:DocumentData,opt?:{merge?:boolean})=>staged.push(next=>next.set(r.path,structuredClone(opt?.merge?{...next.get(r.path),...v}:v))),
    update:(r:Ref,v:DocumentData)=>staged.push(next=>{if(!next.has(r.path))throw Error('missing update');next.set(r.path,structuredClone({...next.get(r.path),...v}));}),
   };
   const result=await callback(tx);
   const next=new Map(rows);
   for(const apply of staged)apply(next);
   rows.clear();for(const [k,v] of next)rows.set(k,v);
   return result;
  }};
 return {db:db as unknown as Firestore,rows};
}
const s={tenantId:'unit-core-confirm',unitId:'main'},phone='5511999999999',owner='5511888888888',epoch='123e4567-e89b-42d3-a456-426614174000';
const start=Date.parse('2026-11-29T15:00:00.000Z'),iso=(n:number)=>new Date(n).toISOString();
const env:NodeJS.ProcessEnv={NODE_ENV:'test',EVOLUTION_CORE_AUTONOMY_ENABLED:'true',EVOLUTION_PAIRING_ENABLED:'true',EVOLUTION_INBOUND_ENABLED:'true',EVOLUTION_ATTENDANCE_ENABLED:'true',ATENDEVENDE_PILOT_LIVE_ENABLED:'true',ATENDEVENDE_PILOT_GO_LIVE_APPROVED:'true'};
beforeEach(()=>{
 vi.useFakeTimers({toFake:['Date']});vi.setSystemTime(start);
 vi.stubEnv('T10_FIRESTORE_EMULATOR','true');vi.stubEnv('FIRESTORE_EMULATOR_HOST','127.0.0.1:8089');vi.stubEnv('FIREBASE_PROJECT_ID','demo-atendevende-t10');vi.stubEnv('NODE_ENV','test');
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
async function fixture(delivery=true){
 const {db,rows}=database(),authority=EvolutionCoreDraftAuthority.forEmulator(env),store=new FirestoreEvolutionAttendanceStore(db,authority);
 const key=channelDocId(s.tenantId,s.unitId),at=iso(start-60000),instanceName=evolutionInstance(s.tenantId,s.unitId);
 const profile:AttendanceAuthorization['profile']={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',identity:{assistantName:'Fixture',voiceStyle:'PROFESSIONAL'},capabilityRegistry:{vertical:'FOOD_SERVICE',capabilities:['FOOD_SERVICE','ORDERING','DELIVERY'],operationMode:'NATIVE_OPERATIONS',integrationStatus:'NOT_CONFIGURED'},policy:{timezone:'America/Sao_Paulo',locale:'pt-BR',memoryRetentionDays:90,personalMemoryDefault:'DENY',prohibitUnverifiedClaims:true},facts:[]};
 const catalog:NonNullable<AttendanceAuthorization['foodCatalog']>={...s,version:1,effectiveFrom:at,createdAt:at,createdBy:'owner',currency:'BRL',items:[{id:'meal',name:'Marmita',kind:'ITEM',active:true,priceMinor:2590}],deliveryZones:[{id:'centro',name:'Centro',active:true,feeMinor:600}],promotions:[]};
 const settings:NonNullable<AttendanceAuthorization['foodFulfillment']>={...s,version:1,operationMode:'NATIVE_OPERATIONS',postalRanges:[{zoneId:'centro',fromCep:'01001000',toCep:'01001999'}],prepMinutes:20,deliveryMinutes:15,pickupMinutes:5,activeOperations:0,createdBy:'owner',updatedAt:at};
 const cap={...s,schemaVersion:1,version:1,templateId:'FOOD_SERVICE_STD',templateVersion:1,vertical:'FOOD_SERVICE',state:'ENABLED_INTERNAL',enabledCapabilities:['CORE_AI_ASSIST','CORE_KNOWLEDGE','CORE_CUSTOMERS','FOOD_ORDERING','FOOD_DELIVERY'],pendingCapabilities:[],operationMode:'NATIVE_OPERATIONS',profileVersion:1,createdAt:at,createdBy:'owner',reason:'fixture'};
 const policy={...s,version:1,mode:'AUTONOMOUS_GOVERNED',allowedTools:['ORDER_DRAFT','ORDER_CONFIRM'],maxOrderMinor:10000,maxPaymentMinor:0,updatedBy:'owner',updatedAt:at};
 for(const [name,record] of [['businessProfiles',profile],['unitCommerceCatalogs',catalog],['unitCapabilityAssignments',cap]] as const){
  rows.set(name+'/'+key,{...s,latestVersion:1});rows.set(name+'/'+key+'/versions/1',record);
 }
 rows.set('merchantEvolutionConnections/'+key,{...s,instanceName,status:'CONNECTED',ownerPhone:owner,sessionEpoch:epoch,sessionStartedAt:at,leaseUntil:0,outboundLeaseId:'',outboundLeaseUntil:0});
 rows.set('evolutionPhoneReservations/'+attendanceHash(owner),{...s,instanceName,ownerPhone:owner});
 rows.set('governanceUnitPolicies/'+key,policy);
 rows.set('subscriptions/'+s.tenantId,{tenantId:s.tenantId,status:'ACTIVE',planCode:'PREMIUM',periodStart:at,periodEnd:iso(start+86400000)});
 rows.set('unitFulfillmentSettings/'+key,settings);
 const auth:AttendanceAuthorization={profile,capabilityVersion:1,foodCatalog:catalog,foodFulfillment:settings};
 const inbound=async(externalMessageId:string,text:string)=>{
  const e={externalMessageId,sender:phone,text,occurredAt:iso(Date.now())};
  await db.runTransaction(tx=>stageEvolutionAttendance(db,tx,s,e,Date.now(),epoch));
  const j=rows.get('evolutionInboundInbox/'+attendanceIds(s,e).id) as AttendanceJob;
  const claimed=await store.claim(j,'claim_'+externalMessageId,Date.now());
  if(!claimed)throw Error('fixture claim rejected');
  return claimed;
 };
 const draftText=delivery?'quero 2 Marmita para entrega em Rua Teste 123 CEP 01001000':'quero 2 Marmita para retirada';
 const original=await inbound('draft_in',draftText),preview=foodOrderPreview(draftText,catalog,profile,settings)!;
 const draftReply:AttendanceReply={text:preview.text,source:'APPROVED_CATALOG',profileVersion:1,catalogVersion:1,...(preview.fulfillmentVersion===undefined?{}:{fulfillmentVersion:preview.fulfillmentVersion})};
 const reserved=await store.reserve(original,draftReply,auth,Date.now());
 if(typeof reserved==='string')throw Error('fixture draft failed: '+reserved);
 const orderId='order_'+attendanceHash('core-draft',original.id),orderPath='orders/'+orderId;
 const order=rows.get(orderPath) as Order;
 expect(order.status).toBe('DRAFT');expect(order.version).toBe(1);
 vi.setSystemTime(start+2000);await store.finish(original,'SENT',Date.now(),'draft_sent');
 vi.setSystemTime(start+4000);
 const job=await inbound('confirm_in','CONFIRMO PEDIDO '+orderId+' TOTAL '+order.totalMinor+' CENTAVOS');
 const proposal:AttendanceReply={source:'CORE_CONFIRM',text:'',profileVersion:1,catalogVersion:1};
 const confirmReceipt='governanceToolReceipts/'+receiptId(s,'core_confirm_'+job.id);
 const paths={order:orderPath,conv:'conversations/'+job.conversationId,inbox:'evolutionInboundInbox/'+job.id,binding:'merchantEvolutionConnections/'+key,
  original:'evolutionInboundInbox/'+original.id,out:'evolutionAttendanceOutbox/'+original.id,draftReceipt:'governanceToolReceipts/'+receiptId(s,'core_draft_'+original.id),
  outbound:'messages/evo_'+attendanceHash(s.tenantId,s.unitId,'out','draft_sent'),message:'messages/'+job.messageId,
  profile:'businessProfiles/'+key+'/versions/1',catalog:'unitCommerceCatalogs/'+key+'/versions/1',cap:'unitCapabilityAssignments/'+key+'/versions/1',
  profilePointer:'businessProfiles/'+key,catalogPointer:'unitCommerceCatalogs/'+key,capPointer:'unitCapabilityAssignments/'+key,
  policy:'governanceUnitPolicies/'+key,sub:'subscriptions/'+s.tenantId,settings:'unitFulfillmentSettings/'+key,
  pref:'evolutionContactPreferences/'+attendanceHash(s.tenantId,s.unitId,phone),customer:'customers/'+job.customerId,
  claim:'evolutionPhoneReservations/'+attendanceHash(owner),confirmReceipt,confirmOut:'evolutionAttendanceOutbox/'+job.id};
 const mutate=(p:keyof typeof paths,field:string,value:unknown)=>rows.set(paths[p],{...rows.get(paths[p]),[field]:value});
 const stage=()=>db.runTransaction(tx=>authority.stageConfirm(db,tx,job,proposal,auth,Date.now()));
 return {rows,db,authority,store,original,job,order,auth,proposal,paths,mutate,stage};
}
describe('ORDER_CONFIRM — private authority, canonical source and transactional rejection',()=>{
 it.each([true,false])('atomically confirms a sent draft and verifies the exact response (delivery=%s)',async delivery=>{
  const f=await fixture(delivery);
  const result=await f.store.reserve(f.job,f.proposal,f.auth,Date.now());
  if(typeof result==='string')throw Error('confirmation was not reserved: '+result);
  const order=f.rows.get(f.paths.order),receipt=f.rows.get(f.paths.confirmReceipt),out=f.rows.get(f.paths.confirmOut);
  expect(order).toMatchObject({status:'CONFIRMED',version:2,totalMinor:f.order.totalMinor,paymentState:'NOT_REQUESTED',productionState:'NOT_DISPATCHED',deliveryState:'NOT_STARTED'});
  expect(receipt).toMatchObject({tool:'ORDER_CONFIRM',actorKind:'SERVICE',status:'COMPLETED',sourceEventId:f.job.id,result:{orderId:f.order.id,version:2,totalMinor:f.order.totalMinor}});
  expect(out).toMatchObject({status:'RESERVED',text:result.text,coreConfirm:{orderId:f.order.id,draftEventId:f.original.id,orderVersion:2}});
  expect(result.text).toContain('confirmado');
  await f.authority.verifyConfirmSend(f.db,f.job,out?.coreConfirm,result.text,Date.now());
  expect(await f.store.reserve(f.job,f.proposal,f.auth,Date.now())).toBe('STALE');
  await f.store.finish(f.job,'SENT',Date.now(),'confirm_sent');
  expect(f.rows.get(f.paths.confirmOut)?.status).toBe('SENT');
  expect([...f.rows.keys()].some(k=>k.startsWith('orderPayments/')||k.startsWith('productionOperations/'))).toBe(false);
 });
 const cases:Array<[keyof Awaited<ReturnType<typeof fixture>>['paths'],string,unknown]>=[
  ['order','tenantId','foreign'],['order','unitId','foreign'],['order','id','foreign'],['order','version',2],['order','status','CANCELLED'],['order','customerId','foreign'],['order','createdBy','human'],['order','currency','USD'],['order','totalMinor',1],['order','paymentState','PENDING'],['order','productionState','QUEUED'],['order','deliveryState','PICKED_UP'],
  ['policy','allowedTools',['ORDER_DRAFT']],['policy','mode','COPILOT'],['policy','maxOrderMinor',1],['sub','planCode','BASIC'],
  ['conv','id','foreign'],['conv','tenantId','foreign'],['conv','customerId','foreign'],['conv','handlingMode','HUMAN'],['conv','status','CLOSED'],['conv','lastInboundMessageId','foreign'],['conv','lastInboundAt','2020-01-01'],['conv','coreDraftOrderId','foreign'],['conv','coreDraftEventId',undefined],['conv','coreDraftEventId','x'],
  ['inbox','provider','META'],['inbox','unitId','foreign'],['inbox','state','RECEIVED'],['inbox','claimId','foreign'],['inbox','leaseUntil',0],['inbox','text','sim'],['inbox','messageId','foreign'],['inbox','conversationId','foreign'],['inbox','customerId','foreign'],['inbox','sender','5511777777777'],['inbox','sessionEpoch','wrong'],
  ['binding','unitId','foreign'],['binding','status','DISCONNECTED'],['binding','instanceName','foreign'],['binding','sessionEpoch','wrong'],['binding','sessionStartedAt',iso(start+10000)],['binding','leaseUntil',start+100000],['binding','outboundLeaseId','busy'],
  ['original','tenantId','foreign'],['original','provider','META'],['original','id','foreign'],['original','state','UNKNOWN'],['original','customerId','foreign'],['original','conversationId','foreign'],['original','sender','5511777777777'],['original','instanceName','foreign'],['original','sessionEpoch','wrong'],['original','occurredAt',iso(start-120000)],
  ['out','unitId','foreign'],['out','jobId','foreign'],['out','claimId','foreign'],['out','conversationId','foreign'],['out','customerId','foreign'],['out','recipient','foreign'],['out','status','UNKNOWN'],['out','source','GREETING'],['out','sessionEpoch','wrong'],['out','text','forged'],['out','payloadHash','forged'],['out','externalMessageId','invalid id'],['out','updatedAt','bad-date'],['out','coreDraft',undefined],
  ['draftReceipt','tenantId','foreign'],['draftReceipt','id','foreign'],['draftReceipt','actorId','human'],['draftReceipt','actorKind','HUMAN'],['draftReceipt','servicePrincipal','foreign'],['draftReceipt','sourceEventId','foreign'],['draftReceipt','sessionEpoch','wrong'],['draftReceipt','tool','ORDER_CONFIRM'],['draftReceipt','status','REVIEW_REQUIRED'],['draftReceipt','idempotencyKey','foreign'],['draftReceipt','policyVersion',2],['draftReceipt','result',{}],['draftReceipt','createdAt','bad-date'],['draftReceipt','requestHash','forged'],
  ['outbound','id','foreign'],['outbound','tenantId','foreign'],['outbound','customerId','foreign'],['outbound','conversationId','foreign'],['outbound','senderType','CUSTOMER'],['outbound','direction','INBOUND'],['outbound','type','IMAGE'],['outbound','externalMessageId','foreign'],['outbound','idempotencyKey','foreign'],['outbound','occurredAt','bad-date'],['outbound','text','forged'],
  ['profilePointer','latestVersion',2],['catalogPointer','latestVersion',2],['capPointer','latestVersion',2],['profile','expiresAt',iso(start)],['catalog','expiresAt',iso(start)],['cap','state','PENDING'],['cap','enabledCapabilities',[]],['settings','version',2],['settings','operationMode','INTEGRATED_OPERATIONS'],['pref','preference','OPT_OUT'],['pref','commercialRiskSignals',['FINANCIAL_DISPUTE']],['claim','ownerPhone','foreign'],
 ];
 it.each(cases)('denies mismatched %s.%s before any write',async(path,field,value)=>{
  const f=await fixture();f.mutate(path,field,value);
  const before=structuredClone([...f.rows.entries()]);
  await expect(f.stage()).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  expect([...f.rows.entries()]).toEqual(before);
  expect(f.rows.has(f.paths.confirmReceipt)).toBe(false);expect(f.rows.has(f.paths.confirmOut)).toBe(false);
 });
 it('fails closed with no authority, and does not send the empty candidate',async()=>{
  const f=await fixture();
  await expect(new FirestoreEvolutionAttendanceStore(f.db).reserve(f.job,f.proposal,f.auth,Date.now())).rejects.toMatchObject({code:'EVOLUTION_ATTENDANCE_STORE_CONFLICT'});
  expect(f.rows.get(f.paths.order)?.status).toBe('DRAFT');expect(f.rows.has(f.paths.confirmOut)).toBe(false);
 });
 it('rejects a mutated confirmation message through the shared T03 proof inside the transaction',async()=>{
  const f=await fixture();f.mutate('message','text','sim');
  await expect(f.stage()).rejects.toMatchObject({code:'ORDER_EVOLUTION_EVIDENCE_UNVERIFIED'});
  expect(f.rows.get(f.paths.order)?.status).toBe('DRAFT');expect(f.rows.has(f.paths.confirmReceipt)).toBe(false);
 });
 it.each([['policy','version',2],['confirmReceipt','status','REVIEW_REQUIRED'],['conv','handlingMode','HUMAN'],['binding','sessionEpoch','foreign'],['pref','preference','OPT_OUT']] as const)('revalidates %s.%s before sending the committed confirmation',async(path,field,value)=>{
  const f=await fixture(),result=await f.store.reserve(f.job,f.proposal,f.auth,Date.now());
  if(typeof result==='string')throw Error('confirmation not reserved');
  const meta=f.rows.get(f.paths.confirmOut)?.coreConfirm;f.mutate(path,field,value);
  await expect(f.authority.verifyConfirmSend(f.db,f.job,meta,result.text,Date.now())).rejects.toMatchObject({code:'AUTONOMY_CORE_AUTHORITY_CHANGED'});
  expect(f.rows.get(f.paths.order)?.status).toBe('CONFIRMED');
  expect(f.rows.get(f.paths.confirmOut)?.status).toBe('RESERVED');
 });
});
