import {openSync,closeSync,fstatSync,readFileSync,constants} from 'node:fs';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {ApplicationError} from '../src/infrastructure/errors';
import {NFCoreBridge,fiscalError,type FiscalKind} from '../src/fiscal/nfcoreBridge';
import {FirestoreNFCoreJournal,NFCoreReadinessService,validateSourceSelector,type FiscalSourceSelector} from '../src/fiscal/nfcoreJournal';
import type {FiscalSourceDomain} from '../src/fiscal/nfcoreSource';

function configured(name:string):string{
 const value=process.env[name];if(!value||value.trim()!==value)return fiscalError('NFCORE_CONFIGURATION_REQUIRED');return value;
}
function loadSecret():string{
 // Dedicated operator-mounted credential file. No secret in args, UI or logs.
 const fd=openSync(configured('NFCORE_BRIDGE_SECRET_FILE'),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const stat=fstatSync(fd);
  if(!stat.isFile()||stat.size<32||stat.size>4097||(stat.mode&0o077)!==0)return fiscalError('NFCORE_CREDENTIAL_FILE_INVALID');
  return readFileSync(fd,'utf8').trim();
 }finally{closeSync(fd);}
}
async function main(){
 if(process.env.NFCORE_READINESS_ENABLED!=='true'){console.info('NFCORE_READINESS_DISABLED');return;}
 // Read-only provider access; no issuance/reconciliation mutation is wired here.
 const scope={tenantId:configured('NFCORE_BRIDGE_TENANT_ID'),unitId:configured('NFCORE_BRIDGE_UNIT_ID')};
 const selector:FiscalSourceSelector={...scope,domain:configured('NFCORE_SOURCE_DOMAIN') as FiscalSourceDomain,recordId:configured('NFCORE_SOURCE_RECORD_ID')};
 validateSourceSelector(selector);
 const bridge=new NFCoreBridge({origin:configured('NFCORE_BRIDGE_ORIGIN'),scope,credentialId:configured('NFCORE_BRIDGE_CREDENTIAL_ID'),secret:loadSecret()});
 const municipality=process.env.NFCORE_MUNICIPALITY_IBGE_CODE;
 const service=new NFCoreReadinessService(new FirestoreNFCoreJournal(getFirestore(ensureFirebaseAdminApp())),bridge);
 const result=await service.inspect(selector,{documentKind:configured('NFCORE_DOCUMENT_KIND') as FiscalKind,stateCode:configured('NFCORE_STATE_CODE'),...(municipality?{municipalityIbgeCode:municipality}:{})});
 console.info(JSON.stringify({event:'nfcore_readiness_observed',readiness:result.receipt.readiness,automaticIssuanceAuthorized:false}));
}
main().catch((error:unknown)=>{console.error(error instanceof ApplicationError?error.code:'NFCORE_READINESS_FAILED');process.exitCode=1;});
