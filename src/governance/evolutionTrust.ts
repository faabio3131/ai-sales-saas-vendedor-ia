import type {Firestore,Transaction} from 'firebase-admin/firestore';
import type {Order} from '../orders/model';
import {evolutionCustomerPhone,isEvolutionCustomer,requireEvolutionConfirmation} from '../orders/evolutionEvidence';
import {attendanceHash,validSessionEpoch} from '../channels/evolutionAttendance';
import {verifiedEvolutionReceipt} from '../channels/evolutionMemoryEvidence';
import {channelDocId,evolutionReconciliationPending} from '../channels/whatsappConnections';
import {EVOLUTION_RISK_UNKNOWN,validEvolutionRisks,mergeEvolutionRisks} from './risk';

/** A read-only check of the same canonical proof used in the T03 write CAS.
 * No signed Meta receipt is fabricated. Historical confirmations must still
 * match the exact persisted order and current verified Evolution session. */
export async function verifyEvolutionCommercialConfirmation(db:Firestore,order:Order,ref:string):Promise<boolean>{
 if(!isEvolutionCustomer(order.customerId)||!['DRAFT','CONFIRMED'].includes(order.status)||!Number.isSafeInteger(order.totalMinor)||order.totalMinor<=0)return false;
 const confirmed=order.status==='CONFIRMED';
 if(confirmed&&(order.customerConfirmation?.evidenceRef!==ref||order.customerConfirmation?.totalMinor!==order.totalMinor||!Number.isFinite(Date.parse(order.customerConfirmation.at))))return false;
 try{
  await db.runTransaction(async tx=>{
   const canonical=(await tx.get(db.collection('orders').doc(order.id))).data() as Order|undefined;
   if(!canonical||canonical.tenantId!==order.tenantId||canonical.unitId!==order.unitId||canonical.customerId!==order.customerId||
     canonical.version!==order.version||canonical.status!==order.status||canonical.totalMinor!==order.totalMinor||
     canonical.customerConfirmation?.evidenceRef!==order.customerConfirmation?.evidenceRef)
    throw Object.assign(Error('stale proof'),{code:'ORDER_EVOLUTION_EVIDENCE_UNVERIFIED'});
   const before=confirmed?{...canonical,status:'DRAFT' as const,updatedAt:canonical.createdAt}:canonical;
   const next:Order=confirmed?canonical:{...canonical,status:'CONFIRMED',customerConfirmation:{kind:'CUSTOMER_MESSAGE',evidenceRef:ref,totalMinor:canonical.totalMinor,at:new Date().toISOString(),verifiedBy:'read-only-proof-check'}};
   await requireEvolutionConfirmation(tx,db,before,next);
  });
  return true;
 }catch(e){
  if((e as {code?:string})?.code==='ORDER_EVOLUTION_EVIDENCE_UNVERIFIED')return false;
  throw e;
 }
}
/** Current authenticated ingress, not the model or a generic CRM message,
 * is the risk authority. Unknown pre-migration history stays blocked. */
export async function evolutionCommercialRiskSignals(db:Firestore,order:Pick<Order,'tenantId'|'unitId'|'customerId'>,tx?:Transaction):Promise<string[]>{
 const blocked=[EVOLUTION_RISK_UNKNOWN],scope=channelDocId(order.tenantId,order.unitId);
 const get=(collection:string,id:string)=>{const ref=db.collection(collection).doc(id);return tx?tx.get(ref):ref.get();};
 const [customer,binding,meta]=await Promise.all([get('customers',order.customerId),get('merchantEvolutionConnections',scope),get('merchantWhatsAppConnections',scope)]);
 let phone:string;
 try{phone=evolutionCustomerPhone(order,customer.data());}catch{return blocked;}
 const epoch=binding.get('sessionEpoch'),owner=binding.get('ownerPhone');
 if(binding.get('tenantId')!==order.tenantId||binding.get('unitId')!==order.unitId||binding.get('status')!=='CONNECTED'||
  !validSessionEpoch(epoch)||typeof owner!=='string'||owner===phone||evolutionReconciliationPending(binding.get('reconciliationRequired'))||meta.get('status')==='ACTIVE')return blocked;
 const [p,claim]=await Promise.all([get('evolutionContactPreferences',attendanceHash(order.tenantId,order.unitId,phone)),get('evolutionPhoneReservations',attendanceHash(owner))]);
 const event=p.get('riskEvidenceId'),signals=p.get('commercialRiskSignals');
 if(p.get('tenantId')!==order.tenantId||p.get('unitId')!==order.unitId||p.get('recipient')!==phone||p.get('riskEpoch')!==epoch||
  typeof event!=='string'||!/^[a-f0-9]{64}$/.test(event)||!validEvolutionRisks(signals)||p.get('preference')==='OPT_OUT'||
  claim.get('tenantId')!==order.tenantId||claim.get('unitId')!==order.unitId||claim.get('instanceName')!==binding.get('instanceName')||claim.get('ownerPhone')!==owner)return blocked;
 const receipt=verifiedEvolutionReceipt((await get('evolutionInboundInbox',event)).data(),order,epoch);
 if(!receipt||receipt.id!==event||receipt.sender!==phone||receipt.instanceName!==binding.get('instanceName'))return blocked;
 const merged=mergeEvolutionRisks(signals,true,receipt.text);
 return merged.length===signals.length?signals:blocked;
}
