import { createHash,randomUUID } from 'node:crypto';
import { CatalogRepository } from '../catalog/contracts';
import { CustomerRepository } from '../customers/contracts';
import { ApplicationError } from '../infrastructure/errors';
import { OpportunityRepository } from '../leads/contracts';
import { TenantContext } from '../types/contracts';
import { QuoteItemRepository, QuoteRepository } from './contracts';
import { CreateQuoteInput, Quote, QuoteItem, QuoteWithItems } from './model';
import {commercialScope,commercialDenied} from '../finance/commercialUnit';
import {crmId} from '../infrastructure/crmWrites';
import {isoTimestamp} from '../infrastructure/isoTimestamp';
import type {WorkspacePageInput} from '../conversations/workspacePage';

export function quoteRequestKey(value:unknown):string{
  if(typeof value!=='string'||!/^[-A-Za-z0-9_]{8,128}$/.test(value))return commercialDenied('QUOTE_IDEMPOTENCY_REQUIRED','VALIDATION');
  return value;
}
export function quoteVersion(value:unknown):number{
  if(!Number.isSafeInteger(value)||Number(value)<1)return commercialDenied('QUOTE_VERSION_REQUIRED','VALIDATION');
  return Number(value);
}

export class QuoteService {
  constructor(
    private readonly quotes: QuoteRepository,
    private readonly quoteItems: QuoteItemRepository,
    private readonly catalog: CatalogRepository,
    private readonly customers: CustomerRepository,
    private readonly opportunities: OpportunityRepository,
  ) {}

  private tenantId(context: TenantContext): string {
    const tenantId = context.tenantId?.trim();
    if (!tenantId) throw new ApplicationError({ category: 'FORBIDDEN', code: 'TENANT_CONTEXT_REQUIRED', message: 'Tenant context is required.' });
    return tenantId;
  }

  async list(context: TenantContext): Promise<Quote[]> {
    return this.quotes.listByTenant(this.tenantId(context));
  }
  async page(context:TenantContext,unitId:string,input:WorkspacePageInput){
    const scope=commercialScope(context,unitId);
    if(!this.quotes.listPageByTenant)return commercialDenied('QUOTE_PAGE_UNAVAILABLE','CONFLICT');
    return this.quotes.listPageByTenant(scope.tenantId,scope.unitId,input);
  }

  async get(context: TenantContext, quoteId: string): Promise<QuoteWithItems> {
    const tenantId = this.tenantId(context);
    const quote = await this.quotes.findById(tenantId, crmId(quoteId));
    if (!quote) throw new ApplicationError({ category: 'NOT_FOUND', code: 'QUOTE_NOT_FOUND', message: 'Quote not found.' });
    const items = await this.quoteItems.listByQuote(tenantId, quote.id);
    if(items.some(i=>i.tenantId!==tenantId||i.quoteId!==quote.id||i.unitId!==quote.unitId))return commercialDenied('QUOTE_ITEM_SOURCE_MISMATCH','CONFLICT');
    return { quote, items };
  }

