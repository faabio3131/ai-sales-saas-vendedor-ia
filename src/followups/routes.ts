import { Request, Response, Router } from 'express';
import { FollowUpRepository } from './contracts';
import { FirestoreFollowUpRepository } from './firestoreRepository';
import { FollowUpService } from './service';
import {activityWrite,requireActivityContext,requireActivityFeature,unavailablePage,withPageCustomers} from '../conversations/workspaceAccess';
import {workspacePageInput} from '../conversations/workspacePage';
import {crmId} from '../infrastructure/crmWrites';

export function createFollowUpsRouter(repository: FollowUpRepository = new FirestoreFollowUpRepository()): Router {
  const router = Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const service = new FollowUpService(repository);

  router.get('/', async (req: Request, res: Response, next) => {
    try { const ctx=requireActivityContext(req),page=workspacePageInput(req.query);
      res.status(200).json({ ok: true, data:page?await withPageCustomers(ctx.tenantId,repository.listPage?await repository.listPage(ctx.tenantId,page):unavailablePage()):await service.list(ctx) }); }
    catch (error) { next(error); }
  });

  router.get('/due', async (req: Request, res: Response, next) => {
    try { res.status(200).json({ ok: true, data: await service.listDue(requireActivityContext(req), typeof req.query.before === 'string' ? req.query.before : undefined) }); }
    catch (error) { next(error); }
  });

  router.get('/:id', async (req: Request, res: Response, next) => {
    try { res.status(200).json({ ok: true, data: await service.get(requireActivityContext(req), crmId(req.params.id)) }); }
    catch (error) { next(error); }
  });

  router.post('/', async (req: Request, res: Response, next) => {
    try { const ctx=activityWrite(req,['customerId','conversationId','opportunityId','reason','scheduledAt','idempotencyKey'],false);
      await requireActivityFeature(ctx,'FOLLOW_UP');
      crmId(req.body.customerId);if(req.body.conversationId!==undefined)crmId(req.body.conversationId);if(req.body.opportunityId!==undefined)crmId(req.body.opportunityId);
      res.status(201).json({ ok: true, data: await service.create(ctx, req.body) }); }
    catch (error) { next(error); }
  });

  router.post('/:id/execute', async (req: Request, res: Response, next) => {
    try { const ctx=activityWrite(req,['expectedUpdatedAt','outcome']),id=crmId(req.params.id),current=await service.get(ctx,id);
      await requireActivityFeature(ctx,'FOLLOW_UP');
      res.status(200).json({ ok: true, data: await service.execute(ctx,id,{...req.body,idempotencyKey:current.idempotencyKey}) }); }
    catch (error) { next(error); }
  });

  router.post('/:id/cancel', async (req: Request, res: Response, next) => {
    try { res.status(200).json({ ok: true, data: await service.cancel(activityWrite(req,['expectedUpdatedAt']),crmId(req.params.id),req.body.expectedUpdatedAt) }); }
    catch (error) { next(error); }
  });

  return router;
}
