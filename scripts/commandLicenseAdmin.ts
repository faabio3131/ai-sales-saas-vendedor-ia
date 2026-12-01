import {runCommandLicenseAdmin,commandLicenseAdminErrorCode} from '../src/command/licenseAdmin';

async function main(){
 const result=await runCommandLicenseAdmin(process.argv.slice(2));
 console.info('help' in result?result.help:JSON.stringify(result));
}
main().catch((error:unknown)=>{console.error(commandLicenseAdminErrorCode(error));process.exitCode=1;});
