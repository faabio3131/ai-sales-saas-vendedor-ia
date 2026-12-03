import {getFirestore,Timestamp,type Firestore,type Transaction} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import type {Subscription} from '../plans/model';
import {getVersionedPlanDefinition} from '../plans/versionedCatalog';
import {
 parseCommandLicenseApplyBody,parseCommandLicenseReceiptBody,parseCommandLicenseTransitionBody,COMMAND_LICENSE_TRANSITION_SCHEMA,COMMAND_LICENSE_FENCE_RECORD_SCHEMA,isCommandLicenseFenceRecord,
 type CommandLicenseApplyRequest,type CommandLicenseReceiptRequest,type CommandLicenseScope,
 type CommandLicensePrincipal,type CommandLicenseResult,type CommandLicenseMutationRequest,type CommandLicenseTransitionRequest,type CommandLicenseFenceRecord,
} from './licenseContract';
import {
 authorizeLicenseBinding,authorizeLicenseSnapshot,evaluateLicenseApply,evaluateLicenseTransition,evaluateLicenseReceipt,currentLicenseProjection,licenseDomainFailure,CommandLicenseDomainError,
 licenseHash,licenseId,licenseIso,licenseObject,licenseSha,licensePlanEqual,licenseProjectionFingerprint,licenseScopeEqual,
 validLicenseScope,validLicensePlanBinding,validLifecyclePolicy,validLicenseWriteBinding,validLicenseState,validLicenseAdoption,
 type CommandLicenseAdoption,type CommandLicenseWriteBinding,type CommandLicenseSnapshot,type CommandLicenseRepository,type CommandLicenseNonceStore,type CommandLicenseAttempt,type CommandLicenseDecision,
} from './licenseDomain';

export const COMMAND_LICENSE_COLLECTIONS=Object.freeze({bindings:'commandLicenseBindings',adoptions:'commandLicenseAdoptions',inbox:'commandLicenseInbox',state:'commandLicenseState',audit:'commandLicenseAudit',nonces:'commandLicenseNonces'});
const defaultDb=()=>getFirestore(ensureFirebaseAdminApp());
/** Command ids are unique within an authenticated issuer, even when an
 * accidentally reused id tries to select another customer or local tenant. */
export const commandLicenseInboxId=(scope:CommandLicenseScope,commandId:string)=>licenseHash([scope.command_tenant_id,scope.command_product_id,scope.command_source_id,commandId]);
export const commandLicenseAdoptionId=(scope:CommandLicenseScope,id:string)=>licenseHash([scope.command_tenant_id,scope.command_product_id,scope.command_source_id,id]);
export interface CommandLicenseAdminActor {id:string;approvalReference:string;}
export type CommandLicenseBindingInput=Pick<CommandLicenseWriteBinding,'scope'|'generation'|'keyIds'|'enabled'|'expiresAt'|'planBinding'|'lifecyclePolicy'>;
export type CommandLicenseAdoptionInput=Pick<CommandLicenseAdoption,'id'|'scope'|'licenseId'|'planBinding'|'expectedProjectionSha256'|'expiresAt'>;
function exact(value:unknown,keys:readonly string[]):value is Record<string,unknown>{return licenseObject(value)&&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));}
export function isCommandLicenseAdminActor(actor:unknown):actor is CommandLicenseAdminActor{return exact(actor,['id','approvalReference'])&&licenseId(actor.id)&&typeof actor.approvalReference==='string'&&actor.approvalReference.length>0&&actor.approvalReference.length<=512&&/^[\x21-\x7e]+$/.test(actor.approvalReference);}
export function isCommandLicenseBindingInput(input:unknown):input is CommandLicenseBindingInput{
 return licenseObject(input)&&exact(input,['scope','generation','keyIds','enabled','expiresAt','planBinding',...(Object.hasOwn(input,'lifecyclePolicy')?['lifecyclePolicy']:[])])&&(!Object.hasOwn(input,'lifecyclePolicy')||validLifecyclePolicy(input.lifecyclePolicy))&&validLicenseScope(input.scope)&&Number.isSafeInteger(input.generation)&&Number(input.generation)>0&&Array.isArray(input.keyIds)&&input.keyIds.length>0&&input.keyIds.length<=16&&input.keyIds.every(licenseId)&&new Set(input.keyIds).size===input.keyIds.length&&typeof input.enabled==='boolean'&&licenseIso(input.expiresAt)&&validLicensePlanBinding(input.planBinding);
}
export function isCommandLicenseAdoptionInput(input:unknown):input is CommandLicenseAdoptionInput{
 return exact(input,['id','scope','licenseId','planBinding','expectedProjectionSha256','expiresAt'])&&validLicenseScope(input.scope)&&licenseId(input.id)&&licenseId(input.licenseId)&&licenseSha(input.expectedProjectionSha256)&&licenseIso(input.expiresAt)&&validLicensePlanBinding(input.planBinding);
}

