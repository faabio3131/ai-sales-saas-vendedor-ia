import {getFirestore,Timestamp,type Firestore,type DocumentSnapshot} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {
 ATENDE_LICENSE_ACK_SCHEMA,ATENDE_LICENSE_APPLY_PATH,ATENDE_LICENSE_RECEIPT_PATH,ATENDE_LICENSE_RESULT_SCHEMA,AtendeLicenseContractError,
 assertAtendeLicenseAdmissionWindow,assertAtendeLicenseHeaderScope,canonicalLicenseJson,hashLicenseBody,isAtendeLicenseId,
 sameAtendeLicenseScope,validateAtendeLicenseAck,validateAtendeLicenseApply,validateAtendeLicenseReceipt,validateAtendeLicenseResult,
 type AtendeLicenseApplyCommand,type AtendeLicenseIdentity,type AtendeLicensePath,type AtendeLicenseReceiptQuery,type AtendeLicenseResult,type AtendeLicenseScope,
} from './contract';
import {
 COMMAND_LICENSE_COLLECTIONS,buildCommandLicenseSubscription,commandLicenseInboxId,commandLicenseNonceId,
 commandLicenseProjectionHash,currentCommandLicenseObservation,validateCommandLicenseWriteBinding,
 type CommandLicenseBindingInput,type CommandLicenseState,type CommandLicenseWriteBinding,
} from './model';

export interface CommandLicenseAttempt {
 identity:AtendeLicenseIdentity;
 requestSha256:string;
 /** Re-read the current private credential and enforce the HTTP deadline on
  * every transaction attempt, immediately before any durable writes. */
 assertCurrentAuthority:()=>void;
}
export interface CommandLicenseStore {
 apply(command:AtendeLicenseApplyCommand,attempt:CommandLicenseAttempt):Promise<AtendeLicenseResult>;
 receipt(query:AtendeLicenseReceiptQuery,attempt:CommandLicenseAttempt):Promise<AtendeLicenseResult>;
}
type Outcome={result:AtendeLicenseResult}|{error:AtendeLicenseContractError};
const database=()=>getFirestore(ensureFirebaseAdminApp());
const failure=(code:string,status=409):never=>{throw new AtendeLicenseContractError(code,status);};
function tenantInScope(row:DocumentSnapshot,tenantId:string):void {
 if(!row.exists||row.id!==tenantId||row.get('id')!==tenantId||row.get('tenantId')!==undefined&&row.get('tenantId')!==tenantId)failure('ATENDE_LICENSE_TENANT_UNAVAILABLE',403);
}
function authorized(binding:CommandLicenseWriteBinding,scope:AtendeLicenseScope,identity:AtendeLicenseIdentity,now:number):void {
 if(!binding.enabled||Date.parse(binding.expiresAt)<=now||!sameAtendeLicenseScope(binding.scope,scope,false)||
    !binding.keyIds.includes(identity.keyId)||scope.binding_generation>binding.scope.binding_generation)failure('ATENDE_LICENSE_SCOPE_DENIED',403);
}

/** The canonical subscriptions/{tenant} projection and its durable receipt are
 * committed together with the current binding fence, state, nonce and audit. */
