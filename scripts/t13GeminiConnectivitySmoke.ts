import {scopeId} from '../src/plans/quotaModel';
import {runGeminiOperationalSmoke} from '../src/operations/geminiOperationalSmoke';

async function main(){
 if(process.argv.length!==2)throw Error('GEMINI_SMOKE_ARGUMENTS_INVALID');
 const tenant=process.env.COGNITIVE_SMOKE_TENANT_ID;
 if(!scopeId(tenant))throw Error('C05_SMOKE_TENANT_REQUIRED');
 const report=await runGeminiOperationalSmoke(tenant);
 console.log(JSON.stringify({event:'T13_GEMINI_REAL_SMOKE_PASS',...report}));
}
main().catch(()=>{console.error('T13_GEMINI_REAL_SMOKE_FAIL');process.exitCode=1;});
