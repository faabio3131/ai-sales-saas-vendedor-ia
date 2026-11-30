import { Request, Response, Router } from 'express';
import { ApplicationError } from '../infrastructure/errors';
import { CustomerMemoryRepository, CustomerRepository } from './contracts';
import { FirestoreCustomerMemoryRepository, FirestoreCustomerRepository } from './firestoreRepository';
import { CustomerService } from './service';
import {requireCrmContext,requireCrmRevision,customerView,projectCustomer} from '../crm/httpAccess';

export function createCustomersRouter(
  customers: CustomerRepository = new FirestoreCustomerRepository(),
  memories: CustomerMemoryRepository = new FirestoreCustomerMemoryRepository(),
): Router {
  const router = Router();
  const service = new CustomerService(customers, memories);
  router.get('/', async (req: Request, res: Response, next) => {
    try {
      const ctx=requireCrmContext(req,'CUSTOMER_READ'),view=customerView(req,ctx);
      const data=(await service.list(ctx)).map(row=>projectCustomer(row,ctx,view)).filter(row=>row!==null);
      res.status(200).json({ ok: true, data });
    } catch (error) { next(error); }
  });
  router.get('/:id', async (req: Request, res: Response, next) => {
    try {
      const ctx=requireCrmContext(req,'CUSTOMER_READ'),view=customerView(req,ctx);
      const data=projectCustomer(await service.get(ctx,req.params.id),ctx,view);
      if(!data)throw new ApplicationError({category:'NOT_FOUND',code:'CUSTOMER_NOT_FOUND',message:'Customer not found.'});
      res.status(200).json({ ok: true, data });
    } catch (error) { next(error); }
  });
  router.post('/', async (req: Request, res: Response, next) => {
    try {
      res.status(201).json({ ok: true, data: await service.create(requireCrmContext(req,'ADMIN'), req.body ?? {}) });
    } catch (error) { next(error); }
  });
  router.patch('/:id', async (req: Request, res: Response, next) => {
    try {
      const ctx=requireCrmContext(req,'ADMIN');requireCrmRevision(req.body);
      res.status(200).json({ ok: true, data: await service.update(ctx, req.params.id, req.body) });
    } catch (error) { next(error); }
  });
  // Legacy CRM memory only. T02 governed consent and unit-scoped memory
  // remain independent in /api/business, with their own controls.
  router.get('/:id/memory', async (req: Request, res: Response, next) => {
    try {
      const {memory,revision}=await service.getMemoryState(requireCrmContext(req,'ADMIN'),req.params.id);
      res.status(200).json({ ok: true, data: memory, revision });
    } catch (error) { next(error); }
  });
  router.patch('/:id/memory', async (req: Request, res: Response, next) => {
    try {
      const ctx=requireCrmContext(req,'ADMIN');requireCrmRevision(req.body,true);
      const data=await service.updateMemory(ctx,req.params.id,req.body);
      res.status(200).json({ ok: true, data, revision:data.updatedAt });
    } catch (error) { next(error); }
  });
  return router;
}
