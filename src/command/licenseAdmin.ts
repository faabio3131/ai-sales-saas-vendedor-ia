import {getFirestore} from 'firebase-admin/firestore';
import {ensureFirebaseAdminApp} from '../infrastructure/firebaseAdmin';
import {
 COMMAND_LICENSE_LIMITS,CommandLicenseError,commandLicenseSha256,licenseExact,parseCommandLicenseJson,
 type CommandLicenseScope,
} from './licenseContract';
import {CommandLicenseDomainError,licenseHash,licenseId,validLicenseScope} from './licenseDomain';
import {
 FirestoreCommandLicenseRepository,isCommandLicenseAdminActor,isCommandLicenseBindingInput,isCommandLicenseAdoptionInput,
 type CommandLicenseAdminActor,type CommandLicenseBindingInput,type CommandLicenseAdoptionInput,
} from './licenseFirestore';
import {readCommandLicensePrivateFile} from './licenseSecurity';

export const COMMAND_LICENSE_ADMIN_SCHEMA='atendevendeia.command.license.admin.v1' as const;
export const COMMAND_LICENSE_ADMIN_USAGE=[
 'Uso: npm run command:license-admin -- --manifest /caminho/privado/manifesto.json [--dry-run | --apply]',
 'Sem opção de execução: dry-run (leituras e validações; nenhuma escrita).',
 '--apply exige COMMAND_LICENSE_ADMIN_ENABLED=true e o alvo exato do manifesto.',
 'Operações: configure_binding, configure_adoption, revoke_adoption.',
 'Nenhum segredo deve ser passado em argumentos ou incluído no manifesto.',
].join('\n');

interface CommandLicenseAdminTarget {project_id:string;emulator_host:'127.0.0.1:8089'|null;}
interface CommandLicenseAdminBase {
 schema_version:typeof COMMAND_LICENSE_ADMIN_SCHEMA;target:CommandLicenseAdminTarget;
 actor:CommandLicenseAdminActor;expected_version:number;
}
export type CommandLicenseAdminManifest=CommandLicenseAdminBase&(
 {operation:'configure_binding';input:CommandLicenseBindingInput}|
 {operation:'configure_adoption';input:CommandLicenseAdoptionInput}|
 {operation:'revoke_adoption';input:{scope:CommandLicenseScope;id:string}}
);
export interface CommandLicenseAdminSummary {
 event:'command_license_admin';operation:CommandLicenseAdminManifest['operation'];mode:'DRY_RUN'|'APPLY';
 committed:boolean;expected_version:number;candidate_version:number;target_project_id:string;
 manifest_sha256:string;candidate_sha256:string;
 binding_enabled?:boolean;key_generation?:number;adoption_state?:'APPROVED'|'CONSUMED'|'REVOKED';
}
type AdminRepository=Pick<FirestoreCommandLicenseRepository,'configureBinding'|'configureAdoption'|'revokeAdoption'>;
export interface CommandLicenseAdminDependencies {
 repository?:(env:NodeJS.ProcessEnv,target:CommandLicenseAdminTarget)=>AdminRepository;
 readPrivateFile?:(path:unknown,min:number,max:number)=>Buffer;
}
const fail=(code:string):never=>{throw new CommandLicenseError(code,400);};

/** The manifest authorizes one scope, operation and expected version. It cannot
 * provision tenants, accept a batch, replace paid delivery or supply secrets. */
export function parseCommandLicenseAdminManifest(raw:Buffer):CommandLicenseAdminManifest {
 let value:unknown;
 try{value=parseCommandLicenseJson(raw,COMMAND_LICENSE_LIMITS.maxBodyBytes);}catch{return fail('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');}
 if(!licenseExact(value,['schema_version','operation','target','actor','expected_version','input'])||value.schema_version!==COMMAND_LICENSE_ADMIN_SCHEMA||
  !licenseExact(value.target,['project_id','emulator_host'])||typeof value.target.project_id!=='string'||!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(value.target.project_id)||
  (value.target.emulator_host!==null&&value.target.emulator_host!=='127.0.0.1:8089')||!isCommandLicenseAdminActor(value.actor)||
  !Number.isSafeInteger(value.expected_version)||Number(value.expected_version)<0||Number(value.expected_version)>=Number.MAX_SAFE_INTEGER)
  return fail('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');
 const valid=value.operation==='configure_binding'?isCommandLicenseBindingInput(value.input):
  value.operation==='configure_adoption'?isCommandLicenseAdoptionInput(value.input):
  value.operation==='revoke_adoption'&&Number(value.expected_version)>0&&licenseExact(value.input,['scope','id'])&&validLicenseScope(value.input.scope)&&licenseId(value.input.id);
 if(!valid)return fail('COMMAND_LICENSE_ADMIN_MANIFEST_INVALID');
 return value as unknown as CommandLicenseAdminManifest;
}

