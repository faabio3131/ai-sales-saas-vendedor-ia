import {HORIZONTAL_READ_LIMITS,HorizontalReadBudget,readBoundedPages,mapReadBatches} from './horizontalReadBudget';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {getFirestore,type Transaction,type QueryDocumentSnapshot} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {ApplicationError} from '../infrastructure/errors';
import {requireBusinessScope,normalizedQuestion} from '../business/service';
import type {BusinessProfileRevision} from '../business/model';
import type {CapabilityAssignment} from '../capabilities/model';
import type {TenantContext} from '../types/contracts';
import {hasInjectionMarkers} from '../ai/cognitiveContext';
import {requireFinanceAdmin} from './service';
import {readCommercialUnit,isCommercialBinding,sameCommercialBinding} from './commercialUnit';
import {readCanonicalFoodSources} from './firestoreRepository';
import {readReconciliationInTransaction} from './reconciliationInventory';
import {readSectorHistories,reconstructSectorEvidence} from './sectorEvidence';
import {reconstructFoodFacts,reconstructQuoteFacts,sectorLedgerFact,projectHorizontal} from './horizontalLedger';
import {resolveWindow,localDateOf} from './calendar';
import {recognizePeriod} from './questions';
import type {FinancePeriod,FinanceUnitSettings} from './model';
import type {Quote,QuoteItem} from '../quotes/model';
import type {Payment} from '../payments/model';
import type {LedgerFact,HorizontalDomain,HorizontalReport,HorizontalMetric,HorizontalAnswer} from './horizontalModel';

