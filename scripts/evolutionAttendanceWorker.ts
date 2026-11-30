import {geminiRuntimeSecret} from '../src/ai/geminiRuntimeSecret';
import {createEvolutionAttendanceRuntime} from '../src/channels/evolutionAttendanceRuntime';
import {recoverEvolutionOnly} from '../src/channels/evolutionAttendanceStore';
import {EvolutionCoreDraftAuthority} from '../src/governance/evolutionCoreDraft';
import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../src/infrastructure/firebaseAdmin';
import {createFulfillmentRuntime} from '../src/fulfillment/runtime';
async function main(){
 const args=process.argv.slice(2);
 if(args.length){
  if(args.length!==2||args[0]!=='--recover-only')throw Error('EVOLUTION_WORKER_ARGUMENTS_INVALID');
  const recovered=await recoverEvolutionOnly(args[1]);
  console.info(JSON.stringify({event:'evolution_recovery_only_completed',recovered}));return;
 }
 if(process.env.EVOLUTION_ATTENDANCE_ENABLED!=='true'){
  console.info('evolution_attendance_disabled');return;
 }
 // Reject an invalid configured source before constructing the live runtime.
 // The router reads the same private mount without exporting its value.
 geminiRuntimeSecret(process.env);
 const core=await EvolutionCoreDraftAuthority.fromWorkerEnvironment(process.env);
 const worker=createEvolutionAttendanceRuntime(process.env,core??undefined);
 const result=await worker.runOnce(10);
 console.info(JSON.stringify({event:'evolution_attendance_cycle_completed',...result}));
 if(core){
  const release=await core.runProductionRelease(getFirestore(ensureFirebaseAdminApp()),createFulfillmentRuntime().adapters,Date.now(),10);
  console.info(JSON.stringify({event:'evolution_production_release_cycle_completed',...release}));
  const recovery=await core.runRecovery(getFirestore(ensureFirebaseAdminApp()),Date.now(),10);
  console.info(JSON.stringify({event:'evolution_recovery_prepare_cycle_completed',...recovery}));
  if(release.failed||recovery.failed)process.exitCode=1;
 }
 if(result.failed||result.uncertain)process.exitCode=1;
}
main().catch(()=>{console.error('evolution_attendance_cycle_failed');process.exitCode=1;});
