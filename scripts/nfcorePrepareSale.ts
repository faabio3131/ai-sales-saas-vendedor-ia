import {openSync,closeSync,fstatSync,readFileSync,constants} from 'node:fs';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {ApplicationError} from '../src/infrastructure/errors';
import {NFCoreBridge,fiscalError} from '../src/fiscal/nfcoreBridge';
import {FirestoreNFCoreJournal,NFCoreSalePreparationService,NFCoreGovernedSalePreparationService,validateSourceSelector,type FiscalSourceSelector} from '../src/fiscal/nfcoreJournal';
import type {FiscalSourceDomain} from '../src/fiscal/nfcoreSource';

function configured(name:string):string{
 const value=process.env[name];if(!value||value.trim()!==value)return fiscalError('NFCORE_CONFIGURATION_REQUIRED');return value;
}
function privateFile(name:string,min:number,max:number):string{
 const fd=openSync(configured(name),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{
  const stat=fstatSync(fd);
  if(!stat.isFile()||stat.size<min||stat.size>max||(stat.mode&0o077)!==0)return fiscalError('NFCORE_PRIVATE_FILE_INVALID');
  const content=readFileSync(fd,'utf8');
  if(Buffer.byteLength(content)>max)return fiscalError('NFCORE_PRIVATE_FILE_INVALID');
  return content;
 }finally{closeSync(fd);}
}
async function main(){
 const legacy=process.env.NFCORE_SALES_PREPARATION_ENABLED==='true',governed=process.env.NFCORE_SALES_GOVERNANCE_ENABLED==='true';
 if(legacy&&governed)return fiscalError('NFCORE_SALE_MODES_CONFLICT','FORBIDDEN');
 if(!legacy&&!governed){console.info('NFCORE_SALES_PREPARATION_DISABLED');return;}
 const scope={tenantId:configured('NFCORE_BRIDGE_TENANT_ID'),unitId:configured('NFCORE_BRIDGE_UNIT_ID')};
 const selector:FiscalSourceSelector={...scope,domain:configured('NFCORE_SOURCE_DOMAIN') as FiscalSourceDomain,recordId:configured('NFCORE_SOURCE_RECORD_ID')};
 validateSourceSelector(selector);
 const review:unknown=JSON.parse(privateFile('NFCORE_SALE_REVIEW_FILE',2,256*1024));
 const bridge=new NFCoreBridge({origin:configured('NFCORE_BRIDGE_ORIGIN'),scope,credentialId:configured('NFCORE_BRIDGE_CREDENTIAL_ID'),
  secret:privateFile('NFCORE_BRIDGE_SECRET_FILE',32,4097).trim(),salesPreparationEnabled:legacy,governedSalesEnabled:governed});
 const journal=new FirestoreNFCoreJournal(getFirestore(ensureFirebaseAdminApp()));
 const service=governed?new NFCoreGovernedSalePreparationService(journal,bridge):new NFCoreSalePreparationService(journal,bridge);
 const result=await service.prepare(selector,review);
 // No customer data, request, credentials or remote diagnostic messages in logs.
 console.info(JSON.stringify({event:'nfcore_sales_preparation',phase:result.phase,automaticIssuanceAuthorized:false}));
 if(result.phase!=='PREPARED')process.exitCode=1;
}
main().catch((error:unknown)=>{console.error(error instanceof ApplicationError?error.code:'NFCORE_SALES_PREPARATION_FAILED');process.exitCode=1;});