export class FirestoreCommandLicenseStore implements CommandLicenseStore {
 constructor(private readonly db:()=>Firestore=database,private readonly clock:()=>number=Date.now){}
 async apply(command:AtendeLicenseApplyCommand,attempt:CommandLicenseAttempt):Promise<AtendeLicenseResult>{
  validateAtendeLicenseApply(command);return this.execute(ATENDE_LICENSE_APPLY_PATH,command,attempt);
 }
 async receipt(query:AtendeLicenseReceiptQuery,attempt:CommandLicenseAttempt):Promise<AtendeLicenseResult>{
  validateAtendeLicenseReceipt(query);return this.execute(ATENDE_LICENSE_RECEIPT_PATH,query,attempt);
 }
 private async execute(path:AtendeLicensePath,request:AtendeLicenseApplyCommand|AtendeLicenseReceiptQuery,attempt:CommandLicenseAttempt):Promise<AtendeLicenseResult>{
  assertAtendeLicenseHeaderScope(attempt.identity,request.scope);
  if(hashLicenseBody(canonicalLicenseJson(request))!==attempt.requestSha256)failure('ATENDE_LICENSE_SOURCE_INVALID');
  const db=this.db(),scope=request.scope,tenantId=scope.local_tenant_id,nonceId=commandLicenseNonceId(attempt.identity);
  const refs={tenant:db.collection('tenants').doc(tenantId),binding:db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(tenantId),
   state:db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(tenantId),subscription:db.collection('subscriptions').doc(tenantId),
   inbox:db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).doc(commandLicenseInboxId(scope,request.command_id)),
   nonce:db.collection(COMMAND_LICENSE_COLLECTIONS.nonces).doc(nonceId),audit:db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc(nonceId)};
  const appliedCommand=path===ATENDE_LICENSE_APPLY_PATH?request as AtendeLicenseApplyCommand:null;
  const bodySha256=appliedCommand?attempt.requestSha256:(request as AtendeLicenseReceiptQuery).body_sha256;
  const outcome:Outcome=await db.runTransaction(async tx=>{
   // An authenticated producer still needs this tenant's explicit write
   // authority. Deny missing/malformed/foreign bindings uniformly before
   // reading any tenant, subscription, state or historical receipt.
   const bindingRow=await tx.get(refs.binding),authorizationAt=this.clock();
   if(!Number.isSafeInteger(authorizationAt)||authorizationAt<0)failure('ATENDE_LICENSE_CLOCK_INVALID',503);
   const binding=(()=>{
    try{const current=validateCommandLicenseWriteBinding(bindingRow.data());authorized(current,scope,attempt.identity,authorizationAt);return current;}
    catch{return failure('ATENDE_LICENSE_SCOPE_DENIED',403);}
   })();
   attempt.assertCurrentAuthority();
   const [tenant,state,subscription,inbox,nonce]=await tx.getAll(refs.tenant,refs.state,refs.subscription,refs.inbox,refs.nonce);
   const now=this.clock();if(!Number.isSafeInteger(now)||now<0)failure('ATENDE_LICENSE_CLOCK_INVALID',503);
   tenantInScope(tenant,tenantId);
   authorized(binding,scope,attempt.identity,now);
   if(nonce.exists)failure('ATENDE_LICENSE_REPLAY_DENIED');
   const observedAt=new Date(now).toISOString();let result:Outcome;
   try{
    if(inbox.exists){
     const receipt=validateAtendeLicenseAck(inbox.get('receipt'));
     if(inbox.get('schemaVersion')!==1||inbox.get('tenantId')!==tenantId||receipt.command_id!==request.command_id||receipt.body_sha256!==bodySha256||
        !sameAtendeLicenseScope(receipt.scope,scope,false)||receipt.scope.binding_generation>binding.scope.binding_generation||
        appliedCommand&&(!sameAtendeLicenseScope(receipt.scope,scope)||receipt.license_id!==appliedCommand.license_id))failure('ATENDE_LICENSE_RECEIPT_CONFLICT');
     result={result:validateAtendeLicenseResult({schema_version:ATENDE_LICENSE_RESULT_SCHEMA,result:'ALREADY_APPLIED',scope,command_id:request.command_id,
      body_sha256:bodySha256,receipt,current:currentCommandLicenseObservation(state.data(),subscription.data(),binding.scope)})};
    }else{
     if(scope.binding_generation!==binding.scope.binding_generation)failure('ATENDE_LICENSE_BINDING_CHANGED');
     if(!appliedCommand){
      result={result:{schema_version:ATENDE_LICENSE_RESULT_SCHEMA,result:'NOT_FOUND',scope,command_id:request.command_id,body_sha256:bodySha256,receipt:null,current:null}};
     }else{
      // These preconditions govern NEW grants only. An existing exact receipt
      // remains readable after expiry, rotation or subsequent projection drift.
      assertAtendeLicenseAdmissionWindow(appliedCommand,now);
      if(state.exists)failure('ATENDE_LICENSE_REVISION_CONFLICT');
      if(subscription.exists)failure('ATENDE_LICENSE_SUBSCRIPTION_EXISTS');
      const projection=buildCommandLicenseSubscription(appliedCommand,bodySha256,observedAt),projectionSha256=commandLicenseProjectionHash(projection);
      const receipt={schema_version:ATENDE_LICENSE_ACK_SCHEMA,scope:{...scope},command_id:request.command_id,body_sha256:bodySha256,
       license_id:appliedCommand.license_id,revision:1 as const,applied_at:observedAt,projection_sha256:projectionSha256};
      const next:CommandLicenseState={schemaVersion:1,scope:{...scope},licenseId:appliedCommand.license_id,revision:1,
       commandId:request.command_id,bodySha256,projectionSha256,appliedAt:observedAt};
      result={result:validateAtendeLicenseResult({schema_version:ATENDE_LICENSE_RESULT_SCHEMA,result:'APPLIED',scope,command_id:request.command_id,
       body_sha256:bodySha256,receipt,current:{revision:1,projection_sha256:projectionSha256}})};
      tx.create(refs.subscription,projection);tx.create(refs.state,next);tx.create(refs.inbox,{schemaVersion:1,tenantId,receipt});
     }
    }
   }catch(error){
    if(!(error instanceof AtendeLicenseContractError))throw error;
    result={error};
   }
   // All domain reads precede writes. Rejections after authorization consume a
   // transport nonce and leave a bounded audit without changing the projection.
   attempt.assertCurrentAuthority();
   const retainUntil=Math.max(now+330_000,(Number(attempt.identity.timestamp)+301)*1000);
   tx.create(refs.nonce,{schemaVersion:1,tenantId,keyId:attempt.identity.keyId,acceptedAt:Timestamp.fromMillis(now),expiresAt:Timestamp.fromMillis(retainUntil)});
   tx.create(refs.audit,{schemaVersion:1,tenantId,scope,keyId:attempt.identity.keyId,path,commandId:request.command_id,bodySha256,
    requestSha256:attempt.requestSha256,observedAt,outcome:'result' in result?result.result.result:'REJECTED',code:'error' in result?result.error.code:null});
   return result;
  });
  if('error' in outcome)throw outcome.error;
  return outcome.result;
 }

 /** Administrative server-only primitive. It never creates a tenant or a
  * subscription, and every rotation/revocation uses a generation CAS + audit. */
 async provisionBinding(input:CommandLicenseBindingInput,expectedGeneration:number,actor:string):Promise<CommandLicenseWriteBinding>{
  if(!Number.isSafeInteger(expectedGeneration)||expectedGeneration<0||!isAtendeLicenseId(actor))failure('ATENDE_LICENSE_BINDING_INVALID',400);
  const now=this.clock(),binding=validateCommandLicenseWriteBinding({schemaVersion:1,...input,updatedAt:new Date(now).toISOString(),updatedBy:actor});
  if(!binding.enabled||binding.scope.binding_generation!==expectedGeneration+1||Date.parse(binding.expiresAt)<=now)failure('ATENDE_LICENSE_BINDING_INVALID',400);
  const db=this.db(),ref=db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(binding.scope.local_tenant_id);
  await db.runTransaction(async tx=>{
   const [tenant,before]=await tx.getAll(db.collection('tenants').doc(binding.scope.local_tenant_id),ref);
   tenantInScope(tenant,binding.scope.local_tenant_id);
   if(expectedGeneration===0&&before.exists||expectedGeneration>0&&!before.exists)failure('ATENDE_LICENSE_BINDING_CHANGED');
   if(before.exists){
    const current=validateCommandLicenseWriteBinding(before.data());
    if(current.scope.binding_generation!==expectedGeneration||!sameAtendeLicenseScope(current.scope,binding.scope,false))failure('ATENDE_LICENSE_BINDING_CHANGED');
   }
   const auditId=hashLicenseBody(canonicalLicenseJson([binding.scope.local_tenant_id,binding.scope.write_binding_id,binding.scope.binding_generation]));
   tx.set(ref,binding);
   tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.bindingAudit).doc(auditId),{schemaVersion:1,tenantId:binding.scope.local_tenant_id,
    bindingId:binding.scope.write_binding_id,expectedGeneration,generation:binding.scope.binding_generation,actor,observedAt:binding.updatedAt,
    beforeSha256:before.exists?hashLicenseBody(canonicalLicenseJson(before.data())):null,afterSha256:hashLicenseBody(canonicalLicenseJson(binding)),enabled:binding.enabled,keyIds:binding.keyIds});
  });
  return binding;
 }

 /** Revocation keeps the generation, matching the Command source. Re-enable
  * or credential rotation requires provisionBinding at the next generation. */
 async revokeBinding(tenantId:string,expectedGeneration:number,actor:string):Promise<CommandLicenseWriteBinding>{
  if(!isAtendeLicenseId(tenantId)||!Number.isSafeInteger(expectedGeneration)||expectedGeneration<1||!isAtendeLicenseId(actor))failure('ATENDE_LICENSE_BINDING_INVALID',400);
  const db=this.db(),ref=db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(tenantId);
  return db.runTransaction(async tx=>{
   const [tenant,before]=await tx.getAll(db.collection('tenants').doc(tenantId),ref);
   tenantInScope(tenant,tenantId);
   const current=validateCommandLicenseWriteBinding(before.data());
   if(current.scope.local_tenant_id!==tenantId||current.scope.binding_generation!==expectedGeneration)failure('ATENDE_LICENSE_BINDING_CHANGED');
   const auditId=hashLicenseBody(canonicalLicenseJson([tenantId,current.scope.write_binding_id,expectedGeneration,'REVOKED']));
   const auditRef=db.collection(COMMAND_LICENSE_COLLECTIONS.bindingAudit).doc(auditId),audit=await tx.get(auditRef);
   if(!current.enabled&&audit.exists)return current;
   if(audit.exists)failure('ATENDE_LICENSE_BINDING_CHANGED');
   const binding:CommandLicenseWriteBinding={...current,enabled:false,updatedAt:new Date(this.clock()).toISOString(),updatedBy:actor};
   tx.set(ref,binding);
   tx.create(auditRef,{schemaVersion:1,tenantId,bindingId:current.scope.write_binding_id,expectedGeneration,generation:expectedGeneration,
    actor,observedAt:binding.updatedAt,kind:'REVOKED',beforeSha256:hashLicenseBody(canonicalLicenseJson(current)),afterSha256:hashLicenseBody(canonicalLicenseJson(binding)),enabled:false,keyIds:binding.keyIds});
   return binding;
  });
 }
}
