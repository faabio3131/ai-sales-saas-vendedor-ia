import type {Firestore,Transaction} from 'firebase-admin/firestore';
import {attendanceHash,assertAttendanceJob,contactCommand,validSessionEpoch,type AttendanceContext,type AttendanceJob} from './evolutionAttendance';
import {hasInjectionMarkers,redactCommercialText} from '../ai/cognitiveContext';
import {classifyCommercialRisks} from '../governance/risk';
import {recentPointers,memoryCommand} from './evolutionMemoryCommand';
import {evolutionMemoryKey,verifiedEvolutionMemory,verifiedEvolutionReceipt} from './evolutionMemoryEvidence';
import type {ScopedCustomerMemory} from '../business/memoryModel';
import type {BusinessProfileRevision} from '../business/model';
import {channelError} from './whatsappConnections';

export class FirestoreEvolutionContextReader{
 constructor(private readonly db:Firestore){}
 async read(j:AttendanceJob,profile:BusinessProfileRevision,now:number):Promise<AttendanceContext|undefined>{
  assertAttendanceJob(j);
  if(!validSessionEpoch(j.sessionEpoch)||profile.tenantId!==j.tenantId||profile.unitId!==j.unitId)return undefined;
  const p=await this.db.collection('evolutionContactPreferences').doc(attendanceHash(j.tenantId,j.unitId,j.sender)).get();
  if(p.get('tenantId')!==j.tenantId||p.get('unitId')!==j.unitId||p.get('recipient')!==j.sender||p.get('contextEpoch')!==j.sessionEpoch)return undefined;
  const pointers=recentPointers(p.get('recentInboundEvents')).filter(x=>x.id!==j.id&&x.occurredAt<=j.occurredAt);
  const rows=await Promise.all(pointers.map(x=>this.db.collection('evolutionInboundInbox').doc(x.id).get()));
  const turns:string[]=[];
  for(const row of rows){
   const event=verifiedEvolutionReceipt(row.data(),j,j.sessionEpoch);
   if(!event||event.id!==row.id||event.sender!==j.sender||event.conversationId!==j.conversationId||
    Date.parse(event.receivedAt)>Date.parse(j.receivedAt)||Date.parse(event.occurredAt)<now-86400000||
    event.text.length>240||contactCommand(event.text)||memoryCommand(event.text)||hasInjectionMarkers(event.text)||classifyCommercialRisks(event.text).length)continue;
   turns.push(redactCommercialText(event.text));
  }
  const memory=(await this.db.collection('scopedCustomerMemories').doc(evolutionMemoryKey(j)).get()).data() as ScopedCustomerMemory|undefined;
  const allowed=memory&&await verifiedEvolutionMemory(this.db,j,memory,now,profile.policy.memoryRetentionDays);
  return {tenantId:j.tenantId,unitId:j.unitId,customerId:j.customerId,sessionEpoch:j.sessionEpoch,previousTurns:turns.slice(-4),
   ...(allowed&&memory?{memory:{version:memory.version,summary:redactCommercialText(memory.summary),interests:memory.interests.map(redactCommercialText),preferences:memory.preferences.map(redactCommercialText)}}:{})};
 }
 async requireMemoryVersion(j:AttendanceJob,expected:unknown,profile:BusinessProfileRevision,now:number,tx?:Transaction){
  if(expected===undefined)return;
  const ref=this.db.collection('scopedCustomerMemories').doc(evolutionMemoryKey(j));
  const m=(await (tx?tx.get(ref):ref.get())).data() as ScopedCustomerMemory|undefined;
  if(!m||m.version!==expected||!await verifiedEvolutionMemory(this.db,j,m,now,profile.policy.memoryRetentionDays,tx))throw channelError('EVOLUTION_ATTENDANCE_MEMORY_STALE','CONFLICT');
 }
}
