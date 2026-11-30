import { Request, Response, Router } from 'express';
import { FirestoreLeadRepository, FirestoreOpportunityRepository } from '../leads/firestoreRepository';
import {requireCrmContext} from '../crm/httpAccess';
import { SalesDecisionService } from './service';
import { createRuntimeAIRouter } from '../ai/runtime';

function requireContext(req:Request){return requireCrmContext(req,'ADMIN');}

export function createSalesRouter(): Router {
  const router = Router();
  const service = new SalesDecisionService(new FirestoreLeadRepository(), new FirestoreOpportunityRepository(), undefined, createRuntimeAIRouter());

  router.post('/decision', async (req: Request, res: Response, next) => {
    try {
      res.status(200).json({ ok: true, data: await service.decide(requireContext(req), req.body ?? {}) });
    } catch (error) { next(error); }
  });

  return router;
}
