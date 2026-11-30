import {normalizedQuestion} from '../business/service';
import type {AttendanceJob} from './evolutionAttendance';

/** Marketing permission is distinct from permission to respond to service
 * messages. Use the same explicit opt-in language as signed Meta ingress,
 * but retain Evolution provenance; never fabricate a Meta signature. */
export function recoveryConsentCommand(text:string):'OPT_IN'|'OPT_OUT'|null{
 const q=normalizedQuestion(text);
 if(q==='autorizo receber ofertas')return 'OPT_IN';
 if(q==='cancelar ofertas'||q==='nao quero receber ofertas')return 'OPT_OUT';
 return null;
}
export interface EvolutionRecoveryConsent {
 preference:'OPT_IN'|'OPT_OUT';eventId:string;occurredAt:string;sessionEpoch:string;
 source:'AUTHENTICATED_EVOLUTION_INBOUND';
}
export function recoveryConsentUpdate(previous:unknown,j:AttendanceJob,attendance:'OPT_OUT'|'OPT_IN'|null,epochValid:boolean):EvolutionRecoveryConsent|undefined{
 const explicit=recoveryConsentCommand(j.text),decision=attendance==='OPT_OUT'?'OPT_OUT':explicit;
 if(!decision||decision==='OPT_IN'&&!epochValid)return;
 const prior=previous as Partial<EvolutionRecoveryConsent>|undefined;
 const incoming=Date.parse(j.occurredAt),last=typeof prior?.occurredAt==='string'?Date.parse(prior.occurredAt):NaN;
 if(!Number.isFinite(incoming)||Number.isFinite(last)&&(last>incoming||last===incoming&&(prior?.preference==='OPT_OUT'||decision!=='OPT_OUT')))return;
 return {preference:decision,eventId:j.id,occurredAt:j.occurredAt,sessionEpoch:epochValid?j.sessionEpoch!:'',source:'AUTHENTICATED_EVOLUTION_INBOUND'};
}
