import { Request, Response, Router } from 'express';
import { FirestoreOpportunityRepository } from '../leads/firestoreRepository';
import { FirestoreRecoveryActionRepository, FirestoreRecoveryCandidateRepository } from './firestoreRepository';
import { RecoveryService } from './service';
import {activityWrite,requireActivityContext,requireActivityFeature,unavailablePage,withPageCustomers} from '../conversations/workspaceAccess';
import {workspacePageInput} from '../conversations/workspacePage';
import {crmId} from '../infrastructure/crmWrites';
import type {RecoveryCandidateRepository,RecoveryActionRepository} from './contracts';
import type {OpportunityRepository} from '../leads/contracts';

export function createRecoveryRouter(candidates:RecoveryCandidateRepository=new FirestoreRecoveryCandidateRepository(),actions:RecoveryActionRepository=new FirestoreRecoveryActionRepository(),opportunities:OpportunityRepository=new FirestoreOpportunityRepository()): Router {
  const router = Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const service = new RecoveryService(
    opportunities,
    candidates,
    actions,
  );

  router.get('/', async (req: Request, res: Response, next) => {
    try { const ctx=requireActivityContext(req),page=workspacePageInput(req.query);
      res.status(200).json({ ok: true, data:page?await withPageCustomers(ctx.tenantId,candidates.listPage?await candidates.listPage(ctx.tenantId,page):unavailablePage()):await service.list(ctx) }); } catch (error) { next(error); }
  });
  router.post('/detect', async (req: Request, res: Response, next) => {
    try { const ctx=activityWrite(req,[],false);await requireActivityFeature(ctx,'SALES_RECOVERY');res.status(200).json({ ok: true, data: await service.detect(ctx,new Date(),ctx) }); } catch (error) { next(error); }
  });
  router.post('/:id/actions', async (req: Request, res: Response, next) => {
    try { const ctx=activityWrite(req,['expectedUpdatedAt']);await requireActivityFeature(ctx,'SALES_RECOVERY');res.status(201).json({ ok: true, data: await service.prepareAction(ctx,crmId(req.params.id),req.body.expectedUpdatedAt,ctx) }); } catch (error) { next(error); }
  });
  return router;
}
