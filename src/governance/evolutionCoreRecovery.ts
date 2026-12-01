import {FieldPath,type Firestore,type DocumentSnapshot} from 'firebase-admin/firestore';
import type {Opportunity,Lead} from '../leads/model';
import {FUNNEL_STAGES} from '../leads/model';
import type {RecoveryCandidate} from '../recovery/model';
import {detectRecoverySignal,buildRecoveryAction} from '../recovery/service';
import {recoveryCandidatesFor,recoveryActionsFor,stageRecoveryPreparation} from '../recovery/firestoreRepository';
import {attendanceHash,contactCommand,validSessionEpoch,type AttendanceJob} from '../channels/evolutionAttendance';
import {recoveryConsentCommand,type EvolutionRecoveryConsent} from '../channels/evolutionRecoveryConsent';
import {verifiedEvolutionReceipt} from '../channels/evolutionMemoryEvidence';
import {channelDocId,evolutionReconciliationPending} from '../channels/whatsappConnections';
import {evolutionInstance} from '../channels/evolutionClient';
import {inVerifiedSession} from '../channels/evolutionPairing';
import {evolutionCustomerPhone} from '../orders/evolutionEvidence';
import {evolutionCommercialRiskSignals} from './evolutionTrust';
import {pilotLiveFeatureEnabled} from '../operations/pilotFlags';
import {planAllows} from '../retail/plan';
import type {Subscription} from '../plans/model';
import type {BusinessProfileRevision} from '../business/model';
import type {CapabilityAssignment} from '../capabilities/model';
import {capabilityTemplate} from '../capabilities/catalog';
import type {AutonomyPolicy,ToolReceipt} from './model';
import {ID,receiptId,validateToolRequest,hashRequest} from './validation';
import type {Order} from '../orders/model';

