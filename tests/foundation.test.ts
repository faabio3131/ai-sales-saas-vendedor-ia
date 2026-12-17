import { describe, it, expect, vi } from 'vitest';
import { Request, Response } from 'express';
import { TenantContext, Result, AppErrorCategory } from '../src/types/contracts';
import { loadServerConfig } from '../src/infrastructure/config';
import { ApplicationError, mapCategoryToStatusCode, createSuccessResult, createErrorResult } from '../src/infrastructure/errors';
import { isValidTenantContext, createTenantContext } from '../src/tenancy/context';
import { errorHandler } from '../src/api/middleware/errorHandler';
import { healthCheckHandler } from '../src/api/routes/health';
describe('Application Foundation regression tests', () => {
 it('parses safe default server configuration',()=>{const c=loadServerConfig({});expect(c.port).toBe(3000);expect(c.nodeEnv).toBe('development');expect(c.block).toBe('BLK-200');expect(c.serviceName).toContain('Vendedor IA');});
 it('respects supported runtime configuration',()=>{const c=loadServerConfig({PORT:'3000',NODE_ENV:'production'});expect(c.port).toBe(3000);expect(c.nodeEnv).toBe('production');});
 it('maps application error categories to HTTP status codes',()=>{const categories:Record<AppErrorCategory,number>={VALIDATION:400,AUTH:401,FORBIDDEN:403,NOT_FOUND:404,CONFLICT:409,RATE_LIMIT:429,PROVIDER:502,INTERNAL:500};for(const [k,v] of Object.entries(categories))expect(mapCategoryToStatusCode(k as AppErrorCategory)).toBe(v);});
 it('instantiates ApplicationError with the normalized contract',()=>{const e=new ApplicationError({category:'VALIDATION',code:'INVALID_INPUT',message:'Invalid input.',retryable:false});expect(e.name).toBe('ApplicationError');expect(e.category).toBe('VALIDATION');expect(e.code).toBe('INVALID_INPUT');expect(e.statusCode).toBe(400);expect(e.retryable).toBe(false);});
 it('creates success and error Result objects',()=>{const s:Result<{id:string}>=createSuccessResult({id:'res_123'});expect(s.ok).toBe(true);expect(s.data?.id).toBe('res_123');const f=createErrorResult('NOT_FOUND','TENANT_NOT_FOUND','Tenant not found');expect(f.ok).toBe(false);expect(f.error?.category).toBe('NOT_FOUND');});
 it('logs a structured diagnostic and sanitizes unknown HTTP errors', () => {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
   const error = Object.assign(new TypeError('private internal detail'), { code: 'UPSTREAM_TIMEOUT' });
   const req = {
    method: 'GET', route: { path: '/orders/:id' }, path: '/orders/private-customer',
    headers: { 'x-request-id': 'req-123', authorization: 'private token' },
    body: { email: 'private@example.com' },
   } as unknown as Request;
   errorHandler(error, req, { status } as unknown as Response, vi.fn());
   expect(status).toHaveBeenCalledWith(500);
   expect(json).toHaveBeenCalledWith({
    ok: false, error: { category: 'INTERNAL', code: 'UNHANDLED_EXCEPTION', message: 'Internal server error', retryable: false },
   });
   expect(log).toHaveBeenCalledOnce();
   expect(JSON.parse(log.mock.calls[0][0])).toEqual({
    level: 'error', event: 'http.unhandled_exception', statusCode: 500, requestId: 'req-123',
    method: 'GET', path: '/orders/:id', errorName: 'TypeError', errorCode: 'UPSTREAM_TIMEOUT',
   });
  } finally {
   log.mockRestore();
  }
 });

 it('does not log unsanitized metadata from request IDs and error properties', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
   const req = { method: 'GET', path: '/private-id', headers: { 'x-request-id': 'private@example.com' } } as unknown as Request;
   const error = Object.assign(new Error(), { name: 'private@example.com', code: 'secret-value-123456' });
   errorHandler(error, req, { status: () => ({ json: vi.fn() }) } as unknown as Response, vi.fn());
   expect(JSON.parse(log.mock.calls[0][0])).toEqual({
    level: 'error', event: 'http.unhandled_exception', statusCode: 500, requestId: '[redacted]',
    method: 'GET', path: '[unmatched]', errorName: 'Error',
   });
  } finally {
   log.mockRestore();
  }
 });
 it('validates tenant context boundaries',()=>{const valid:TenantContext={tenantId:'tenant-1',requestId:'req-1',userId:'user-1'};expect(isValidTenantContext(valid)).toBe(true);expect(isValidTenantContext(null)).toBe(false);expect(isValidTenantContext({tenantId:''})).toBe(false);});
 it('creates a normalized tenant context',()=>{expect(createTenantContext({tenantId:'tenant-a',userId:'user-a',role:'OWNER',requestId:'req-a'})).toMatchObject({tenantId:'tenant-a',userId:'user-a'});});
 it('reports enforced tenant isolation without obsolete claims',()=>{const json=vi.fn();const status=vi.fn(()=>({json}));healthCheckHandler({} as Request,{status} as unknown as Response);const p=json.mock.calls[0][0] as {governance:Record<string,unknown>};expect(p.governance.tenantIsolationEnforced).toBe(true);expect(p.governance).not.toHaveProperty('multitenancyGuaranteed');});
});
