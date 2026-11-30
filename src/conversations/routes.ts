import { Request, Response, Router } from 'express';
import { FirestoreCustomerRepository } from '../customers/firestoreRepository';
import { ApplicationError } from '../infrastructure/errors';
import { ConversationRepository, MessageRepository } from './contracts';
import { FirestoreConversationRepository, FirestoreMessageRepository } from './firestoreRepository';
import { ConversationService } from './service';
import {activityWrite,requireActivityContext,unavailablePage,withPageCustomers} from './workspaceAccess';
import {workspacePageInput} from './workspacePage';
import {crmId} from '../infrastructure/crmWrites';
import {createOperatorConversationRuntime} from './operatorRuntime';
import type {OperatorConversationService} from './operatorWorkspace';
import {FirestoreConversationMediaPort,type ConversationMediaPort} from './workspaceMedia';

function requireContext(req: Request) {
  if (!req.tenantContext) {
    throw new ApplicationError({ category: 'FORBIDDEN', code: 'TENANT_CONTEXT_REQUIRED', message: 'Tenant context is required.' });
  }
  return req.tenantContext;
}

export function createConversationRouter(
  conversations: ConversationRepository = new FirestoreConversationRepository(),
  messages: MessageRepository = new FirestoreMessageRepository(),
  workspace:{operator?:OperatorConversationService;media?:ConversationMediaPort}={},
): Router {
  const router = Router();
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store');next();});
  const service = new ConversationService(conversations, messages, new FirestoreCustomerRepository());
  let operator=workspace.operator,media=workspace.media;
  const operations=()=>operator??=createOperatorConversationRuntime();

  router.get('/', async (req: Request, res: Response, next) => {
    try { const page=workspacePageInput(req.query),ctx=page?requireActivityContext(req):requireContext(req);
      res.status(200).json({ ok: true, data:page?await withPageCustomers(ctx.tenantId,conversations.listPage?await conversations.listPage(ctx.tenantId,page):unavailablePage()):await service.list(ctx) }); } catch (error) { next(error); }
  });

  router.post('/', async (req: Request, res: Response, next) => {
    try { const ctx=activityWrite(req,['customerId','channel','externalConversationId','handlingMode'],false);
      // Provider conversations and identities originate in authenticated webhooks.
      if(req.body.channel!=='WEB'||req.body.externalConversationId!==undefined)throw new ApplicationError({category:'FORBIDDEN',code:'CONVERSATION_CHANNEL_UNVERIFIED',message:'Provider conversations require authenticated inbound evidence.'});
      crmId(req.body.customerId);res.status(201).json({ ok: true, data: await service.create(ctx, req.body) }); } catch (error) { next(error); }
  });

  router.get('/:id', async (req: Request, res: Response, next) => {
    try { res.status(200).json({ ok: true, data: await service.get(requireContext(req), crmId(req.params.id)) }); } catch (error) { next(error); }
  });

  router.patch('/:id', async (req: Request, res: Response, next) => {
    try { res.status(200).json({ ok: true, data: await operations().update(activityWrite(req,['status','handlingMode','expectedUpdatedAt']),crmId(req.params.id),req.body) }); } catch (error) { next(error); }
  });

  router.get('/:id/messages', async (req: Request, res: Response, next) => {
    try { const page=workspacePageInput(req.query),ctx=page?requireActivityContext(req):requireContext(req),id=crmId(req.params.id);
      await service.get(ctx,id);
      res.status(200).json({ ok: true, data:page?(messages.listPage?await messages.listPage(ctx.tenantId,id,page):unavailablePage()):await service.listMessages(ctx,id) }); } catch (error) { next(error); }
  });

  router.post('/:id/messages', async (req: Request, _res: Response, next) => {
    try { requireActivityContext(req);throw new ApplicationError({category:'FORBIDDEN',code:'CONVERSATION_RAW_MESSAGE_DISABLED',message:'Use the governed reply endpoint; inbound messages require authenticated provider evidence.'}); } catch (error) { next(error); }
  });
  router.post('/:id/handling',async(req,res,next)=>{
    try{res.status(200).json({ok:true,data:await operations().update(activityWrite(req,['handlingMode','expectedUpdatedAt']),crmId(req.params.id),req.body)});}catch(error){next(error);}
  });
  router.post('/:id/send',async(req,res,next)=>{
    try{res.status(200).json({ok:true,data:await operations().send(activityWrite(req,['text','idempotencyKey','expectedUpdatedAt']),crmId(req.params.id),req.body)});}catch(error){next(error);}
  });
  router.get('/:id/messages/:messageId/media',async(req,res,next)=>{
    try{res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
      res.status(200).json({ok:true,data:await(media??=new FirestoreConversationMediaPort()).read(requireActivityContext(req),crmId(req.params.id),crmId(req.params.messageId))});}catch(error){next(error);}
  });

  return router;
}
