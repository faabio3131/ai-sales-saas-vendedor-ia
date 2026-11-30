import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore, type Transaction } from 'firebase-admin/firestore';
import {isDeepStrictEqual} from 'node:util';
import {ApplicationError} from '../infrastructure/errors';
import { RecoveryActionRepository, RecoveryCandidateRepository } from './contracts';
import { RecoveryAction, RecoveryCandidate } from './model';

function db() {
  if (!getApps().length) {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    initializeApp(projectId ? { projectId } : undefined);
  }
  return getFirestore();
}

function conflict():never{
 throw new ApplicationError({category:'CONFLICT',code:'RECOVERY_CONCURRENT_STATE_CHANGED',message:'Recovery candidate changed or requires review.'});
}
export const recoveryActive=(action:RecoveryAction)=>['PREPARED','APPROVAL_REQUIRED','APPROVED'].includes(action.status);
export async function recoveryCandidatesFor(database:Firestore,tx:Transaction,tenantId:string,opportunityId:string){
 const rows=await tx.get(database.collection('recoveryCandidates').where('tenantId','==',tenantId).where('opportunityId','==',opportunityId));
 return rows.docs.map(d=>{const c=d.data() as RecoveryCandidate;if(c.id!==d.id||c.tenantId!==tenantId||c.opportunityId!==opportunityId)conflict();return c;});
}
export async function recoveryActionsFor(database:Firestore,tx:Transaction,candidate:RecoveryCandidate){
 const rows=await tx.get(database.collection('recoveryActions').where('tenantId','==',candidate.tenantId).where('candidateId','==',candidate.id));
 return rows.docs.map(d=>{const a=d.data() as RecoveryAction;if(a.id!==d.id||a.tenantId!==candidate.tenantId||a.candidateId!==candidate.id||a.customerId!==candidate.customerId||a.opportunityId!==candidate.opportunityId)conflict();return a;});
}
/** All authority reads precede these writes. Shared by the existing human
 * RecoveryService and private T07 worker; never emits a message. */
export function stageRecoveryPreparation(database:Firestore,tx:Transaction,candidate:RecoveryCandidate,action:RecoveryAction,createCandidate:boolean):RecoveryAction{
 if(candidate.status!=='OPEN'&&candidate.status!=='ACTION_PREPARED'||action.tenantId!==candidate.tenantId||action.customerId!==candidate.customerId||
  action.candidateId!==candidate.id||action.opportunityId!==candidate.opportunityId||action.status!==(action.requiresHumanApproval?'APPROVAL_REQUIRED':'PREPARED'))conflict();
 const ref=database.collection('recoveryCandidates').doc(candidate.id),updated={...candidate,status:'ACTION_PREPARED' as const,updatedAt:action.updatedAt};
 tx.create(database.collection('recoveryActions').doc(action.id),action);
 if(createCandidate)tx.create(ref,updated);else tx.set(ref,updated);
 return action;
}
export class FirestoreRecoveryCandidateRepository implements RecoveryCandidateRepository {
  async listByTenant(tenantId: string): Promise<RecoveryCandidate[]> {
    const s = await db().collection('recoveryCandidates').where('tenantId','==',tenantId).get();
    return s.docs.map(d => d.data() as RecoveryCandidate);
  }
  async findById(tenantId: string, id: string): Promise<RecoveryCandidate | null> {
    const d = await db().collection('recoveryCandidates').doc(id).get();
    if (!d.exists) return null;
    const c = d.data() as RecoveryCandidate;
    return c.tenantId === tenantId ? c : null;
  }
  async findOpenByOpportunity(tenantId: string, opportunityId: string): Promise<RecoveryCandidate | null> {
    const s = await db().collection('recoveryCandidates').where('tenantId','==',tenantId).where('opportunityId','==',opportunityId).get();
    return s.docs.map(d => d.data() as RecoveryCandidate).find(c => c.status === 'OPEN' || c.status === 'ACTION_PREPARED') ?? null;
  }
  async create(candidate: RecoveryCandidate): Promise<RecoveryCandidate> {
    await db().collection('recoveryCandidates').doc(candidate.id).create(candidate); return candidate;
  }
  async createOpenAtomic(candidate: RecoveryCandidate): Promise<RecoveryCandidate|null> {
    const database=db();
    return database.runTransaction(async tx=>{
      const rows=await recoveryCandidatesFor(database,tx,candidate.tenantId,candidate.opportunityId);
      if(rows.some(c=>c.status==='OPEN'||c.status==='ACTION_PREPARED'))return null;
      tx.create(database.collection('recoveryCandidates').doc(candidate.id),candidate);return candidate;
    });
  }
  async update(candidate: RecoveryCandidate): Promise<RecoveryCandidate> {
    await db().collection('recoveryCandidates').doc(candidate.id).set(candidate,{merge:false}); return candidate;
  }
}

export class FirestoreRecoveryActionRepository implements RecoveryActionRepository {
  async listByCandidate(tenantId: string, candidateId: string): Promise<RecoveryAction[]> {
    const s = await db().collection('recoveryActions').where('tenantId','==',tenantId).where('candidateId','==',candidateId).get();
    return s.docs.map(d => d.data() as RecoveryAction);
  }
  async prepareAtomic(candidate:RecoveryCandidate,action:RecoveryAction):Promise<RecoveryAction>{
    const database=db();
    return database.runTransaction(async tx=>{
      const current=(await tx.get(database.collection('recoveryCandidates').doc(candidate.id))).data() as RecoveryCandidate|undefined;
      if(!current||current.id!==candidate.id||current.tenantId!==candidate.tenantId||current.customerId!==candidate.customerId||
         current.opportunityId!==candidate.opportunityId||current.status==='RECOVERED'||current.status==='DISMISSED')conflict();
      const prior=(await recoveryActionsFor(database,tx,current)).filter(recoveryActive);
      if(prior.length>1)conflict();
      if(prior.length)return prior[0];
      if(!isDeepStrictEqual(current,candidate))conflict();
      return stageRecoveryPreparation(database,tx,current,action,false);
    });
  }
  async create(action: RecoveryAction): Promise<RecoveryAction> {
    await db().collection('recoveryActions').doc(action.id).create(action); return action;
  }
}
