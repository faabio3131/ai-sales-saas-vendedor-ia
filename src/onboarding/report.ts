import {createHash} from 'node:crypto';
import {getFirestore,type Transaction,type QueryDocumentSnapshot} from 'firebase-admin/firestore';
import {isDeepStrictEqual} from 'node:util';
import {capabilityTemplate,capabilityManifest} from '../capabilities/catalog';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import type {TenantContext} from '../types/contracts';
import {requireBusinessAdmin,requireBusinessScope} from '../business/service';
import {resolveWindow} from '../finance/calendar';
import type {FinancePeriod} from '../finance/model';
import type {RetailOrder} from '../retail/model';
import type {Booking} from '../scheduling/model';
import type {Order} from '../orders/model';
import type {BusinessProfileRevision} from '../business/model';
import type {CapabilityAssignment} from '../capabilities/model';
import type {Subscription} from '../plans/model';
import {activePlan} from '../retail/plan';
import {object,reject} from '../scheduling/rules';
const key=(t:string,u:string)=>createHash('sha256').update(JSON.stringify([t,u])).digest('hex');
/** Financial aggregates never treat corrupt money or integer overflow as zero. */
function addMoney(total:number,value:number):number{
 if(!Number.isSafeInteger(total)||!Number.isSafeInteger(value)||value<0||
    !Number.isSafeInteger(total+value))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 return total+value;
}
export function summarize(orders:Order[],retail:RetailOrder[],bookings:Booking[]){
 for(const o of orders)if(!Number.isSafeInteger(o.totalMinor)||o.totalMinor<0)
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 for(const o of retail)if(!Number.isSafeInteger(o.totalMinor)||o.totalMinor<0||
   (o.status==='COMPLETED'&&o.acceptedTotalMinor!==undefined&&o.acceptedTotalMinor!==o.totalMinor))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 for(const b of bookings)if(b.pack&&(!Number.isSafeInteger(b.pack.priceMinor)||b.pack.priceMinor<0))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 return {
  food:{orders:orders.length,confirmed:orders.filter(o=>o.status==='CONFIRMED').length,
   cancelled:orders.filter(o=>o.status==='CANCELLED').length,
   confirmedOrderValueMinor:orders.filter(o=>o.status==='CONFIRMED').reduce((a,o)=>addMoney(a,o.totalMinor),0)},
  retail:{orders:retail.length,carts:retail.filter(o=>o.status==='CART').length,
   completed:retail.filter(o=>o.status==='COMPLETED').length,cancelled:retail.filter(o=>o.status==='CANCELLED').length,
   completedValueMinor:retail.filter(o=>o.status==='COMPLETED').reduce((a,o)=>addMoney(a,o.totalMinor),0),
   verifiedCompletedMinor:retail.filter(o=>o.status==='COMPLETED'&&o.payment.state==='VERIFIED').reduce((a,o)=>addMoney(a,o.totalMinor),0),
   manuallyRecordedCompletedMinor:retail.filter(o=>o.status==='COMPLETED'&&o.payment.state==='MANUAL_RECORDED').reduce((a,o)=>addMoney(a,o.totalMinor),0),
   reviewRequired:retail.filter(o=>o.payment.state==='REVIEW_REQUIRED').length},
  services:{appointments:bookings.length,confirmed:bookings.filter(b=>b.status==='CONFIRMED').length,
   completed:bookings.filter(b=>b.status==='COMPLETED').length,noShows:bookings.filter(b=>b.status==='NO_SHOW').length,
   cancelled:bookings.filter(b=>b.status==='CANCELLED').length,
   completedPricedValueMinor:bookings.filter(b=>b.status==='COMPLETED'&&b.pack).reduce((a,b)=>addMoney(a,b.pack!.priceMinor),0),
   completedWithoutPrice:bookings.filter(b=>b.status==='COMPLETED'&&!b.pack).length},
 };
}
export type MultiSectorMetrics=ReturnType<typeof summarize>;
const validTime=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const nonempty=(v:unknown)=>typeof v==='string'&&v.trim().length>0;
function recordIntegrity(tenantId:string,unitId:string,doc:QueryDocumentSnapshot){
 const row=doc.data();
 if(row.id!==doc.id||row.tenantId!==tenantId||row.unitId!==unitId||
  !Number.isSafeInteger(row.version)||row.version<1||!validTime(row.createdAt)||!validTime(row.updatedAt)||row.updatedAt<row.createdAt)
  return reject('REPORT_SCOPE_CORRUPT','INTERNAL');
 return row;
}
/** T12 remains a current-state cohort. Verify the exact immutable version of
 * each current source before labeling it a commercial/settlement fact. */
