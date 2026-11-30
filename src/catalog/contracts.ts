import { CatalogItem } from './model';
import type {TenantContext} from '../types/contracts';

export interface CatalogRepository {
  listByTenant(tenantId: string): Promise<CatalogItem[]>;
  findById(tenantId: string, id: string): Promise<CatalogItem | null>;
  create(item: CatalogItem,context?:TenantContext): Promise<CatalogItem>;
  update(item: CatalogItem,expected?:CatalogItem,context?:TenantContext): Promise<CatalogItem>;
}
