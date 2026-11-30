import {openSync,closeSync,fstatSync,readFileSync,constants} from 'node:fs';
import {isAbsolute} from 'node:path';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {requireBusinessAdmin,requireBusinessScope} from '../business/service';
import type {TenantContext} from '../types/contracts';
import {assertBridgeScope,NFCoreBridge,fiscalError} from './nfcoreBridge';
import {FirestoreNFCoreJournal,NFCoreGovernedSalePreparationService} from './nfcoreJournal';
import {FiscalWorkspaceService} from './nfcoreWorkspace';

function configured(env:NodeJS.ProcessEnv,name:string):string{
 const value=env[name];if(!value||value.trim()!==value)return fiscalError('NFCORE_CONFIGURATION_REQUIRED');return value;
}
function loadSecret(path:string):string{
 if(!isAbsolute(path)||process.platform==='win32'||!constants.O_NOFOLLOW||!constants.O_NONBLOCK)return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');
 let fd:number;
 try{fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}catch{return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');}
 try{
  const st=fstatSync(fd);
  if(!st.isFile()||st.size<32||st.size>4097||(st.mode&0o077)!==0||st.nlink!==1||
   typeof process.getuid!=='function'||st.uid!==process.getuid())return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');
  const value=readFileSync(fd,'utf8').trim();
  if(Buffer.byteLength(value)>4096)return fiscalError('NFCORE_PRIVATE_FILE_INVALID','FORBIDDEN');
  return value;
 }finally{closeSync(fd);}
}
/** Explicit single scoped workload grant; no UI-provided secret, origin or scope override. */
export function fiscalWorkspaceScope(ctx:TenantContext,env=process.env){
 requireBusinessAdmin(ctx);
 if(env.NFCORE_GOVERNED_UI_ENABLED!=='true'||env.NFCORE_SALES_GOVERNANCE_ENABLED!=='true'||
  env.NFCORE_SALES_PREPARATION_ENABLED==='true')return null;
 const scope={tenantId:configured(env,'NFCORE_BRIDGE_TENANT_ID'),unitId:configured(env,'NFCORE_BRIDGE_UNIT_ID')};
 assertBridgeScope(scope);requireBusinessScope(ctx,scope.unitId);
 // Never reveal another tenant's configured binding.
 return ctx.tenantId===scope.tenantId?scope:null;
}
export function fiscalWorkspaceRuntime(ctx:TenantContext,unitId:string,env=process.env):FiscalWorkspaceService{
 const scope=fiscalWorkspaceScope(ctx,env);
 if(!scope||scope.unitId!==unitId)return fiscalError('NFCORE_WORKSPACE_SCOPE_DENIED','FORBIDDEN');
 const bridge=new NFCoreBridge({origin:configured(env,'NFCORE_BRIDGE_ORIGIN'),scope,
  credentialId:configured(env,'NFCORE_BRIDGE_CREDENTIAL_ID'),secret:loadSecret(configured(env,'NFCORE_BRIDGE_SECRET_FILE')),
  governedSalesEnabled:true});
 const journal=new FirestoreNFCoreJournal(getFirestore(ensureFirebaseAdminApp()));
 return new FiscalWorkspaceService(scope,journal,bridge,new NFCoreGovernedSalePreparationService(journal,bridge));
}