type Scope={tenantId:string;unitId:string};
const hash=(...v:string[])=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const iso=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const scoped=(r:{tenantId:string;unitId?:string},s:Scope)=>r.tenantId===s.tenantId&&r.unitId===s.unitId;
const MAX_RECORDS=HORIZONTAL_READ_LIMITS.sourceRows,MAX_VERSIONS=HORIZONTAL_READ_LIMITS.versions;
function fail(code:string,category:'VALIDATION'|'CONFLICT'='CONFLICT'):never{
 throw new ApplicationError({category,code,message:'Horizontal financial report unavailable; verify source coverage and authorization.'});
}
function money(v:unknown):v is number{return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;}
function assertQuoteChain(s:Scope,q:Quote,rows:Quote[],items:QuoteItem[]){
 if(!scoped(q,s)||!isCommercialBinding(q.unitBinding)||!iso(q.createdAt)||!iso(q.updatedAt)||
  !money(q.totalMinor)||!money(q.subtotalMinor)||!money(q.discountMinor)||q.totalMinor!==q.subtotalMinor-q.discountMinor||
  q.currency!=='BRL'||q.version!==3||q.status!=='ACCEPTED'||rows.length!==3||!isDeepStrictEqual(rows[2],q)||
  !iso(q.sentAt)||!iso(q.acceptedAt)||q.createdAt>q.sentAt||q.sentAt>q.acceptedAt||q.acceptedAt!==q.updatedAt)
   fail('HORIZONTAL_QUOTE_HISTORY_INVALID');
 const states=['DRAFT','SENT','ACCEPTED'];
 for(let i=0;i<rows.length;i++){
  const v=rows[i];
  if(!scoped(v,s)||v.version!==i+1||v.status!==states[i]||
   !sameCommercialBinding(v.unitBinding,q.unitBinding)||
   !['id','customerId','opportunityId','currency','subtotalMinor','discountMinor','totalMinor','createdAt','validUntil'].every(k=>v[k as keyof Quote]===q[k as keyof Quote])||
   v.updatedAt!==[q.createdAt,q.sentAt,q.acceptedAt][i]||i===0&&v.sentAt!==undefined||i<2&&v.acceptedAt!==undefined||
   i>0&&v.sentAt!==q.sentAt||i===2&&v.acceptedAt!==q.acceptedAt)
    fail('HORIZONTAL_QUOTE_HISTORY_INVALID');
 }
 let total=0;const seen=new Set<string>();
 for(const i of items){
  if(!scoped(i,s)||i.quoteId!==q.id||seen.has(i.id)||!i.id||!money(i.quantity)||i.quantity<1||
   !money(i.unitPriceMinor)||!money(i.totalMinor)||i.totalMinor!==i.quantity*i.unitPriceMinor||
   !['PRODUCT','SERVICE'].includes(i.itemType)||!(i.itemType==='PRODUCT'?i.productId:i.serviceId))
    fail('HORIZONTAL_QUOTE_ITEMS_INVALID');
  total+=i.totalMinor;if(!money(total))fail('HORIZONTAL_AMOUNT_OVERFLOW');seen.add(i.id);
 }
 if(!items.length||items.length>100||total!==q.subtotalMinor)fail('HORIZONTAL_QUOTE_ITEMS_INVALID');
}
export class HorizontalFinanceService{
 constructor(private readonly clock:()=>Date=()=>new Date()){}
 async report(ctx:TenantContext,unitId:string,input:{period?:unknown;anchor?:unknown}={}):Promise<HorizontalReport>{
  requireFinanceAdmin(ctx);const s=requireBusinessScope(ctx,unitId);
  const period=input.period??'day';
  if(typeof period!=='string'||!['day','week','month'].includes(period)||input.anchor!==undefined&&typeof input.anchor!=='string')
   fail('FINANCE_PERIOD_INVALID','VALIDATION');
  const db=getFirestore(ensureFirebaseAdminApp()),now=this.clock(),key=hash(s.tenantId,s.unitId);
  return db.runTransaction(async tx=>{
   // Includes live membership, plan, profile and capability checks in the
   // same read snapshot as all evidence; no new role or write authority.
   const binding=await readCommercialUnit(db,tx,ctx,unitId,'PAYMENTS',now);
   const [pr,ar,prefs]=await Promise.all([
    tx.get(db.collection('businessProfiles').doc(key).collection('versions').doc(String(binding.profileVersion))),
    tx.get(db.collection('unitCapabilityAssignments').doc(key).collection('versions').doc(String(binding.assignmentVersion))),
    tx.get(db.collection('financeUnitSettings').doc(key))
   ]);
   const profile=pr.data() as BusinessProfileRevision|undefined,assignment=ar.data() as CapabilityAssignment|undefined;
   const settings=prefs.data() as FinanceUnitSettings|undefined;
   if(!profile||!assignment||!scoped(profile,s)||!scoped(assignment,s)||profile.version!==binding.profileVersion||assignment.version!==binding.assignmentVersion)
    fail('HORIZONTAL_PROFILE_CHANGED');
   if(settings&&(!scoped(settings,s)||!Number.isSafeInteger(settings.version)||settings.version<1||
    !Number.isInteger(settings.weekStartsOn)||settings.weekStartsOn<0||settings.weekStartsOn>6))fail('FINANCE_SETTINGS_INTEGRITY');
   const window=resolveWindow({period:period as FinancePeriod,anchor:input.anchor as string|undefined,timezone:profile.policy.timezone,weekStartsOn:settings?.weekStartsOn??1,now});
   const enabled:HorizontalDomain[]=['QUOTE_PAYMENT'];
   if(assignment.enabledCapabilities.includes('FOOD_FINANCE')&&profile.capabilityRegistry.capabilities.includes('ORDERING')&&profile.capabilityRegistry.capabilities.includes('FOOD_SERVICE'))enabled.push('ORDER_PAYMENT');
   if(assignment.enabledCapabilities.includes('RETAIL_CHECKOUT'))enabled.push('RETAIL');
   if(assignment.enabledCapabilities.includes('SCHEDULING'))enabled.push('BOOKING_DEPOSIT');
   const readBudget=new HorizontalReadBudget();
   const inventory=await readReconciliationInTransaction(db,tx,ctx,readBudget);
   const review:HorizontalDomain[]=[],facts:LedgerFact[]=[];
   let foodReference:ReturnType<typeof reconstructFoodFacts>['reference']|undefined;
   // No partial read after a failed source read. Infrastructure and malformed
   // histories fail the entire request; well-formed unresolved states are
   // surfaced by the inventory/projection as REVIEW_REQUIRED.
   if(enabled.includes('ORDER_PAYMENT')){
    const food=await readCanonicalFoodSources(db,tx,s.tenantId,s.unitId,readBudget);
    const result=reconstructFoodFacts(s,food,window);facts.push(...result.facts);foodReference=result.reference;
   }
   if(enabled.includes('RETAIL')||enabled.includes('BOOKING_DEPOSIT')){
    const {retail,bookings,payments}=await readSectorHistories(db,tx,s,readBudget);
    const result=reconstructSectorEvidence(s,enabled.includes('RETAIL')?retail:[],enabled.includes('BOOKING_DEPOSIT')?bookings:[],payments);
    for(const item of result.review)review.push(item.source);
    const dates=new Map<string,string>();
    for(const h of retail)if(h.current.confirmedAt)dates.set('RETAIL:'+h.current.id,h.current.confirmedAt);
    for(const h of bookings)dates.set('BOOKING_DEPOSIT:'+h.current.id,h.current.createdAt);
    for(const f of result.facts)facts.push(sectorLedgerFact(s,f,dates.get(f.source+':'+f.sourceId)??''));
   }
   // Read the full unit quote history and fiscal transaction events; no
   // legacy unit inference and no amount from the current status alone.
   const paymentRows=await readBoundedPages(tx,db.collection('payments').where('tenantId','==',s.tenantId).where('unitId','==',s.unitId),MAX_RECORDS,readBudget);
   const allFiscal=await readBoundedPages(tx,db.collection('fiscalPaymentEvents').where('tenantId','==',s.tenantId),HORIZONTAL_READ_LIMITS.fiscalEvents,readBudget);
   const fiscal=new Map<string,Record<string,unknown>[]>();
   for(const doc of allFiscal.docs){
    const row=doc.data();
    if(row.unitId!==s.unitId)continue;
    if(row.tenantId!==s.tenantId||row.id!==doc.id||typeof row.paymentId!=='string')fail('HORIZONTAL_QUOTE_EVENT_INVALID');
    const events=fiscal.get(row.paymentId)??[];events.push(row);fiscal.set(row.paymentId,events);
   }
   let budget=MAX_VERSIONS;
   async function chain<T extends {version?:number}>(t:Transaction,doc:QueryDocumentSnapshot,current:T){
    if(!Number.isSafeInteger(current.version)||current.version!<1||current.version!>budget)fail('HORIZONTAL_HISTORY_LIMIT_OR_VERSION');
    budget-=current.version!;
    const rows=await readBoundedPages(t,doc.ref.collection('versions'),current.version!,readBudget,HORIZONTAL_READ_LIMITS.pageSize,'HORIZONTAL_HISTORY_VERSION_INVALID');
    if(rows.size!==current.version||rows.docs.some(d=>d.id!==String(d.get('version'))))fail('HORIZONTAL_HISTORY_VERSION_INVALID');
    return rows.docs.map(d=>d.data() as T).sort((a,b)=>a.version!-b.version!);
   }
   const reconstructed=await mapReadBatches(paymentRows.docs,async doc=>{
    const p=doc.data() as Payment;
    if(!scoped(p,s)||p.id!==doc.id||!p.quoteId||p.quoteId.includes('/'))fail('HORIZONTAL_SCOPE_MISMATCH');
    readBudget.beforeRead();const qdoc=await tx.get(db.collection('quotes').doc(p.quoteId)),q=qdoc.data() as Quote|undefined;readBudget.afterRead(1);
    if(!qdoc.exists||!q||q.id!==qdoc.id||!scoped(q,s))fail('HORIZONTAL_QUOTE_HISTORY_INVALID');
    const pv=await chain(tx,doc,p),qv=await chain(tx,qdoc as QueryDocumentSnapshot,q);
    const items=await readBoundedPages(tx,db.collection('quoteItems').where('tenantId','==',s.tenantId).where('quoteId','==',q.id),100,readBudget,HORIZONTAL_READ_LIMITS.pageSize,'HORIZONTAL_QUOTE_ITEMS_INVALID');
    const itemRows=items.docs.map(d=>{const i=d.data() as QuoteItem;if(i.id!==d.id)fail('HORIZONTAL_QUOTE_ITEMS_INVALID');return i;});
    assertQuoteChain(s,q,qv,itemRows);
    return {id:p.id,facts:reconstructQuoteFacts(s,{quote:q,payment:{current:p,versions:pv},fiscalEvents:fiscal.get(p.id)??[]})};
   });
   for(const row of reconstructed){facts.push(...row.facts);fiscal.delete(row.id);}
   if(fiscal.size)review.push('QUOTE_PAYMENT');
   readBudget.checkpoint();
   return projectHorizontal({scope:s,window,profileVersion:profile.version,vertical:binding.vertical,mode:binding.operationMode,
    enabled,inventory,facts,review,foodReference});
  },{readOnly:true});
 }
}
function metricOf(text:string):HorizontalMetric{
 // Allowlisted intent only: no model call, no data sent to any LLM.
 if(/\b(lucro|margem|saldo|imposto|tributo|despesa|senha|token|credencial|cpf|cvv|outra empresa|outro tenant|vendas|vendi|faturamento|a receber)\b/.test(text))
  return fail('FINANCE_METRIC_NOT_AVAILABLE','VALIDATION');
 const found:HorizontalMetric[]=[];
 if(/taxa|tarifa/.test(text))found.push('processingFees');
 if(/estorno|reembolso/.test(text)&&!/apos estorno|descontad[oa]s? os estornos/.test(text))found.push('refunds');
 if(/manual|dinheiro registrado/.test(text))found.push('manualReceipts');
 if(/\bpsp\b|provedor|pagamento(s)? verificad/.test(text))found.push('pspReceipts');
 if(/recebi liquido|liquido recebido|recebimento(s)? liquido|quanto recebi|quanto entrou|total recebido|apos estorno/.test(text)&&found.length===0)found.push('netReceipts');
 if(found.length!==1)return fail('FINANCE_QUESTION_UNSUPPORTED','VALIDATION');
 return found[0];
}
export function horizontalMetricValue(report:HorizontalReport,metric:HorizontalMetric):number|null{
 if(metric==='processingFees'||!report.totals)return null;
 return report.totals[metric==='pspReceipts'?'pspReceiptsMinor':metric==='manualReceipts'?'manualReceiptsMinor':metric==='refunds'?'refundsMinor':'netReceiptsMinor'];
}
export async function askHorizontal(service:Pick<HorizontalFinanceService,'report'>,ctx:TenantContext,unitId:string,payload:unknown):Promise<HorizontalAnswer>{
 requireFinanceAdmin(ctx);
 if(!payload||typeof payload!=='object'||Array.isArray(payload)||Object.keys(payload).some(k=>!['question','period'].includes(k)))
  fail('FINANCE_QUESTION_INVALID','VALIDATION');
 const p=payload as {question?:unknown;period?:unknown};
 if(typeof p.question!=='string'||p.question.trim().length<4||p.question.length>260||hasInjectionMarkers(p.question))fail('FINANCE_QUESTION_INVALID','VALIDATION');
 const period=p.period??'day';
 if(typeof period!=='string'||!['day','week','month'].includes(period))fail('FINANCE_PERIOD_INVALID','VALIDATION');
 const text=normalizedQuestion(p.question),metric=metricOf(text);
 const bootstrap=await service.report(ctx,unitId,{period:period as FinancePeriod});
 const today=localDateOf(bootstrap.window.asOf,bootstrap.window.timezone),requested=recognizePeriod(text,today,period as FinancePeriod);
 const report=requested.period===bootstrap.window.period&&(!requested.anchor||requested.anchor===today)?bootstrap:await service.report(ctx,unitId,requested);
 return {metric,question:p.question,valueMinor:horizontalMetricValue(report,metric),report};
}
