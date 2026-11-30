import { createHash, randomUUID } from 'node:crypto';
import { ApplicationError } from '../infrastructure/errors';
import { TenantContext } from '../types/contracts';
import { CatalogRepository } from './contracts';
import { CatalogItem, CreateCatalogItemInput, UpdateCatalogItemInput } from './model';
import {assertCrmRevision,crmId,crmInput,definedFields,nextCrmRevision} from '../infrastructure/crmWrites';

function requireTenant(context: TenantContext): string {
  const tenantId = context.tenantId?.trim();
  if (!tenantId) {
    throw new ApplicationError({
      category: 'FORBIDDEN',
      code: 'TENANT_CONTEXT_REQUIRED',
      message: 'Tenant context is required.',
    });
  }
  return tenantId;
}

function validateName(name: string): string {
  const value = typeof name==='string'?name.trim():'';
  if (!value || value.length > 160) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'CATALOG_NAME_INVALID',
      message: 'Catalog item name is invalid.',
    });
  }
  return value;
}
function optionalText(value:unknown,max:number):string|undefined{
  if(value===undefined||value===null)return undefined;
  if(typeof value!=='string'||value.length>max)throw new ApplicationError({category:'VALIDATION',code:'CATALOG_FIELDS_INVALID',message:'Invalid catalog fields.'});
  return value.trim()||undefined;
}
export function catalogRequestKey(value:unknown):string{
  if(typeof value!=='string'||!/^[-A-Za-z0-9_]{8,128}$/.test(value))
    throw new ApplicationError({category:'VALIDATION',code:'CATALOG_IDEMPOTENCY_REQUIRED',message:'A valid request key is required.'});
  return value;
}

function validatePrice(priceMinor: number | undefined | null): number | undefined {
  if (priceMinor === undefined || priceMinor === null) return undefined;
  if (!Number.isSafeInteger(priceMinor) || priceMinor < 0) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'CATALOG_PRICE_INVALID',
      message: 'Catalog item price is invalid.',
    });
  }
  return priceMinor;
}

export class CatalogService {
  constructor(private readonly repository: CatalogRepository) {}

  list(context: TenantContext): Promise<CatalogItem[]> {
    return this.repository.listByTenant(requireTenant(context));
  }

  async get(context: TenantContext, id: string): Promise<CatalogItem> {
    const item = await this.repository.findById(requireTenant(context), crmId(id));
    if (!item) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'CATALOG_ITEM_NOT_FOUND',
        message: 'Catalog item not found.',
      });
    }
    return item;
  }

  create(context: TenantContext, input: CreateCatalogItemInput): Promise<CatalogItem> {
    const tenantId = requireTenant(context);
    crmInput(input,['type','name','description','active','priceMinor','externalRef','idempotencyKey']);
    if (input.type !== 'PRODUCT' && input.type !== 'SERVICE') {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'CATALOG_TYPE_INVALID',
        message: 'Catalog item type is invalid.',
      });
    }
    if(input.active!==undefined&&typeof input.active!=='boolean')throw new ApplicationError({category:'VALIDATION',code:'CATALOG_FIELDS_INVALID',message:'Invalid catalog fields.'});
    const key=input.idempotencyKey===undefined?undefined:catalogRequestKey(input.idempotencyKey);
    const fields=definedFields({type:input.type,name:validateName(input.name),description:optionalText(input.description,4000),
      active:input.active??true,priceMinor:validatePrice(input.priceMinor),currency:'BRL' as const,externalRef:optionalText(input.externalRef,200)});
    const now = new Date().toISOString();
    return this.repository.create(definedFields({
      id: key?'catalog_'+createHash('sha256').update(JSON.stringify([tenantId,key])).digest('hex'):randomUUID(),
      tenantId,
      ...fields,
      createdAt: now,
      updatedAt: now,
      ...(context.userId?{createdBy:context.userId,updatedBy:context.userId}:{}),
      ...(key?{creationFingerprint:createHash('sha256').update(JSON.stringify(fields)).digest('hex')}:{})
    }),context);
  }

  async update(context: TenantContext, id: string, input: UpdateCatalogItemInput): Promise<CatalogItem> {
    const tenantId = requireTenant(context);
    crmInput(input,['name','description','active','priceMinor','externalRef','expectedUpdatedAt']);
    if(input.active!==undefined&&typeof input.active!=='boolean')throw new ApplicationError({category:'VALIDATION',code:'CATALOG_FIELDS_INVALID',message:'Invalid catalog fields.'});
    const current = await this.repository.findById(tenantId, crmId(id));
    if (!current) {
      throw new ApplicationError({
        category: 'NOT_FOUND',
        code: 'CATALOG_ITEM_NOT_FOUND',
        message: 'Catalog item not found.',
      });
    }

    assertCrmRevision(current,input.expectedUpdatedAt);
    const updated: CatalogItem = definedFields({
      ...current,
      name: input.name === undefined ? current.name : validateName(input.name),
      description: input.description === undefined ? current.description : optionalText(input.description,4000),
      active: input.active ?? current.active,
      priceMinor: input.priceMinor === undefined ? current.priceMinor : validatePrice(input.priceMinor),
      externalRef: input.externalRef === undefined ? current.externalRef : optionalText(input.externalRef,200),
      updatedAt: nextCrmRevision(current),
      ...(context.userId?{updatedBy:context.userId}:{}),
    });
    return this.repository.update(updated,current,context);
  }
}
