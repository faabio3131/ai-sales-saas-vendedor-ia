import type {Firestore} from 'firebase-admin/firestore';
import {NFCoreBridge,fiscalError,type FiscalJurisdiction,type PreparedReceipt} from './nfcoreBridge';
import {fiscalSourceDigest,type FiscalSourceSnapshot} from './nfcoreSource';
import {requireCandidate,type FiscalSourceSelector,type FiscalSourceJournal} from './nfcoreJournal';

type Phase='ISSUE_UNCERTAIN'|'PENDING_REVIEW'|'RECONCILE_UNCERTAIN'|'TEST_AUTHORIZED'|'TEST_REJECTED';
export interface SyntheticFiscalAttempt {
 id:string;tenantId:string;unitId:string;sourceSnapshotId:string;sourceFingerprint:string;
 jurisdiction:FiscalJurisdiction;fixtureDocumentId:string;issueKey:string;revision:number;phase:Phase;
 lastReceipt:PreparedReceipt|null;synthetic:true;automaticIssuanceAuthorized:false;externalFiscalDocumentId:null;
}
function testOnly(){
 if(process.env.NODE_ENV!=='test'||process.env.FIRESTORE_EMULATOR_HOST!=='127.0.0.1:8089'||
 process.env.FIREBASE_PROJECT_ID!=='demo-atendevende-t10'||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 fiscalError('NFCORE_SYNTHETIC_ENV_REQUIRED','FORBIDDEN');
}
const terminal=(phase:Phase)=>phase==='TEST_AUTHORIZED'||phase==='TEST_REJECTED';
function outcome(receipt:PreparedReceipt):Phase{
 if(receipt.recoveryRequired)return 'PENDING_REVIEW';
 if(receipt.status==='authorized'&&receipt.resultReference)return 'TEST_AUTHORIZED';
 if(receipt.status==='rejected')return 'TEST_REJECTED';
 return 'PENDING_REVIEW';
}
/** Internal receipt lifecycle qualification, explicitly limited to the isolated
 * emulator and a loopback HTTP provider fixture. A fixture document ID is not
 * proof of a real NFCore source-bound preparation. No production entrypoint. */
export class FirestoreSyntheticAttemptJournal{
 constructor(private readonly db:Firestore){testOnly();}
 private ref(id:string){return this.db.collection('nfcoreSyntheticAttempts').doc(id);}
 async reserve(source:FiscalSourceSnapshot,j:FiscalJurisdiction,fixtureDocumentId:string):Promise<{attempt:SyntheticFiscalAttempt;created:boolean}>{
  testOnly();requireCandidate(source,j);
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(fixtureDocumentId))fiscalError('NFCORE_PREPARED_REFERENCE_INVALID');
  const id=fiscalSourceDigest(['nfcore-synthetic-v1',source.id]);
  const a:SyntheticFiscalAttempt={id,tenantId:source.tenantId,unitId:source.unitId,sourceSnapshotId:source.id,sourceFingerprint:source.sourceFingerprint,
   jurisdiction:j,fixtureDocumentId,issueKey:'nfcore-test-'+fiscalSourceDigest([id,fixtureDocumentId,'issue']),revision:1,phase:'ISSUE_UNCERTAIN',lastReceipt:null,
   synthetic:true,automaticIssuanceAuthorized:false,externalFiscalDocumentId:null};
  return this.db.runTransaction(async tx=>{
   const ref=this.ref(id),old=(await tx.get(ref)).data() as SyntheticFiscalAttempt|undefined;
   if(old){
    this.assertBinding(old,a);
    return {attempt:old,created:false};
   }
   tx.create(ref,a);return {attempt:a,created:true};
  });
 }
 private assertBinding(a:SyntheticFiscalAttempt,b:SyntheticFiscalAttempt){
  const binding=(v:SyntheticFiscalAttempt)=>[v.id,v.tenantId,v.unitId,v.sourceSnapshotId,v.sourceFingerprint,v.jurisdiction,v.fixtureDocumentId,v.issueKey,v.synthetic,v.automaticIssuanceAuthorized,v.externalFiscalDocumentId];
  if(fiscalSourceDigest(binding(a))!==fiscalSourceDigest(binding(b))||a.synthetic!==true||a.externalFiscalDocumentId!==null||a.automaticIssuanceAuthorized!==false)
   fiscalError('NFCORE_PREPARED_BINDING_CONFLICT','CONFLICT');
 }
 async readForReconciliation(id:string,source:FiscalSourceSnapshot,j:FiscalJurisdiction,fixtureDocumentId:string):Promise<SyntheticFiscalAttempt>{
  testOnly();
  const a=(await this.ref(id).get()).data() as SyntheticFiscalAttempt|undefined;
  if(!a||a.id!==id||a.tenantId!==source.tenantId||a.unitId!==source.unitId||a.sourceSnapshotId!==source.id||
   a.sourceFingerprint!==source.sourceFingerprint||a.fixtureDocumentId!==fixtureDocumentId||fiscalSourceDigest(a.jurisdiction)!==fiscalSourceDigest(j)||
   a.synthetic!==true||a.automaticIssuanceAuthorized!==false||a.externalFiscalDocumentId!==null)
   return fiscalError('NFCORE_PREPARED_BINDING_CONFLICT','CONFLICT');
  return a;
 }
 async reserveReconciliation(expected:SyntheticFiscalAttempt):Promise<{attempt:SyntheticFiscalAttempt;created:boolean}>{
  testOnly();
  return this.db.runTransaction(async tx=>{
   const ref=this.ref(expected.id),a=(await tx.get(ref)).data() as SyntheticFiscalAttempt|undefined;
   if(!a)return fiscalError('NFCORE_PREPARED_BINDING_CONFLICT','CONFLICT');
   this.assertBinding(a,expected);
   if(terminal(a.phase)||a.phase==='RECONCILE_UNCERTAIN')return {attempt:a,created:false};
   if(a.revision!==expected.revision)return {attempt:a,created:false};
   const next:SyntheticFiscalAttempt={...a,revision:a.revision+1,phase:'RECONCILE_UNCERTAIN'};
   tx.set(ref,next);return {attempt:next,created:true};
  });
 }
 async acknowledge(expected:SyntheticFiscalAttempt,receipt:PreparedReceipt):Promise<SyntheticFiscalAttempt>{
  testOnly();
  if(receipt.documentId!==expected.fixtureDocumentId)fiscalError('NFCORE_PREPARED_BINDING_CONFLICT','CONFLICT');
  return this.db.runTransaction(async tx=>{
   const ref=this.ref(expected.id),a=(await tx.get(ref)).data() as SyntheticFiscalAttempt|undefined;
   if(!a)return fiscalError('NFCORE_PREPARED_BINDING_CONFLICT','CONFLICT');
   this.assertBinding(a,expected);
   if(a.revision!==expected.revision||a.phase!==expected.phase||!['ISSUE_UNCERTAIN','RECONCILE_UNCERTAIN'].includes(a.phase))
    return fiscalError('NFCORE_ATTEMPT_STALE','CONFLICT');
   const next:SyntheticFiscalAttempt={...a,revision:a.revision+1,phase:outcome(receipt),lastReceipt:receipt};
   tx.set(ref,next);return next;
  });
 }
}
export class NFCoreSyntheticAttemptService{
 constructor(private readonly sources:FiscalSourceJournal,private readonly attempts:FirestoreSyntheticAttemptJournal,private readonly bridge:NFCoreBridge){testOnly();}
 async issue(s:FiscalSourceSelector,j:FiscalJurisdiction,fixtureDocumentId:string):Promise<SyntheticFiscalAttempt>{
  testOnly();this.bridge.assertSyntheticMutation(s);
  const source=await this.sources.capture(s),r=await this.attempts.reserve(source,j,fixtureDocumentId);
  if(!r.created)return r.attempt; // Never issue again after ambiguous dispatch.
  const receipt=await this.bridge.prepared(s,j,fixtureDocumentId,r.attempt.issueKey,'issue');
  return this.attempts.acknowledge(r.attempt,receipt);
 }
 async reconcile(s:FiscalSourceSelector,j:FiscalJurisdiction,fixtureDocumentId:string):Promise<SyntheticFiscalAttempt>{
  testOnly();this.bridge.assertSyntheticMutation(s);
  const source=await this.sources.capture(s);requireCandidate(source,j);
  // Reconciliation must not create a new issuance attempt.
  const id=fiscalSourceDigest(['nfcore-synthetic-v1',source.id]);
  const a=await this.attempts.readForReconciliation(id,source,j,fixtureDocumentId);
  const r=await this.attempts.reserveReconciliation(a);
  if(!r.created)return r.attempt;
  const key='nfcore-test-'+fiscalSourceDigest([id,'reconcile',r.attempt.revision]);
  const receipt=await this.bridge.prepared(s,j,fixtureDocumentId,key,'reconcile');
  return this.attempts.acknowledge(r.attempt,receipt);
 }
}
