import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {reconcileStaleAIQuota} from '../src/ai/quotaReconciliation';
async function main(){
 if(process.argv.length!==2)throw Error('C05_RECONCILIATION_ARGUMENTS_INVALID');
 if(process.env.COGNITIVE_QUOTA_RECONCILIATION_ENABLED!=='true'){console.info('c05_reconciliation_disabled');return;}
 const result=await reconcileStaleAIQuota(getFirestore(ensureFirebaseAdminApp()),Date.now());
 console.info(JSON.stringify({event:'c05_reconciliation_cycle_completed',...result}));
 if(result.blockedOutstanding){console.error('c05_reconciliation_integrity_review_required');process.exitCode=1;}
}
main().catch(()=>{console.error('c05_reconciliation_cycle_failed');process.exitCode=1;});
