export type CatalogItemType = 'PRODUCT' | 'SERVICE';

export interface CatalogItem {
  id: string;
  tenantId: string;
  type: CatalogItemType;
  name: string;
  description?: string;
  active: boolean;
  priceMinor?: number;
  currency: 'BRL';
  externalRef?: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: string;
  updatedBy?: string;
  creationFingerprint?: string;
}

export interface CreateCatalogItemInput {
  idempotencyKey?: string;
  type: CatalogItemType;
  name: string;
  description?: string;
  active?: boolean;
  priceMinor?: number;
  externalRef?: string;
}

export interface UpdateCatalogItemInput {
  expectedUpdatedAt?: string;
  name?: string;
  description?: string | null;
  active?: boolean;
  priceMinor?: number | null;
  externalRef?: string | null;
}
