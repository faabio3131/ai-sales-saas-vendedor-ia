import { Request, Response, Router } from 'express';
import { FirestoreCatalogRepository } from '../catalog/firestoreRepository';
import { FirestoreCustomerRepository } from '../customers/firestoreRepository';
import { ApplicationError } from '../infrastructure/errors';
import { FirestoreOpportunityRepository } from '../leads/firestoreRepository';
import { FirestoreQuoteItemRepository, FirestoreQuoteRepository } from './firestoreRepository';
import { QuoteService,quoteRequestKey,quoteVersion } from './service';
import {workspacePageInput} from '../conversations/workspacePage';
import {crmInput} from '../infrastructure/crmWrites';

function requireContext(req: Request) {
  if (!req.tenantContext?.userId||!req.authPrincipal?.authUserId) throw new ApplicationError({ category: 'FORBIDDEN', code: 'TENANT_CONTEXT_REQUIRED', message: 'Tenant context is required.' });
  return req.tenantContext;
}

export function createQuotesRouter(): Router {
  const router = Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const service = new QuoteService(
    new FirestoreQuoteRepository(),
    new FirestoreQuoteItemRepository(),
    new FirestoreCatalogRepository(),
    new FirestoreCustomerRepository(),
    new FirestoreOpportunityRepository(),
  );

  router.get('/', async (req: Request, res: Response, next) => {
    try { const ctx=requireContext(req),page=workspacePageInput(req.query);res.status(200).json({ ok: true, data: page?await service.page(ctx,String(req.query.unitId??''),page):await service.list(ctx) }); } catch (error) { next(error); }
  });

  router.get('/:id', async (req: Request, res: Response, next) => {
    try { res.status(200).json({ ok: true, data: await service.get(requireContext(req), req.params.id) }); } catch (error) { next(error); }
  });

  router.post('/', async (req: Request, res: Response, next) => {
    try { const ctx=requireContext(req);quoteRequestKey(req.body?.idempotencyKey);res.status(201).json({ ok: true, data: await service.create(ctx, req.body ?? {}) }); } catch (error) { next(error); }
  });

  router.post('/:id/send', async (req: Request, res: Response, next) => {
    try { const ctx=requireContext(req);crmInput(req.body,['expectedVersion']);res.status(200).json({ ok: true, data: await service.send(ctx, req.params.id,quoteVersion(req.body.expectedVersion)) }); } catch (error) { next(error); }
  });

  router.post('/:id/accept', async (req: Request, res: Response, next) => {
    try { const ctx=requireContext(req);crmInput(req.body,['expectedVersion']);res.status(200).json({ ok: true, data: await service.accept(ctx, req.params.id,quoteVersion(req.body.expectedVersion)) }); } catch (error) { next(error); }
  });

  return router;
}
