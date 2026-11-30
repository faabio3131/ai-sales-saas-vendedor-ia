import { Quote, QuoteItem } from './model';
import type {TenantContext} from '../types/contracts';

export interface QuoteRepository {
  listByTenant(tenantId: string): Promise<Quote[]>;
  findById(tenantId: string, id: string): Promise<Quote | null>;
  create(quote: Quote): Promise<Quote>;
  update(quote: Quote,context?:TenantContext): Promise<Quote>;
  /** Production adapter creates scope + quote + items atomically. */
  createScoped?(context:TenantContext,unitId:string,quote:Quote,items:QuoteItem[]):Promise<Quote>;
}

export interface QuoteItemRepository {
  listByQuote(tenantId: string, quoteId: string): Promise<QuoteItem[]>;
  createMany(items: QuoteItem[]): Promise<QuoteItem[]>;
}