export function parseCommandLicenseAdminArgs(argv:string[]):{help:true}|{help:false;path:string;apply:boolean}{
 if(argv.length===1&&argv[0]==='--help')return {help:true};
 let path:string|undefined,mode:'dry'|'apply'|undefined;
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];
  if(arg==='--manifest'&&path===undefined){path=argv[++i];if(!path||path.startsWith('--'))return fail('COMMAND_LICENSE_ADMIN_ARGUMENTS_INVALID');}
  else if((arg==='--apply'||arg==='--dry-run')&&mode===undefined)mode=arg==='--apply'?'apply':'dry';
  else return fail('COMMAND_LICENSE_ADMIN_ARGUMENTS_INVALID');
 }
 if(path===undefined)return fail('COMMAND_LICENSE_ADMIN_ARGUMENTS_INVALID');
 return {help:false,path,apply:mode==='apply'};
}

function validateTarget(target:CommandLicenseAdminTarget,env:NodeJS.ProcessEnv):void {
 if(env.FIREBASE_PROJECT_ID!==target.project_id)return fail('COMMAND_LICENSE_ADMIN_TARGET_INVALID');
 if(target.emulator_host!==null){
  if(target.project_id!=='demo-atendevende-t10'||env.FIRESTORE_EMULATOR_HOST!==target.emulator_host||env.NODE_ENV!=='test'||env.GOOGLE_APPLICATION_CREDENTIALS!==undefined)
   return fail('COMMAND_LICENSE_ADMIN_TARGET_INVALID');
 }else if(env.FIRESTORE_EMULATOR_HOST!==undefined||target.project_id.startsWith('demo-'))return fail('COMMAND_LICENSE_ADMIN_TARGET_INVALID');
}

function defaultRepository(env:NodeJS.ProcessEnv,target:CommandLicenseAdminTarget):AdminRepository{
 return new FirestoreCommandLicenseRepository(()=>{
  const app=ensureFirebaseAdminApp(env);
  // A previously initialized SDK must not silently select another project.
  if(app.options.projectId!==target.project_id)return fail('COMMAND_LICENSE_ADMIN_TARGET_INVALID');
  return getFirestore(app);
 });
}

/** This entrypoint is private to the operator process. The HTTP composition
 * never imports it. Every repository call receives dryRun explicitly. */
export async function runCommandLicenseAdmin(
 argv:string[],env:NodeJS.ProcessEnv=process.env,dependencies:CommandLicenseAdminDependencies={},
):Promise<CommandLicenseAdminSummary|{help:string}> {
 const args=parseCommandLicenseAdminArgs(argv);
 if(args.help)return {help:COMMAND_LICENSE_ADMIN_USAGE};
 const read=dependencies.readPrivateFile??readCommandLicensePrivateFile;
 let raw:Buffer;
 try{raw=read(args.path,2,COMMAND_LICENSE_LIMITS.maxBodyBytes);}catch{return fail('COMMAND_LICENSE_ADMIN_FILE_INVALID');}
 const manifest=parseCommandLicenseAdminManifest(raw);
 validateTarget(manifest.target,env);
 if(args.apply&&env.COMMAND_LICENSE_ADMIN_ENABLED!=='true')return fail('COMMAND_LICENSE_ADMIN_DISABLED');
 const repository=(dependencies.repository??defaultRepository)(env,manifest.target),dryRun=!args.apply;
 const common={event:'command_license_admin' as const,operation:manifest.operation,mode:dryRun?'DRY_RUN' as const:'APPLY' as const,
  expected_version:manifest.expected_version,target_project_id:manifest.target.project_id,manifest_sha256:commandLicenseSha256(raw)};
 if(manifest.operation==='configure_binding'){
  const result=await repository.configureBinding(manifest.input,manifest.expected_version,manifest.actor,dryRun);
  return {...common,committed:result.changed,candidate_version:result.binding.version,candidate_sha256:licenseHash(result.binding),binding_enabled:result.binding.enabled,key_generation:result.binding.generation};
 }
 const result=manifest.operation==='configure_adoption'?
  await repository.configureAdoption(manifest.input,manifest.expected_version,manifest.actor,dryRun):
  await repository.revokeAdoption(manifest.input.scope,manifest.input.id,manifest.expected_version,manifest.actor,dryRun);
 return {...common,committed:result.changed,candidate_version:result.adoption.version,candidate_sha256:licenseHash(result.adoption),adoption_state:result.adoption.state};
}

/** Print only known codes. ADC paths, manifest contents, customer identifiers,
 * stack traces and provider diagnostics must not be emitted by the CLI. */
export function commandLicenseAdminErrorCode(error:unknown):string {
 if((error instanceof CommandLicenseDomainError||error instanceof CommandLicenseError)&&/^COMMAND_LICENSE_[A-Z_]{1,80}$/.test(error.code))return error.code;
 return 'COMMAND_LICENSE_ADMIN_FAILED';
}
