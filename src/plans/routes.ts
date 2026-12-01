import { Request, Router } from 'express';
import { ApplicationError } from '../infrastructure/errors';
import { FirestoreSubscriptionRepository, FirestoreUsageRepository } from './firestoreRepository';
import { FeatureEntitlementService, UsageService } from './service';
import {quotaDefinition,scopeId} from './quotaModel';

function requireContext(req: Request) {
  if (!req.tenantContext) throw new ApplicationError({ category:'FORBIDDEN', code:'TENANT_CONTEXT_REQUIRED', message:'Tenant context is required.' });
  return req.tenantContext;
}

export function createPlansRouter(): Router {
  const router = Router();
  const subscriptions = new FirestoreSubscriptionRepository();
  const entitlements = new FeatureEntitlementService(subscriptions);
  const usage = new UsageService(new FirestoreUsageRepository(), entitlements);

  router.get('/plan', async (req, res, next) => { try { res.status(200).json({ ok:true, data:await entitlements.getPlan(requireContext(req).tenantId) }); } catch (e) { next(e); } });
  router.get('/limits', async (req, res, next) => { try { res.status(200).json({ ok:true, data:await entitlements.getLimits(requireContext(req).tenantId) }); } catch (e) { next(e); } });
  router.get('/features/:feature', async (req, res, next) => { try { res.status(200).json({ ok:true, data:{ allowed:await entitlements.canUse(requireContext(req).tenantId, req.params.feature as never) } }); } catch (e) { next(e); } });
  router.get('/usage',async(req,res,next)=>{try{
    res.set('Cache-Control','no-store');const ctx=requireContext(req);
    if(!['OWNER','ADMIN'].includes(ctx.role??''))throw new ApplicationError({category:'FORBIDDEN',code:'USAGE_ACCESS_DENIED',message:'Administrative usage access required.'});
    res.json({ok:true,data:await usage.summary(ctx.tenantId)});
  }catch(e){next(e);}});
  router.get('/usage/:periodKey/:metric',async(req,res,next)=>{try{
    res.set('Cache-Control','no-store');const ctx=requireContext(req);quotaDefinition(req.params.metric);
    if(!scopeId(ctx.tenantId)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(req.params.periodKey))throw new ApplicationError({category:'VALIDATION',code:'USAGE_INPUT_INVALID',message:'Usage input is invalid.'});
    res.json({ok:true,data:await usage.get(ctx.tenantId,req.params.metric,req.params.periodKey)});
  }catch(e){next(e);}});
  return router;
}
