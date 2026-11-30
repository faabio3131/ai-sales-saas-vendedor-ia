import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {FirestoreEvolutionProvisioning} from '../src/channels/evolutionProvisioning';
import {createProvisioningBackend} from '../src/channels/evolutionProvisioningRuntime';
import {FirestoreBusinessProfileRepository} from '../src/business/firestoreRepository';
import {FeatureEntitlementService} from '../src/plans/service';
import {FirestoreSubscriptionRepository} from '../src/plans/firestoreRepository';

async function main(){
 if(process.env.EVOLUTION_PROVISIONING_WORKER_ENABLED!=='true'){console.info('evolution_provisioning_disabled');return;}
 const backend=await createProvisioningBackend();
 const db=getFirestore(ensureFirebaseAdminApp()),queue=new FirestoreEvolutionProvisioning(db);
 const profiles=new FirestoreBusinessProfileRepository(),plans=new FeatureEntitlementService(new FirestoreSubscriptionRepository());
 try{
  const result=await queue.runOnce(backend,async job=>{
   if(!await profiles.effective(job.tenantId,job.unitId,new Date().toISOString())||!await plans.canUse(job.tenantId,'AI_CHAT'))throw Error('EVOLUTION_PROVISION_ENTITLEMENT_DENIED');
  });
  console.info(JSON.stringify({event:'evolution_provisioning_cycle_completed',...result}));
 }finally{await db.terminate();}
}
main().catch(()=>{console.error('evolution_provisioning_cycle_failed');process.exitCode=1;});
