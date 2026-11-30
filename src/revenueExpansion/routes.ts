import { Router } from 'express';
import { FirestoreCatalogRepository } from '../catalog/firestoreRepository';
import { FirestorePaymentRepository } from '../payments/firestoreRepository';
import { FirestoreRevenueExpansionRepository } from './firestoreRepository';
import { RevenueExpansionService } from './service';
import {activityWrite,requireActivityContext} from '../conversations/workspaceAccess';
import {ApplicationError} from '../infrastructure/errors';

export function createRevenueExpansionRouter(): Router {
  const router = Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const service = new RevenueExpansionService(new FirestoreRevenueExpansionRepository(), new FirestoreCatalogRepository(), new FirestorePaymentRepository());
  router.get('/', async (req, res, next) => { try { res.status(200).json({ ok:true, data:await service.list(requireActivityContext(req)) }); } catch (e) { next(e); } });
  router.post('/', async (req, res, next) => { try {const ctx=activityWrite(req,['customerId','opportunityId','type','catalogItemId','reason','idempotencyKey'],false);
    if(typeof req.body.idempotencyKey!=='string'||!/^[-A-Za-z0-9_]{8,128}$/.test(req.body.idempotencyKey))throw new ApplicationError({category:'VALIDATION',code:'EXPANSION_IDEMPOTENCY_REQUIRED',message:'A stable idempotency key is required.'});
    res.status(201).json({ ok:true, data:await service.suggest(ctx,req.body) }); } catch (e) { next(e); } });
  router.post('/:id/approve', async (req, res, next) => { try { res.status(200).json({ ok:true, data:await service.approve(activityWrite(req,['expectedUpdatedAt']),req.params.id,req.body.expectedUpdatedAt) }); } catch (e) { next(e); } });
  router.post('/:id/attribute', async (req, res, next) => { try { res.status(200).json({ ok:true, data:await service.attribute(activityWrite(req,['paymentId','expectedUpdatedAt']),req.params.id,req.body.paymentId,req.body.expectedUpdatedAt) }); } catch (e) { next(e); } });
  return router;
}
