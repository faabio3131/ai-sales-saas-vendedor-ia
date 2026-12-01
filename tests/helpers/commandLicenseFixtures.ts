import {randomBytes,randomUUID} from 'node:crypto';
import {
 ATENDE_LICENSE_ACK_SCHEMA,ATENDE_LICENSE_APPLY_SCHEMA,ATENDE_LICENSE_PRODUCT_CODE,ATENDE_LICENSE_RECEIPT_SCHEMA,ATENDE_LICENSE_RESULT_SCHEMA,
 canonicalLicenseJson,hashLicenseBody,type AtendeLicenseAck,type AtendeLicenseApplyCommand,type AtendeLicenseReceiptQuery,type AtendeLicenseResult,
} from '../../src/commandLicense/contract';
import {T12_PLAN_CATALOG_V1_REFERENCE} from '../../src/plans/versionedCatalog';
import {buildCommandLicenseSubscription,commandLicenseProjectionHash,type CommandLicenseBindingInput} from '../../src/commandLicense/model';
import type {CommandLicenseAttempt} from '../../src/commandLicense/firestoreStore';

export const LICENSE_FIXTURE_NOW=Date.parse('2026-12-01T12:00:00.000Z');
export function licenseFixtureCommand(now=LICENSE_FIXTURE_NOW):AtendeLicenseApplyCommand {
 return {schema_version:ATENDE_LICENSE_APPLY_SCHEMA,product_code:ATENDE_LICENSE_PRODUCT_CODE,command_id:randomUUID(),license_id:randomUUID(),
  scope:{command_tenant_id:'default',command_product_id:randomUUID(),command_source_id:randomUUID(),customer_id:randomUUID(),
   customer_binding_id:randomUUID(),subscription_id:randomUUID(),local_tenant_id:'c04_'+randomUUID().replaceAll('-',''),write_binding_id:randomUUID(),binding_generation:1},
  revision:1,expected_revision:0,expected_projection_sha256:null,adoption_reference:null,
  plan_binding:{mapping_id:randomUUID(),mapping_revision:1,offer_code:'ATENDE_BASIC',offer_revision:1,plan_code:'BASIC',
   catalog_version:T12_PLAN_CATALOG_V1_REFERENCE.version,catalog_sha256:T12_PLAN_CATALOG_V1_REFERENCE.sha256},
  period_start:new Date(now-3600_000).toISOString(),period_end:new Date(now+86400_000).toISOString(),
  settlement_reference:{evidence_id:randomUUID(),invoice_id:randomUUID(),observed_at:new Date(now-60_000).toISOString(),expires_at:new Date(now+600_000).toISOString()},
 };
}
export function licenseFixtureBinding(command:AtendeLicenseApplyCommand,now=LICENSE_FIXTURE_NOW):CommandLicenseBindingInput {
 return {scope:command.scope,enabled:true,keyIds:['license_fixture_key'],expiresAt:new Date(now+365*86400_000).toISOString()};
}
export function licenseFixtureReceipt(command:AtendeLicenseApplyCommand):AtendeLicenseReceiptQuery {
 return {schema_version:ATENDE_LICENSE_RECEIPT_SCHEMA,product_code:ATENDE_LICENSE_PRODUCT_CODE,command_id:command.command_id,
  body_sha256:hashLicenseBody(canonicalLicenseJson(command)),scope:command.scope};
}
export function licenseFixtureAttempt(request:AtendeLicenseApplyCommand|AtendeLicenseReceiptQuery,now=LICENSE_FIXTURE_NOW,keyId='license_fixture_key'):CommandLicenseAttempt {
 return {identity:{tenant:request.scope.command_tenant_id,product:request.scope.command_product_id,source:request.scope.command_source_id,keyId,
  timestamp:String(Math.floor(now/1000)),nonce:randomBytes(16).toString('hex'),signature:'0'.repeat(64)},
  requestSha256:hashLicenseBody(canonicalLicenseJson(request)),assertCurrentAuthority:()=>{},
 };
}
export function licenseFixtureApplied(command:AtendeLicenseApplyCommand,now=LICENSE_FIXTURE_NOW):AtendeLicenseResult {
 const appliedAt=new Date(now).toISOString(),bodySha256=hashLicenseBody(canonicalLicenseJson(command)),projection=buildCommandLicenseSubscription(command,bodySha256,appliedAt);
 const receipt:AtendeLicenseAck={schema_version:ATENDE_LICENSE_ACK_SCHEMA,scope:command.scope,command_id:command.command_id,body_sha256:bodySha256,license_id:command.license_id,
  revision:1 as const,applied_at:appliedAt,projection_sha256:commandLicenseProjectionHash(projection)};
 return {schema_version:ATENDE_LICENSE_RESULT_SCHEMA,result:'APPLIED',scope:command.scope,command_id:command.command_id,body_sha256:bodySha256,receipt,
  current:{revision:1,projection_sha256:receipt.projection_sha256}};
}
