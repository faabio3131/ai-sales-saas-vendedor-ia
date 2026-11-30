import { Quote, QuoteItem } from './model';
import type {TenantContext} from '../types/contracts';
import type {WorkspacePage,WorkspacePageInput} from '../conversations/workspacePage';
export interface QuoteRequestIdentity {key:string;fingerprint:string;}

export interface QuoteRepository {
  listByTenant(tenantId: string): Promise<Quote[]>;
  listPageByTenant?(tenantId:string,unitId:string,input:WorkspacePageInput):Promise<WorkspacePage<Quote>>;
  findById(tenantId: string, id: string): Promise<Quote | null>;
  create(quote: Quote): Promise<Quote>;
  update(quote: Quote,context?:TenantContext): Promise<Quote>;
  /** Production adapter creates scope + quote + items atomically. */
  createScoped?(context:TenantContext,unitId:string,quote:Quote,items:QuoteItem[],identity?:QuoteRequestIdentity):Promise<Quote>;
}

export interface QuoteItemRepository {
  listByQuote(tenantId: string, quoteId: string): Promise<QuoteItem[]>;
  createMany(items: QuoteItem[]): Promise<QuoteItem[]>;
}