export class FirestoreCommandLicenseRepository implements CommandLicenseRepository {
 constructor(private readonly database:()=>Firestore=defaultDb,private readonly clock:()=>number=Date.now){}
 private now(minimum:number){const value=Math.max(minimum,this.clock());if(!Number.isSafeInteger(value)||!Number.isFinite(new Date(value).getTime()))return licenseDomainFailure('COMMAND_LICENSE_UNAVAILABLE',503);return value;}
 private async snapshot(tx:Transaction,db:Firestore,scope:CommandLicenseScope,commandId:string,adoptionId:string|null,principal:CommandLicensePrincipal,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseSnapshot>{
  // Preserve the first-paid candidate's stronger read boundary: a signed
  // producer cannot probe tenant, projection or inbox without its binding.
  attempt?.assertCurrentAuthority();
  const bindingRow=await tx.get(db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(scope.local_tenant_id));
  const binding=authorizeLicenseBinding(bindingRow.exists?bindingRow.data():null,scope,principal,this.now(nowMs));
  attempt?.assertCurrentAuthority();
  const refs=[db.collection('tenants').doc(scope.local_tenant_id),db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(scope.local_tenant_id),db.collection('subscriptions').doc(scope.local_tenant_id),db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).doc(commandLicenseInboxId(scope,commandId))];
  if(adoptionId)refs.push(db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(scope,adoptionId)));
  const rows=await tx.getAll(...refs),data=(i:number)=>rows[i]?.exists?rows[i].data()??null:null;
  return {tenant:data(0),binding,state:data(1),subscription:data(2),receipt:data(3),adoption:data(4)};
 }
 async apply(input:CommandLicenseApplyRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>{
  const request=parseCommandLicenseApplyBody(Buffer.from(JSON.stringify(input),'utf8'));
  return this.mutate(request,principal,bodySha256,nowMs,attempt);
 }
 async transition(input:CommandLicenseTransitionRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>{
  const request=parseCommandLicenseTransitionBody(Buffer.from(JSON.stringify(input),'utf8'));
  return this.mutate(request,principal,bodySha256,nowMs,attempt);
 }
 private async mutate(request:CommandLicenseMutationRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>{
  const decide=(snapshot:CommandLicenseSnapshot,now:number)=>request.schema_version===COMMAND_LICENSE_TRANSITION_SCHEMA?evaluateLicenseTransition(snapshot,request,principal,bodySha256,now):evaluateLicenseApply(snapshot,request,principal,bodySha256,now);
  if(!licenseSha(bodySha256))return licenseDomainFailure('COMMAND_LICENSE_BODY_INVALID',400);
  const db=this.database();
  const result=await db.runTransaction(async tx=>{
   const snapshot=await this.snapshot(tx,db,request.scope,request.command_id,request.schema_version===COMMAND_LICENSE_TRANSITION_SCHEMA?null:request.adoption_reference?.adoption_id??null,principal,nowMs,attempt);
   attempt?.assertCurrentAuthority();
   const now=this.now(nowMs);
   // Only authorized domain rejections are persisted; an unknown caller cannot
   // use this as a cross-tenant audit-write endpoint.
   authorizeLicenseSnapshot(snapshot,request.scope,principal,now);
   if(isCommandLicenseFenceRecord(snapshot.receipt))return licenseDomainFailure('COMMAND_LICENSE_FENCED');
   let decision:CommandLicenseDecision;
   try{decision=decide(snapshot,now);}catch(error){
    if(!(error instanceof CommandLicenseDomainError))throw error;
    const ref=db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc('rejected_'+licenseHash([request.scope,request.command_id,bodySha256,error.code]));
    const existing=await tx.get(ref);
    attempt?.assertCurrentAuthority();
    authorizeLicenseSnapshot(snapshot,request.scope,principal,this.now(nowMs));
    if(!existing.exists)tx.create(ref,{event:'LICENSE_REJECTED',scope:request.scope,commandId:request.command_id,bodySha256,code:error.code,at:new Date(now).toISOString()});
    attempt?.assertCurrentAuthority();
    return {result:null,error:{code:error.code,status:error.status}};
   }
   const write=decision.mutation;
   if(write){
    tx.set(db.collection('subscriptions').doc(request.scope.local_tenant_id),write.subscription);
    tx.set(db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(request.scope.local_tenant_id),write.state);
    tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).doc(commandLicenseInboxId(request.scope,request.command_id)),write.receipt);
    tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc('applied_'+commandLicenseInboxId(request.scope,request.command_id)),{event:'LICENSE_APPLIED',scope:request.scope,commandId:request.command_id,licenseId:request.license_id,bodySha256,revision:request.revision,projectionSha256:write.receipt.projection_sha256,at:write.receipt.applied_at,bindingVersion:write.receipt.binding_version,commandSchema:request.schema_version,...(request.schema_version===COMMAND_LICENSE_TRANSITION_SCHEMA?{action:request.action,decisionId:request.decision_id,policyId:request.policy_id,policyVersion:request.policy_version,effectiveAt:request.effective_at,approvalReference:request.approval_reference,consentReference:request.consent_reference,financialReference:request.financial_reference}:{})});
    if(write.binding)tx.set(db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(request.scope.local_tenant_id),write.binding);
    if(write.adoption)tx.set(db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(request.scope,write.adoption.id)),write.adoption);
   }
   // Outside the domain-error catch: failure here rolls back every staged
   // write. A late transaction retry cannot bypass private revocation/deadline.
   attempt?.assertCurrentAuthority();
   const beforeCommit=this.now(nowMs);
   if(beforeCommit!==now)decide(snapshot,beforeCommit);
   return {result:decision.result,error:null};
  });
  if(result.error)return licenseDomainFailure(result.error.code,result.error.status);
  if(!result.result)return licenseDomainFailure('COMMAND_LICENSE_UNAVAILABLE',503);
  return result.result;
 }
 /** Same inbox key as APPLY: transaction contention makes receipt and fence
  * mutually exclusive. A fence is permanent and does not advance revision. */
 async fence(input:CommandLicenseTransitionRequest,principal:CommandLicensePrincipal,bodySha256:string,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>{
  const request=parseCommandLicenseTransitionBody(Buffer.from(JSON.stringify(input),'utf8'));
  if(!['SUSPEND','MIGRATE_PLAN','REACTIVATE','REFUND_REVOKE'].includes(request.action)||!licenseSha(bodySha256))return licenseDomainFailure('COMMAND_LICENSE_BODY_INVALID',400);
  const db=this.database();
  return db.runTransaction(async tx=>{
   const snapshot=await this.snapshot(tx,db,request.scope,request.command_id,null,principal,nowMs,attempt);
   const now=this.now(nowMs),binding=authorizeLicenseSnapshot(snapshot,request.scope,principal,now);
   const current=currentLicenseProjection(snapshot,request.scope);
   const old=snapshot.receipt;
   if(isCommandLicenseFenceRecord(old)){
    if(old.command_id!==request.command_id||!licenseScopeEqual(old.scope,request.scope)||old.license_id!==request.license_id||
      old.body_sha256!==bodySha256||old.revision!==request.revision||old.expected_revision!==request.expected_revision||
      old.expected_projection_sha256!==request.expected_projection_sha256)return licenseDomainFailure('COMMAND_LICENSE_IDEMPOTENCY_CONFLICT');
    attempt?.assertCurrentAuthority();return {outcome:'FENCED',receipt:null,current,fence:old};
   }
   if(old!==null){
    const result=evaluateLicenseReceipt(snapshot,{schema_version:'atendevendeia.command.license.receipt.v1',product_code:'ATENDEVENDEIA',
     scope:request.scope,command_id:request.command_id,license_id:request.license_id,body_sha256:bodySha256},principal,now);
    attempt?.assertCurrentAuthority();return result;
   }
   // Only expired financial transition bytes; verify the predecessor, not a fresh payment.
   if(!request.financial_reference||now-Date.parse(request.financial_reference.observed_at)<=300000||
     !validLicenseState(snapshot.state)||snapshot.state.licenseId!==request.license_id||
     current.integrity!=='CONSISTENT'||current.revision!==request.expected_revision||current.projection_sha256!==request.expected_projection_sha256||
     (request.action==='MIGRATE_PLAN'?
       request.financial_reference.kind!=='settled_verified'||licensePlanEqual(snapshot.state.planBinding,request.plan_binding)||
       request.plan_binding.local_plan_code===snapshot.state.planBinding.local_plan_code:
       request.financial_reference.kind!==(request.action==='SUSPEND'?'unpaid_verified':request.action==='REFUND_REVOKE'?'reversed_verified':'settled_verified')||
       !licensePlanEqual(snapshot.state.planBinding,request.plan_binding)))return licenseDomainFailure('COMMAND_LICENSE_FENCE_DENIED');
   const fence:CommandLicenseFenceRecord={schema_version:COMMAND_LICENSE_FENCE_RECORD_SCHEMA,command_id:request.command_id,scope:request.scope,
    body_sha256:bodySha256,license_id:request.license_id,revision:request.revision,expected_revision:request.expected_revision,
    expected_projection_sha256:request.expected_projection_sha256,fenced_at:new Date(now).toISOString(),binding_version:binding.version};
   const id=commandLicenseInboxId(request.scope,request.command_id);
   attempt?.assertCurrentAuthority();
   tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.inbox).doc(id),fence);
   tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc('fenced_'+id),{event:'LICENSE_FENCED',scope:request.scope,commandId:request.command_id,bodySha256,fence});
   authorizeLicenseSnapshot(snapshot,request.scope,principal,this.now(nowMs));attempt?.assertCurrentAuthority();
   return {outcome:'FENCED',receipt:null,current,fence};
  });
 }
 async receipt(input:CommandLicenseReceiptRequest,principal:CommandLicensePrincipal,nowMs:number,attempt?:CommandLicenseAttempt):Promise<CommandLicenseResult>{
  const request=parseCommandLicenseReceiptBody(Buffer.from(JSON.stringify(input),'utf8')),db=this.database();
  return db.runTransaction(async tx=>{
   const snapshot=await this.snapshot(tx,db,request.scope,request.command_id,null,principal,nowMs,attempt);
   attempt?.assertCurrentAuthority();
   return evaluateLicenseReceipt(snapshot,request,principal,this.now(nowMs));
  });
 }
 /** Private operator procedure; this method is never exposed on the S2S or
  * browser router. expectedVersion=0 proves absence; dryRun performs no writes. */
 async configureBinding(input:CommandLicenseBindingInput,expectedVersion:number,actor:CommandLicenseAdminActor,dryRun=false):Promise<{changed:boolean;binding:CommandLicenseWriteBinding}>{
  if(!isCommandLicenseBindingInput(input)||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion===Number.MAX_SAFE_INTEGER||typeof dryRun!=='boolean'||!isCommandLicenseAdminActor(actor))return licenseDomainFailure('COMMAND_LICENSE_ADMIN_INVALID',400);
  const db=this.database();
  return db.runTransaction(async tx=>{
   const scope=input.scope,now=this.now(0),refs=[db.collection('tenants').doc(scope.local_tenant_id),db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(scope.local_tenant_id),db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(scope.local_tenant_id)],rows=await tx.getAll(...refs),tenant=rows[0].data(),previous=rows[1].exists?rows[1].data():null,state=rows[2].exists?rows[2].data():null;
   if(!licenseObject(tenant)||tenant.id!==scope.local_tenant_id||tenant.tenantId!==undefined&&tenant.tenantId!==scope.local_tenant_id)return licenseDomainFailure('COMMAND_LICENSE_TENANT_UNAVAILABLE',403);
   if(previous===null?expectedVersion!==0:!validLicenseWriteBinding(previous)||previous.version!==expectedVersion||!licenseScopeEqual(previous.scope,scope)||input.generation<previous.generation)return licenseDomainFailure('COMMAND_LICENSE_BINDING_CONFLICT');
   if(previous&&validLicenseWriteBinding(previous)&&previous.lifecyclePolicy&&input.lifecyclePolicy&&previous.lifecyclePolicy.policyId===input.lifecyclePolicy.policyId&&(input.lifecyclePolicy.policyVersion<previous.lifecyclePolicy.policyVersion||input.lifecyclePolicy.policyVersion===previous.lifecyclePolicy.policyVersion&&licenseHash(input.lifecyclePolicy)!==licenseHash(previous.lifecyclePolicy)))return licenseDomainFailure('COMMAND_LICENSE_LIFECYCLE_POLICY_CONFLICT');
   if(state!==null&&(!validLicenseState(state)||!licenseScopeEqual(state.scope,scope)||!licensePlanEqual(state.planBinding,input.planBinding)))return licenseDomainFailure('COMMAND_LICENSE_BINDING_CONFLICT');
   const binding:CommandLicenseWriteBinding={scope:{...scope},version:expectedVersion+1,generation:input.generation,keyIds:[...input.keyIds],enabled:input.enabled,expiresAt:input.expiresAt,planBinding:{...input.planBinding},updatedAt:new Date(now).toISOString(),updatedBy:actor.id,approvalReference:actor.approvalReference,...(input.lifecyclePolicy?{lifecyclePolicy:input.lifecyclePolicy}:{})};
   if(!validLicenseWriteBinding(binding)||binding.enabled&&Date.parse(binding.expiresAt)<=now)return licenseDomainFailure('COMMAND_LICENSE_ADMIN_INVALID',400);
   if(previous&&validLicenseWriteBinding(previous)&&licenseHash(previous.keyIds.slice().sort())!==licenseHash(binding.keyIds.slice().sort())&&binding.generation===previous.generation)return licenseDomainFailure('COMMAND_LICENSE_KEY_GENERATION_CONFLICT');
   if(!dryRun){tx.set(refs[1],binding);tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc('binding_'+licenseHash([scope.local_tenant_id,binding.version])),{event:'LICENSE_BINDING_CONFIGURED',scope,version:binding.version,generation:binding.generation,enabled:binding.enabled,actor:actor.id,approvalReference:actor.approvalReference,at:binding.updatedAt});}
   return {changed:!dryRun,binding};
  });
 }
 async configureAdoption(input:CommandLicenseAdoptionInput,expectedVersion:number,actor:CommandLicenseAdminActor,dryRun=false):Promise<{changed:boolean;adoption:CommandLicenseAdoption}>{
  if(!isCommandLicenseAdoptionInput(input)||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion===Number.MAX_SAFE_INTEGER||typeof dryRun!=='boolean'||!isCommandLicenseAdminActor(actor))return licenseDomainFailure('COMMAND_LICENSE_ADMIN_INVALID',400);
  const db=this.database();
  return db.runTransaction(async tx=>{
   const scope=input.scope,now=this.now(0),ref=db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(scope,input.id)),rows=await tx.getAll(db.collection('tenants').doc(scope.local_tenant_id),db.collection(COMMAND_LICENSE_COLLECTIONS.bindings).doc(scope.local_tenant_id),db.collection(COMMAND_LICENSE_COLLECTIONS.state).doc(scope.local_tenant_id),db.collection('subscriptions').doc(scope.local_tenant_id),ref);
   const tenant=rows[0].data(),binding=rows[1].data(),state=rows[2].exists?rows[2].data():null,subscription=rows[3].exists?rows[3].data():null,previous=rows[4].exists?rows[4].data():null;
   if(!licenseObject(tenant)||tenant.id!==scope.local_tenant_id||tenant.tenantId!==undefined&&tenant.tenantId!==scope.local_tenant_id||!validLicenseWriteBinding(binding)||!licenseScopeEqual(binding.scope,scope)||!binding.enabled||Date.parse(binding.expiresAt)<=now||!licensePlanEqual(binding.planBinding,input.planBinding))return licenseDomainFailure('COMMAND_LICENSE_SCOPE_DENIED',403);
   if(previous===null?expectedVersion!==0:!validLicenseAdoption(previous)||previous.version!==expectedVersion||previous.state==='CONSUMED'||!licenseScopeEqual(previous.scope,scope))return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_CONFLICT');
   if(state!==null||subscription===null||licenseProjectionFingerprint(subscription)!==input.expectedProjectionSha256)return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_INVALID');
   const sub=subscription as unknown as Subscription,plan=getVersionedPlanDefinition({version:input.planBinding.catalog_version,sha256:input.planBinding.catalog_sha256},input.planBinding.local_plan_code);
   if(sub.source!==undefined||sub.tenantId!==scope.local_tenant_id||sub.status!=='ACTIVE'||Date.parse(sub.periodStart)>now||Date.parse(sub.periodEnd)<=now||sub.planCode!==plan.code||sub.effectiveLimits&&Object.entries(sub.effectiveLimits).some(([k,v])=>!Object.hasOwn(plan.limits,k)||plan.limits[k]!==v))return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_INVALID');
   const adoption:CommandLicenseAdoption={id:input.id,scope:{...scope},version:expectedVersion+1,state:'APPROVED',licenseId:input.licenseId,planBinding:{...input.planBinding},expectedProjectionSha256:input.expectedProjectionSha256,approvedBy:actor.id,approvalReference:actor.approvalReference,approvedAt:new Date(now).toISOString(),expiresAt:input.expiresAt,consumedByCommandId:null,consumedAt:null};
   if(!validLicenseAdoption(adoption)||Date.parse(adoption.expiresAt)<=now)return licenseDomainFailure('COMMAND_LICENSE_ADMIN_INVALID',400);
   if(!dryRun){tx.set(ref,adoption);tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc('adoption_'+licenseHash([scope,input.id,adoption.version])),{event:'LICENSE_ADOPTION_APPROVED',scope,adoptionId:input.id,version:adoption.version,actor:actor.id,approvalReference:actor.approvalReference,at:adoption.approvedAt});}
   return {changed:!dryRun,adoption};
  });
 }
 async revokeAdoption(scope:CommandLicenseScope,id:string,expectedVersion:number,actor:CommandLicenseAdminActor,dryRun=false):Promise<{changed:boolean;adoption:CommandLicenseAdoption}>{
  if(!validLicenseScope(scope)||!licenseId(id)||!Number.isSafeInteger(expectedVersion)||expectedVersion<1||expectedVersion===Number.MAX_SAFE_INTEGER||typeof dryRun!=='boolean'||!isCommandLicenseAdminActor(actor))return licenseDomainFailure('COMMAND_LICENSE_ADMIN_INVALID',400);
  const db=this.database();
  return db.runTransaction(async tx=>{
   const ref=db.collection(COMMAND_LICENSE_COLLECTIONS.adoptions).doc(commandLicenseAdoptionId(scope,id)),row=await tx.get(ref),old=row.data();
   if(!validLicenseAdoption(old)||!licenseScopeEqual(old.scope,scope)||old.version!==expectedVersion||old.state==='CONSUMED')return licenseDomainFailure('COMMAND_LICENSE_ADOPTION_CONFLICT');
   const adoption:CommandLicenseAdoption={...old,version:old.version+1,state:'REVOKED'};
   if(!dryRun){tx.set(ref,adoption);tx.create(db.collection(COMMAND_LICENSE_COLLECTIONS.audit).doc('adoption_'+licenseHash([scope,id,adoption.version])),{event:'LICENSE_ADOPTION_REVOKED',scope,adoptionId:id,version:adoption.version,actor:actor.id,approvalReference:actor.approvalReference,at:new Date(this.now(0)).toISOString()});}
   return {changed:!dryRun,adoption};
  });
 }
}

export class FirestoreCommandLicenseNonceStore implements CommandLicenseNonceStore {
 constructor(private readonly database:()=>Firestore=defaultDb){}
 async claim(bindingId:string,nonce:string,acceptedAtMs:number,retainUntilMs:number):Promise<boolean>{
  if(!licenseSha(bindingId)||!/^[a-f0-9]{32}$/.test(nonce)||!Number.isSafeInteger(acceptedAtMs)||!Number.isSafeInteger(retainUntilMs)||retainUntilMs<acceptedAtMs+330000)return licenseDomainFailure('COMMAND_LICENSE_AUTH_DENIED',401);
  const ref=this.database().collection(COMMAND_LICENSE_COLLECTIONS.nonces).doc(licenseHash([bindingId,nonce]));
  try{await ref.create({bindingId,acceptedAt:Timestamp.fromMillis(acceptedAtMs),expiresAt:Timestamp.fromMillis(retainUntilMs)});return true;}catch(error){if(error&&typeof error==='object'&&'code' in error&&(error.code===6||error.code==='already-exists'))return false;throw error;}
 }
}