async function verifyCurrentVersions(tx:Transaction,docs:QueryDocumentSnapshot[],tenantId:string,unitId:string){
 for(let i=0;i<docs.length;i+=100){
  const batch=docs.slice(i,i+100);
  const rows=batch.map(doc=>recordIntegrity(tenantId,unitId,doc));
  const proofs=await tx.getAll(...batch.map((doc,n)=>doc.ref.collection('versions').doc(String(rows[n].version))));
  if(proofs.some((p,n)=>!p.exists||!isDeepStrictEqual(p.data(),rows[n])))return reject('REPORT_SOURCE_VERSION_MISMATCH','CONFLICT');
 }
}
function retailEvidence(o:RetailOrder){
 if(o.currency!=='BRL'||!['CART','CONFIRMED','COMPLETED','CANCELLED'].includes(o.status)||
  !o.payment||!['UNPAID','CREATING','PENDING','VERIFIED','MANUAL_RECORDED','REVIEW_REQUIRED','REFUNDED'].includes(o.payment.state))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 if(o.status==='COMPLETED'&&(!validTime(o.completedAt)||!validTime(o.confirmedAt)||o.completedAt<o.confirmedAt||
  o.acceptedTotalMinor!==o.totalMinor||!nonempty(o.acceptanceRef)))return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 if(o.payment.state==='VERIFIED'&&(!nonempty(o.payment.provider)||o.payment.provider==='OFFLINE'||!nonempty(o.payment.providerPaymentId)||
  !nonempty(o.payment.referenceId)||!validTime(o.payment.verifiedAt)||o.payment.method!=='PIX'))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
 if(o.payment.state==='MANUAL_RECORDED'&&(!['CASH','CARD','PIX_MANUAL'].includes(String(o.payment.method))||
  !nonempty(o.payment.recordedBy)||!nonempty(o.payment.evidenceRef)))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
}
function bookingIntegrity(b:Booking){
 if(!['HELD','CONFIRMED','CANCELLED','EXPIRED','COMPLETED','NO_SHOW'].includes(b.status)||
  !Number.isSafeInteger(b.startMs)||!Number.isSafeInteger(b.endMs)||b.startMs>=b.endMs||
  !b.deposit||b.deposit.currency!=='BRL'||!Number.isSafeInteger(b.deposit.amountMinor)||b.deposit.amountMinor<0||
  !['NOT_REQUIRED','UNPAID','CREATING','PENDING','CONFIRMED','FAILED','REVIEW_REQUIRED','REFUNDED'].includes(b.deposit.status))
  return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
}
export async function multisectorReport(ctx:TenantContext,u:string,raw:unknown){
 requireBusinessAdmin(ctx);const s=requireBusinessScope(ctx,u),a=object(raw,['period','anchor']);
 const period=a.period??'month';
 if(typeof period!=='string'||!['day','week','month'].includes(period)||a.anchor!==undefined&&typeof a.anchor!=='string')return reject('REPORT_PERIOD_INVALID');
 const db=getFirestore(ensureFirebaseAdminApp()),k=key(s.tenantId,s.unitId);
 return db.runTransaction(async tx=>{
  const now=new Date(),p=db.collection('businessProfiles').doc(k),assignment=db.collection('unitCapabilityAssignments').doc(k);
  const [pointer,ap,sub]=await Promise.all([tx.get(p),tx.get(assignment),tx.get(db.collection('subscriptions').doc(s.tenantId))]);
  const plan=activePlan(sub.data() as Subscription|undefined,s.tenantId,now.valueOf());
  if(!pointer.exists||pointer.get('tenantId')!==s.tenantId||pointer.get('unitId')!==s.unitId)return reject('REPORT_PROFILE_REQUIRED','CONFLICT');
  const profile=(await tx.get(p.collection('versions').where('effectiveFrom','<=',now.toISOString()).orderBy('effectiveFrom','desc').limit(1))).docs[0]?.data() as BusinessProfileRevision|undefined;
  if(!profile||profile.tenantId!==s.tenantId||profile.unitId!==s.unitId||profile.expiresAt&&profile.expiresAt<=now.toISOString())return reject('REPORT_PROFILE_REQUIRED','CONFLICT');
  const grant=ap.exists?(await tx.get(assignment.collection('versions').doc(String(ap.get('latestVersion'))))).data() as CapabilityAssignment|undefined:undefined;
  const template=grant&&capabilityTemplate(grant.templateId);
  // Report metadata must not advertise a foreign/stale capability assignment.
  const valid=grant&&ap.get('tenantId')===s.tenantId&&ap.get('unitId')===s.unitId&&
   Number.isSafeInteger(grant.version)&&grant.version>0&&grant.version===ap.get('latestVersion')&&grant.schemaVersion===1&&grant.templateVersion===1&&
   grant.tenantId===s.tenantId&&grant.unitId===s.unitId&&grant.vertical===profile.capabilityRegistry.vertical&&grant.operationMode===profile.capabilityRegistry.operationMode&&grant.state==='ENABLED_INTERNAL'&&
   !!template&&template.vertical===grant.vertical&&Array.isArray(grant.enabledCapabilities)&&grant.enabledCapabilities.every(c=>template.capabilities.includes(c)&&capabilityManifest(c)?.maturity==='READY_INTERNAL');
  const retailRoot=db.collection('retailUnits').doc(k),scheduleRoot=db.collection('schedulingUnits').doc(k);
  const [retailFence,scheduleFence]=await Promise.all([tx.get(retailRoot),tx.get(scheduleRoot)]);
  for(const fence of [retailFence,scheduleFence])if(fence.exists&&(fence.get('tenantId')!==s.tenantId||fence.get('unitId')!==s.unitId))return reject('REPORT_SCOPE_CORRUPT','INTERNAL');
  const window=resolveWindow({period:period as FinancePeriod,anchor:a.anchor as string|undefined,timezone:profile.policy.timezone,weekStartsOn:1,now});
  const [food,retail,bookings]=await Promise.all([
   tx.get(db.collection('orders').where('tenantId','==',s.tenantId).where('unitId','==',s.unitId).where('createdAt','>=',window.startInclusive).where('createdAt','<',window.endExclusive).limit(1001)),
   tx.get(retailRoot.collection('orders').where('createdAt','>=',window.startInclusive).where('createdAt','<',window.endExclusive).limit(1001)),
   tx.get(scheduleRoot.collection('bookings').where('startMs','>=',Date.parse(window.startInclusive)).where('startMs','<',Date.parse(window.endExclusive)).limit(1001))
  ]);
  if([food,retail,bookings].some(x=>x.size>1000))return reject('REPORT_CAPACITY_SELECT_SHORTER_PERIOD','CONFLICT');
  if(!retail.empty&&!retailFence.exists||!bookings.empty&&!scheduleFence.exists)return reject('REPORT_SCOPE_CORRUPT','INTERNAL');
  const foods=food.docs.map(d=>recordIntegrity(s.tenantId,s.unitId,d) as Order),
   retailers=retail.docs.map(d=>recordIntegrity(s.tenantId,s.unitId,d) as RetailOrder),
   appointments=bookings.docs.map(d=>recordIntegrity(s.tenantId,s.unitId,d) as Booking);
  for(const o of foods)if(o.currency!=='BRL'||!['DRAFT','CONFIRMED','CANCELLED'].includes(o.status))return reject('REPORT_FINANCIAL_INTEGRITY','CONFLICT');
  retailers.forEach(retailEvidence);appointments.forEach(bookingIntegrity);
  await verifyCurrentVersions(tx,retail.docs,s.tenantId,s.unitId);
  await verifyCurrentVersions(tx,bookings.docs,s.tenantId,s.unitId);
  return {...s,window,vertical:profile.capabilityRegistry.vertical,profileVersion:profile.version,
   source:'CANONICAL_CURRENT_STATE_COHORT' as const,commercialGoLiveAuthorized:false as const,
   plan:plan?{code:plan.code,features:[...plan.features]}:null,
   capabilities:valid?grant!.enabledCapabilities:[],mode:profile.capabilityRegistry.operationMode,
   metrics:summarize(foods,retailers,appointments),
   coverage:'Orders created and appointments scheduled in the selected period; current states, not historical cash flow. No external PDV/agenda data included.'};
 },{readOnly:true});
}