type Scope={tenantId:string;unitId:string;customerId:string};
type Outcome='PREPARED'|'SKIPPED'|'REVIEW';
const scoped=(row:{tenantId:string;unitId:string}|undefined,s:Scope)=>!!row&&row.tenantId===s.tenantId&&row.unitId===s.unitId;
function enabled(env:NodeJS.ProcessEnv){
 return ['EVOLUTION_CORE_AUTONOMY_ENABLED','EVOLUTION_PAIRING_ENABLED','EVOLUTION_INBOUND_ENABLED','EVOLUTION_ATTENDANCE_ENABLED',
  'ATENDEVENDE_PILOT_LIVE_ENABLED','ATENDEVENDE_PILOT_GO_LIVE_APPROVED'].every(k=>env[k]==='true');
}
function safePrincipal(principal:string){
 return /^service:[a-z][a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test('service:'+principal);
}
function resolveScope(opp:Opportunity,customer:FirebaseFirestore.DocumentData|undefined):Scope|null{
 if(!/^[A-Za-z0-9_-]{1,100}$/.test(opp.tenantId)||!/^evo_[a-f0-9]{64}$/.test(opp.customerId)||
  !customer||customer.id!==opp.customerId||customer.tenantId!==opp.tenantId||customer.status!=='ACTIVE'||
  typeof customer.phone!=='string'||!Array.isArray(customer.externalIdentities))return null;
 const units=new Set<string>();
 for(const x of customer.externalIdentities){
  if(!x||typeof x!=='object'||x.source!=='evolution'||typeof x.value!=='string')continue;
  const m=/^([A-Za-z0-9_-]{1,96}):([1-9][0-9]{9,14})$/.exec(x.value);
  if(m&&m[2]===customer.phone&&opp.customerId==='evo_'+attendanceHash(opp.tenantId,m[1],m[2]))units.add(m[1]);
 }
 if(units.size!==1)return null;
 const s={tenantId:opp.tenantId,unitId:[...units][0],customerId:opp.customerId};
 try{evolutionCustomerPhone(s,customer);channelDocId(s.tenantId,s.unitId);}catch{return null;}
 return s;
}
function pointer(row:DocumentSnapshot,s:Scope){
 const v=row.get('latestVersion');
 return row.get('tenantId')===s.tenantId&&row.get('unitId')===s.unitId&&Number.isSafeInteger(v)&&v>0?Number(v):0;
}
function policyAllowed(p:AutonomyPolicy|undefined,s:Scope){
 return !!p&&scoped(p,s)&&p.mode==='AUTONOMOUS_GOVERNED'&&Number.isSafeInteger(p.version)&&p.version>0&&
  Array.isArray(p.allowedTools)&&p.allowedTools.includes('RECOVERY_PREPARE');
}
function currentConsent(raw:unknown,epoch:string):raw is EvolutionRecoveryConsent{
 if(!raw||typeof raw!=='object')return false;
 const c=raw as EvolutionRecoveryConsent;
 return c.preference==='OPT_IN'&&c.source==='AUTHENTICATED_EVOLUTION_INBOUND'&&c.sessionEpoch===epoch&&
  typeof c.eventId==='string'&&/^[a-f0-9]{64}$/.test(c.eventId)&&typeof c.occurredAt==='string'&&Number.isFinite(Date.parse(c.occurredAt));
}
function exactInbound(row:DocumentSnapshot,j:AttendanceJob,s:Scope,phone:string,instance:string,start:unknown,now:number){
 return j.sender===phone&&j.instanceName===instance&&j.conversationId==='evo_'+attendanceHash(s.tenantId,s.unitId,s.customerId)&&
  ['SENT','SUPPRESSED'].includes(j.state)&&inVerifiedSession(j.occurredAt,start)&&Date.parse(j.occurredAt)<=now&&Date.parse(j.receivedAt)<=now&&
  row.get('id')===j.messageId&&row.get('tenantId')===s.tenantId&&row.get('customerId')===s.customerId&&row.get('conversationId')===j.conversationId&&
  row.get('externalMessageId')===j.id&&row.get('direction')==='INBOUND'&&row.get('senderType')==='CUSTOMER'&&row.get('type')==='TEXT'&&
  row.get('text')===j.text&&row.get('occurredAt')===j.occurredAt;
}
function safeSignal(opp:Opportunity,now:Date){
 // Reuse the existing detector. Never copy arbitrary CRM instructions,
 // financial promises, or raw free-text reasons into a machine action.
 const signal=detectRecoverySignal({...opp,nextAction:undefined,lostReason:undefined},now);if(!signal)return null;
 const strategy=signal.reason==='LOST_OPPORTUNITY'?'Reabrir contato de forma contextual e validar se a necessidade ainda existe.':
  signal.reason==='RECOVERY_STAGE'?'Retomar a negociação a partir do último contexto comercial conhecido.':
  'Retomar contato e confirmar a próxima ação comercial.';
 const evidence=signal.evidence.filter(x=>x.startsWith('stage:')||x.startsWith('nextActionAt:'));
 return {reason:signal.reason,evidence,strategy};
}
/** Private T07 worker: detect/prepare against the canonical opportunity and
 * immutable inbound consent proof. No model output, sender, payment or order
 * mutation is accepted. The transaction closes the candidate/action/receipt
 * together, or none. Historical actions are never reissued by this worker. */
export async function prepareCoreRecovery(db:Firestore,opportunityId:string,principal:string,env:NodeJS.ProcessEnv,now:number):Promise<Outcome>{
 if(!enabled(env)||!safePrincipal(principal)||!ID.test(opportunityId)||!Number.isFinite(now))return 'SKIPPED';
 return db.runTransaction(async tx=>{
  const at=new Date(now).toISOString(),ref=(c:string,id:string)=>db.collection(c).doc(id);
  const opp=(await tx.get(ref('opportunities',opportunityId))).data() as Opportunity|undefined;
  if(!opp||opp.id!==opportunityId||!FUNNEL_STAGES.includes(opp.stage)||opp.currency!=='BRL'||
   !Number.isFinite(Date.parse(opp.updatedAt))||Date.parse(opp.updatedAt)>now||!ID.test(opp.leadId??'')||!/^evo_[a-f0-9]{64}$/.test(opp.customerId))return 'SKIPPED';
  const signal=safeSignal(opp,new Date(now));if(!signal)return 'SKIPPED';
  const [customerRow,leadRow]=await Promise.all([tx.get(ref('customers',opp.customerId)),tx.get(ref('leads',opp.leadId!))]);
  const customer=customerRow.data(),s=resolveScope(opp,customer),lead=leadRow.data() as Lead|undefined;
  if(!s||!lead||lead.id!==opp.leadId||lead.tenantId!==s.tenantId||lead.customerId!==s.customerId||!FUNNEL_STAGES.includes(lead.stage)||lead.stage==='FECHADO'||
   !pilotLiveFeatureEnabled('WHATSAPP_OUTBOUND',s.tenantId,s.unitId,env))return 'SKIPPED';
  const phone=customer!.phone as string,key=channelDocId(s.tenantId,s.unitId),conversationId='evo_'+attendanceHash(s.tenantId,s.unitId,s.customerId);
  if(lead.conversationId!==conversationId)return 'SKIPPED';
  const [conv,binding,meta,pref,policyRow,subscription,pr,cr]=await Promise.all([
   tx.get(ref('conversations',conversationId)),tx.get(ref('merchantEvolutionConnections',key)),tx.get(ref('merchantWhatsAppConnections',key)),
   tx.get(ref('evolutionContactPreferences',attendanceHash(s.tenantId,s.unitId,phone))),tx.get(ref('governanceUnitPolicies',key)),tx.get(ref('subscriptions',s.tenantId)),
   tx.get(ref('businessProfiles',key)),tx.get(ref('unitCapabilityAssignments',key))]);
  const epoch=binding.get('sessionEpoch'),start=binding.get('sessionStartedAt'),instance=evolutionInstance(s.tenantId,s.unitId);
  const policy=policyRow.data() as AutonomyPolicy|undefined,consent=pref.get('recoveryConsent');
  if(!policyAllowed(policy,s)||!planAllows(subscription.data() as Subscription|undefined,s.tenantId,now,'AUTONOMOUS_SALES'))return 'SKIPPED';
  if(conv.get('id')!==conversationId||conv.get('tenantId')!==s.tenantId||conv.get('customerId')!==s.customerId||
   conv.get('channel')!=='WHATSAPP'||conv.get('externalConversationId')!==conversationId||conv.get('status')!=='OPEN'||conv.get('handlingMode')!=='AI'||
   !scoped(binding.data() as AttendanceJob|undefined,s)||binding.get('status')!=='CONNECTED'||binding.get('instanceName')!==instance||
   !validSessionEpoch(epoch)||evolutionReconciliationPending(binding.get('reconciliationRequired'))||!(binding.get('leaseUntil')<=now)||
   !!binding.get('outboundLeaseId')||meta.get('status')==='ACTIVE'||!scoped(pref.data() as AttendanceJob|undefined,s)||pref.get('recipient')!==phone||
   pref.get('preference')==='OPT_OUT'||!currentConsent(consent,epoch))return 'SKIPPED';
  const profileVersion=pointer(pr,s),capVersion=pointer(cr,s);
  if(!profileVersion||!capVersion)return 'SKIPPED';
  const [profileRow,capRow,proofRow]=await Promise.all([
   tx.get(ref('businessProfiles',key).collection('versions').doc(String(profileVersion))),tx.get(ref('unitCapabilityAssignments',key).collection('versions').doc(String(capVersion))),
   tx.get(ref('evolutionInboundInbox',consent.eventId))]);
  const profile=profileRow.data() as BusinessProfileRevision|undefined,cap=capRow.data() as CapabilityAssignment|undefined;
  const template=cap&&capabilityTemplate(cap.templateId),required=['CORE_CUSTOMERS','CORE_KNOWLEDGE','CORE_AI_ASSIST'] as const;
  if(!profile||!scoped(profile,s)||profile.version!==profileVersion||!Number.isFinite(Date.parse(profile.effectiveFrom))||profile.effectiveFrom>at||
   profile.expiresAt&&(!Number.isFinite(Date.parse(profile.expiresAt))||profile.expiresAt<=at)||profile.policy.prohibitUnverifiedClaims!==true||
   !cap||!scoped(cap,s)||cap.schemaVersion!==1||cap.version!==capVersion||cap.profileVersion!==profile.version||cap.templateVersion!==1||
   !template||template.vertical!==profile.capabilityRegistry.vertical||cap.vertical!==template.vertical||
   cap.operationMode!==profile.capabilityRegistry.operationMode||cap.state!=='ENABLED_INTERNAL'||!Array.isArray(cap.enabledCapabilities)||
   !required.every(x=>template.capabilities.includes(x)&&cap.enabledCapabilities.includes(x)))return 'SKIPPED';
  const proof=verifiedEvolutionReceipt(proofRow.data(),s,epoch);
  if(!proof||proof.id!==consent.eventId||proof.occurredAt!==consent.occurredAt||recoveryConsentCommand(proof.text)!=='OPT_IN'||contactCommand(proof.text)==='OPT_OUT')return 'REVIEW';
  const lastId=conv.get('lastInboundMessageId');
  if(typeof lastId!=='string'||!/^evo_[a-f0-9]{64}$/.test(lastId))return 'REVIEW';
  const [proofMessage,lastMessage]=await Promise.all([tx.get(ref('messages',proof.messageId)),tx.get(ref('messages',lastId))]);
  const lastEvent=lastMessage.get('externalMessageId');
  if(typeof lastEvent!=='string'||!/^[a-f0-9]{64}$/.test(lastEvent))return 'REVIEW';
  const last=verifiedEvolutionReceipt((await tx.get(ref('evolutionInboundInbox',lastEvent))).data(),s,epoch);
  if(!last||last.id!==lastEvent||last.messageId!==lastId||last.occurredAt!==conv.get('lastInboundAt')||
   Date.parse(last.occurredAt)<Date.parse(proof.occurredAt)||!exactInbound(proofMessage,proof,s,phone,instance,start,now)||
   !exactInbound(lastMessage,last,s,phone,instance,start,now)|| (await evolutionCommercialRiskSignals(db,s,tx)).length)return 'REVIEW';
  // Do not prepare a recovery for an order already confirmed, paid, in
  // production or in financial uncertainty, even if CRM still says lost.
  const orderId=conv.get('coreDraftOrderId');
  if(orderId!==undefined){
   if(typeof orderId!=='string'||!/^order_[a-f0-9]{64}$/.test(orderId))return 'REVIEW';
   const order=(await tx.get(ref('orders',orderId))).data() as Order|undefined;
   if(!order||order.id!==orderId||!scoped(order,s)||order.customerId!==s.customerId||
    order.status!=='DRAFT'||order.paymentState!=='NOT_REQUESTED'||order.productionState!=='NOT_DISPATCHED')return 'SKIPPED';
  }
  const rows=await recoveryCandidatesFor(db,tx,s.tenantId,opp.id);
  if(rows.some(c=>c.customerId!==s.customerId||c.leadId!==opp.leadId))return 'REVIEW';
  // A completed/dismissed or already prepared candidate is never reopened
  // autonomously. A stale/manual candidate may be reviewed by its owner.
  if(rows.length>1)return 'REVIEW';
  const prior=rows[0];
  if(prior&&prior.status!=='OPEN')return 'SKIPPED';
  if(prior&&prior.reason!==signal.reason)return 'REVIEW';
  const candidate:RecoveryCandidate=prior??{id:'rc_'+attendanceHash('recovery',s.tenantId,opp.id),tenantId:s.tenantId,customerId:s.customerId,
   opportunityId:opp.id,leadId:opp.leadId,...signal,status:'OPEN',createdAt:at,updatedAt:at,detectedAt:at};
  if(!ID.test(candidate.id))return 'REVIEW';
  if((await recoveryActionsFor(db,tx,candidate)).length)return 'SKIPPED';
  const actionId='ra_'+attendanceHash('recovery-action',s.tenantId,candidate.id);
  const command=validateToolRequest({tool:'RECOVERY_PREPARE',idempotencyKey:'core_recovery_'+attendanceHash(s.tenantId,candidate.id),payload:{candidateId:candidate.id}});
  const unit={tenantId:s.tenantId,unitId:s.unitId},id=receiptId(unit,command.idempotencyKey);
  const target=ref('governanceToolReceipts',id);
  if((await tx.get(target)).exists||(await tx.get(ref('recoveryActions',actionId))).exists||
   (!prior&&(await tx.get(ref('recoveryCandidates',candidate.id))).exists))return 'REVIEW';
  // The preparation itself is autonomous. Actual commercial contact still
  // requires a separate approved sending workflow; this module has none.
  const action=buildRecoveryAction({...candidate,strategy:signal.strategy},actionId,'T07_SERVICE_RECOVERY_PREPARED_ONLY',true,at);
  const receipt:ToolReceipt={...unit,id,tool:'RECOVERY_PREPARE',actorKind:'SERVICE',actorId:'service:'+principal,servicePrincipal:principal,
   sourceEventId:proof.id,sessionEpoch:epoch,policyVersion:policy!.version,idempotencyKey:command.idempotencyKey,requestHash:hashRequest(unit,command),
   status:'COMPLETED',createdAt:at,updatedAt:at,result:{candidateId:candidate.id,recoveryActionId:action.id,opportunityId:opp.id,
    status:action.status,consentEventId:proof.id,capabilityVersion:capVersion,profileVersion,outboundSent:false}};
  await stageRecoveryPreparation(db,tx,candidate,action,!prior,s.unitId,now);
  tx.create(target,receipt);
  return 'PREPARED';
 });
}

/** Bounded, resumable scan. Only canonical records enter the write transaction.
 * Noneligible records cannot starve later opportunities; no network dispatch. */
export async function runCoreRecovery(db:Firestore,principal:string,env:NodeJS.ProcessEnv,now:number,limit=10){
 const result={scanned:0,prepared:0,skipped:0,review:0,failed:0};
 if(!enabled(env)||!safePrincipal(principal)||!Number.isFinite(now))return result;
 const cursor=db.collection('governanceRecoveryCursors').doc('commercial_'+attendanceHash(principal));
 const prior=(await cursor.get()).get('afterId');
 const size=Number.isSafeInteger(limit)?Math.max(1,Math.min(25,limit)):10;
 const base=db.collection('opportunities').orderBy(FieldPath.documentId()).limit(size);
 // Cursor is a Firestore document ID, not a tool payload ID. Advance even past
 // old or malformed opportunity IDs; those rows still fail the execution gate.
 const page=await (typeof prior==='string'&&prior.length>0&&Buffer.byteLength(prior,'utf8')<=1500&&!prior.includes('/')?base.startAfter(prior):base).get();
 for(const row of page.docs){
  result.scanned++;
  try{const state=await prepareCoreRecovery(db,row.id,principal,env,now);
   if(state==='PREPARED')result.prepared++;else if(state==='REVIEW')result.review++;else result.skipped++;
  }catch{result.failed++;}
 }
 await db.runTransaction(async tx=>{
  const latest=await tx.get(cursor);
  if(latest.get('afterId')!==prior)return;
  if(page.docs.length)tx.set(cursor,{afterId:page.docs[page.docs.length-1].id,updatedAt:new Date(now).toISOString()});
  else tx.set(cursor,{afterId:'',updatedAt:new Date(now).toISOString()});
 });
 return result;
}