  async create(context: TenantContext, input: CreateQuoteInput): Promise<QuoteWithItems> {
    const tenantId = this.tenantId(context);
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['unitId','customerId','opportunityId','items','discountMinor','validUntil','idempotencyKey'].includes(k)))
      return commercialDenied('QUOTE_FIELDS_INVALID','VALIDATION');
    const scope=this.quotes.createScoped?commercialScope(context,input.unitId):undefined;
    const requestKey=input.idempotencyKey===undefined?undefined:quoteRequestKey(input.idempotencyKey);
    if(!scope&&input.unitId!==undefined)return commercialDenied('COMMERCIAL_UNIT_AUTHORITY_REQUIRED');
    const customerId=crmId(input.customerId),opportunityId=input.opportunityId===undefined?undefined:crmId(input.opportunityId);
    if (!Array.isArray(input.items) || input.items.length === 0 || input.items.length>100) throw new ApplicationError({ category: 'VALIDATION', code: 'QUOTE_ITEMS_REQUIRED', message: 'At least one quote item is required.' });

    const customer = await this.customers.findById(tenantId, customerId);
    if (!customer) throw new ApplicationError({ category: 'NOT_FOUND', code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found.' });

    if (opportunityId) {
      const opportunity = await this.opportunities.findById(tenantId, opportunityId);
      if (!opportunity) throw new ApplicationError({ category: 'NOT_FOUND', code: 'OPPORTUNITY_NOT_FOUND', message: 'Opportunity not found.' });
      if (opportunity.customerId !== customer.id) throw new ApplicationError({ category: 'VALIDATION', code: 'QUOTE_OPPORTUNITY_CUSTOMER_MISMATCH', message: 'Opportunity does not belong to customer.' });
    }

    const quoteId = `quote_${randomUUID()}`;
    const items: QuoteItem[] = [];
    for (const inputItem of input.items) {
      if(!inputItem||typeof inputItem!=='object'||Array.isArray(inputItem)||Object.keys(inputItem).some(k=>!['catalogItemId','quantity'].includes(k)))return commercialDenied('QUOTE_FIELDS_INVALID','VALIDATION');
      const catalogItemId=crmId(inputItem.catalogItemId);
      if (!Number.isSafeInteger(inputItem.quantity) || inputItem.quantity <= 0) throw new ApplicationError({ category: 'VALIDATION', code: 'QUOTE_QUANTITY_INVALID', message: 'Quantity must be a positive integer.' });
      const catalogItem = await this.catalog.findById(tenantId, catalogItemId);
      if (!catalogItem || !catalogItem.active) throw new ApplicationError({ category: 'NOT_FOUND', code: 'CATALOG_ITEM_NOT_AVAILABLE', message: 'Catalog item is not available.' });
      if (!Number.isSafeInteger(catalogItem.priceMinor) || (catalogItem.priceMinor ?? -1) < 0) throw new ApplicationError({ category: 'VALIDATION', code: 'CATALOG_PRICE_REQUIRED', message: 'Catalog item must have a valid price.' });
      const unitPriceMinor = catalogItem.priceMinor as number;
      const totalMinor = unitPriceMinor * inputItem.quantity;
      if(!Number.isSafeInteger(totalMinor)||catalogItem.currency!=='BRL')return commercialDenied('QUOTE_AMOUNT_INVALID','VALIDATION');
      items.push({
        id: `qitem_${randomUUID()}`,
        tenantId,
        quoteId,
        itemType: catalogItem.type,
        ...(catalogItem.type==='PRODUCT'?{productId:catalogItem.id}:{serviceId:catalogItem.id}),
        ...(scope?{unitId:scope.unitId}:{}),
        descriptionSnapshot: catalogItem.name,
        quantity: inputItem.quantity,
        unitPriceMinor,
        totalMinor,
      });
    }

    const subtotalMinor = items.reduce((sum, item) => sum + item.totalMinor, 0);
    const discountMinor = input.discountMinor ?? 0;
    if (!Number.isSafeInteger(subtotalMinor)||!Number.isSafeInteger(discountMinor) || discountMinor < 0 || discountMinor > subtotalMinor) {
      throw new ApplicationError({ category: 'VALIDATION', code: 'QUOTE_DISCOUNT_INVALID', message: 'Discount is invalid.' });
    }
    const validUntil=input.validUntil===undefined?undefined:isoTimestamp(input.validUntil,'QUOTE_VALID_UNTIL_INVALID');

    const now = new Date().toISOString();
    const quote: Quote = {
      id: quoteId,
      tenantId,
      customerId: customer.id,
      ...(opportunityId?{opportunityId}:{}),
      status: 'DRAFT',
      currency: 'BRL',
      subtotalMinor,
      discountMinor,
      totalMinor: subtotalMinor - discountMinor,
      ...(validUntil?{validUntil}:{}),
      createdAt: now,
      updatedAt: now,
    };

    if(scope&&this.quotes.createScoped){
      const identity=requestKey?{key:requestKey,fingerprint:createHash('sha256').update(JSON.stringify({
        tenantId,unitId:scope.unitId,customerId:customer.id,opportunityId:opportunityId??null,
        items:input.items.map(i=>({catalogItemId:crmId(i.catalogItemId),quantity:i.quantity})),
        discountMinor,validUntil:quote.validUntil??null,
      })).digest('hex')}:undefined;
      const persisted=await this.quotes.createScoped(context,scope.unitId,quote,items,identity);
      return persisted.id===quote.id?{quote:persisted,items}:this.get(context,persisted.id);
    }
    await this.quotes.create(quote);
    await this.quoteItems.createMany(items);
    return { quote, items };
  }

  async send(context: TenantContext, quoteId: string,expectedVersion?:number): Promise<Quote> {
    const tenantId = this.tenantId(context);
    const quote = await this.quotes.findById(tenantId, crmId(quoteId));
    if (!quote) throw new ApplicationError({ category: 'NOT_FOUND', code: 'QUOTE_NOT_FOUND', message: 'Quote not found.' });
    if(expectedVersion!==undefined&&quote.version!==quoteVersion(expectedVersion))return commercialDenied('QUOTE_VERSION_CONFLICT','CONFLICT');
    if (quote.status !== 'DRAFT') throw new ApplicationError({ category: 'CONFLICT', code: 'QUOTE_NOT_DRAFT', message: 'Only draft quotes can be sent.' });
    const now = new Date().toISOString();
    return this.quotes.update({ ...quote, status: 'SENT', sentAt: now, updatedAt: now },context);
  }

  async accept(context: TenantContext, quoteId: string,expectedVersion?:number): Promise<Quote> {
    const tenantId = this.tenantId(context);
    const quote = await this.quotes.findById(tenantId, crmId(quoteId));
    if (!quote) throw new ApplicationError({ category: 'NOT_FOUND', code: 'QUOTE_NOT_FOUND', message: 'Quote not found.' });
    if(expectedVersion!==undefined&&quote.version!==quoteVersion(expectedVersion))return commercialDenied('QUOTE_VERSION_CONFLICT','CONFLICT');
    if (quote.status !== 'SENT') throw new ApplicationError({ category: 'CONFLICT', code: 'QUOTE_NOT_SENT', message: 'Only sent quotes can be accepted.' });
    if (quote.validUntil && quote.validUntil < new Date().toISOString()) throw new ApplicationError({ category: 'CONFLICT', code: 'QUOTE_EXPIRED', message: 'Quote has expired.' });
    const now = new Date().toISOString();
    return this.quotes.update({ ...quote, status: 'ACCEPTED', acceptedAt: now, updatedAt: now },context);
  }
}
