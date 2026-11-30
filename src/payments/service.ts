import { randomUUID, createHash } from 'node:crypto';
import {requirePilotLiveFeature} from '../operations/pilotFlags';
import type { PaymentConfirmationObserver } from '../fiscal/contracts';
import { ApplicationError } from '../infrastructure/errors';
import { QuoteRepository } from '../quotes/contracts';
import { TenantContext } from '../types/contracts';
import { PaymentProviderInterface, PaymentRepository, PaymentWebhookEventRepository } from './contracts';
import { CreatePaymentInput, Payment, PaymentStatus } from './model';
import { PaymentMethodsService } from './methods';
import type {PaymentProviderResolver} from './resolver';
import {assertPayableScopedQuote,type PaymentCreationIntentRepository} from './creationIntent';
import {commercialScope,commercialDenied,sameCommercialBinding} from '../finance/commercialUnit';
import {providerIdentityKey,type ProviderIdentityLookup} from './providerIdentity';
import {pagarmeOrderReference} from './pagarme';
import {createHash as bankHash} from 'node:crypto';

export class PaymentService {
  constructor(
    private readonly payments: PaymentRepository,
    private readonly webhookEvents: PaymentWebhookEventRepository,
    private readonly quotes: QuoteRepository,
    private readonly provider: PaymentProviderInterface,
    private readonly confirmationObserver?: PaymentConfirmationObserver,
    private readonly methodSettings?: PaymentMethodsService,
    private readonly providerResolver?: PaymentProviderResolver,
    private readonly creationIntents?:PaymentCreationIntentRepository,
    private readonly identityLookup?:ProviderIdentityLookup,
  ) {}

  private tenant(context: TenantContext): string {
    const tenantId = context.tenantId?.trim();
    if (!tenantId) throw new ApplicationError({ category:'FORBIDDEN', code:'TENANT_CONTEXT_REQUIRED', message:'Tenant context is required.' });
    return tenantId;
  }

  private async verifyGlobalIdentity(payment:Payment){
    if(!payment.providerPaymentId||!this.identityLookup)return;
    const owner=await this.identityLookup.locate(payment.tenantId,payment.provider,payment.providerPaymentId);
    if(!owner||owner.tenantId!==payment.tenantId||owner.domain!=='QUOTE_PAYMENT'||owner.sourceId!==payment.id||
      owner.unitId!==(payment.unitId??null))return commercialDenied('PAYMENT_GLOBAL_IDENTITY_CONFLICT','CONFLICT');
  }
  private async notifyConfirmed(payment: Payment): Promise<void> {
    if (payment.status === 'CONFIRMED' && this.confirmationObserver) {
      await this.confirmationObserver.onConfirmed(payment);
    }
  }

  async list(context: TenantContext) { return this.payments.listByTenant(this.tenant(context)); }

  async get(context: TenantContext, id: string) {
    const payment = await this.payments.findById(this.tenant(context), id);
    if (!payment) throw new ApplicationError({ category:'NOT_FOUND', code:'PAYMENT_NOT_FOUND', message:'Payment not found.' });
    return payment;
  }

  async create(context: TenantContext, input: CreatePaymentInput): Promise<Payment> {
    const tenantId = this.tenant(context);
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['quoteId','unitId','method','idempotencyKey','payerEmail','providerId'].includes(k)))
      return commercialDenied('PAYMENT_FIELDS_INVALID','VALIDATION');
    if(typeof input.quoteId!=='string'||!input.quoteId.trim()||input.quoteId.includes('/'))return commercialDenied('PAYMENT_QUOTE_REQUIRED','VALIDATION');
    const scoped=this.creationIntents?.reserveScoped?commercialScope(context,input.unitId):undefined;
    if(!scoped&&input.unitId!==undefined)return commercialDenied('COMMERCIAL_UNIT_AUTHORITY_REQUIRED');
    const key = typeof input.idempotencyKey==='string'?input.idempotencyKey.trim():'';
    if (!key) throw new ApplicationError({ category:'VALIDATION', code:'PAYMENT_IDEMPOTENCY_REQUIRED', message:'Idempotency key is required.' });
    if (!['PIX', 'PAYMENT_LINK', 'PIX_MANUAL', 'CARD_ON_DELIVERY', 'CASH_ON_DELIVERY'].includes(input.method)) throw new ApplicationError({ category:'VALIDATION', code:'PAYMENT_METHOD_INVALID', message:'Payment method is invalid.' });
    if(key.length>128) throw new ApplicationError({category:'VALIDATION',code:'PAYMENT_IDEMPOTENCY_INVALID',message:'Invalid idempotency key.'});
    const paymentId=createHash('sha256').update(JSON.stringify([tenantId,key])).digest('hex');
    const existing = await this.payments.findByIdempotencyKey(tenantId, key);
    if (existing) {
      if (existing.quoteId !== input.quoteId || existing.method !== input.method || scoped&&existing.unitId!==scoped.unitId) throw new ApplicationError({ category:'CONFLICT', code:'PAYMENT_IDEMPOTENCY_CONFLICT', message:'Idempotency key already belongs to another payment.' });
      await this.verifyGlobalIdentity(existing);
      await this.notifyConfirmed(existing);
      return existing;
    }

    const quote = await this.quotes.findById(tenantId, input.quoteId);
    if (!quote) throw new ApplicationError({ category:'NOT_FOUND', code:'QUOTE_NOT_FOUND', message:'Quote not found.' });
    if (quote.status !== 'ACCEPTED') throw new ApplicationError({ category:'CONFLICT', code:'QUOTE_NOT_ACCEPTED', message:'Quote must be accepted before payment creation.' });
    if (!Number.isSafeInteger(quote.totalMinor)||quote.totalMinor <= 0) throw new ApplicationError({ category:'VALIDATION', code:'PAYMENT_AMOUNT_INVALID', message:'Payment amount must be positive.' });

    const scopeFields:Partial<Payment>={};
    if(scoped){
      assertPayableScopedQuote(quote,tenantId,scoped.unitId);
      Object.assign(scopeFields,{unitId:scoped.unitId,unitBinding:quote.unitBinding,quoteVersion:quote.version,version:1});
    }else if(quote.unitId!==undefined)return commercialDenied('PAYMENT_SCOPED_QUOTE_REQUIRED');
    const reserveScoped=async(providerId:string,merchantBindingHash?:string)=>{
      if(!scoped)return;
      assertPayableScopedQuote(quote,tenantId,scoped.unitId);
      await this.creationIntents!.reserveScoped!(context,{tenantId,unitId:scoped.unitId,paymentId,quoteId:quote.id,
       quoteVersion:quote.version,unitBinding:quote.unitBinding,amountMinor:quote.totalMinor,
       idempotencyKey:key,method:input.method,providerId,createdAt:new Date().toISOString(),
       ...(merchantBindingHash?{merchantBindingHash}:{})});
    };

    if (input.method === 'PIX_MANUAL' || input.method === 'CARD_ON_DELIVERY' || input.method === 'CASH_ON_DELIVERY') {
      if (!this.methodSettings || !(await this.methodSettings.isEnabled(tenantId, input.method))) {
        throw new ApplicationError({ category:'FORBIDDEN', code:'PAYMENT_METHOD_DISABLED', message:'Payment method has not been enabled for this business.' });
      }
      // Never generate a fictitious bank payment ID or mark an offline payment as paid.
      await reserveScoped('OFFLINE');
      const now = new Date().toISOString();
      return this.payments.create({
        ...scopeFields,id: paymentId, tenantId, customerId: quote.customerId, quoteId: quote.id,
        provider: 'OFFLINE', method: input.method, status: 'PENDING',
        amountMinor: quote.totalMinor, currency: quote.currency,
        idempotencyKey: key, createdAt: now, updatedAt: now,
      });
    }

    // FH-01: keep the existing live-creation denial, even for newly bound quotes.
    // A separate internal gate will validate the complete provider/ledger path.
    requirePilotLiveFeature('ONLINE_PAYMENT_CREATE',tenantId,undefined);
    const request = {
      payerEmail:input.payerEmail,
      tenantId,
      customerId: quote.customerId,
      referenceId: quote.id,
      amountMinor: quote.totalMinor,
      currency: quote.currency,
      idempotencyKey: key,
    } as const;

    let providerResult;
    let merchantBindingHash:string|undefined;
    try {
      const selection=this.providerResolver?.forNewPaymentWithBinding
        ? await this.providerResolver.forNewPaymentWithBinding(tenantId,input.providerId):undefined;
      const provider=selection?.provider??(this.providerResolver
        ? await this.providerResolver.forNewPayment(tenantId,input.providerId):this.provider);
      merchantBindingHash=selection?.bindingHash;
      // Claim before non-atomic external I/O: unknown outcomes must be reconciled, not retried blindly.
      if(scoped)await reserveScoped(provider.id,merchantBindingHash);
      else if(this.creationIntents)await this.creationIntents.reserve({
        tenantId,paymentId,quoteId:quote.id,method:input.method,providerId:provider.id,
        createdAt:new Date().toISOString(),
      });
      providerResult = input.method === 'PIX'
        ? await provider.createPix(request)
        : await provider.createPaymentLink(request);
      if(scoped){
       if(providerResult.status==='REFUNDED'||providerResult.provider!==provider.id||!providerResult.providerPaymentId)
        return commercialDenied('PAYMENT_CREATION_UNCERTAIN','CONFLICT');
       this.assertVerified({...scopeFields,id:paymentId,tenantId,customerId:quote.customerId,quoteId:quote.id,
        method:input.method,provider:provider.id,providerPaymentId:providerResult.providerPaymentId,amountMinor:quote.totalMinor,
        currency:'BRL',status:'PENDING',idempotencyKey:key,createdAt:'',updatedAt:''},providerResult);
      }
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError({ category:'PROVIDER', code:'PAYMENT_PROVIDER_ERROR', message:'Payment provider failed.', retryable:true });
    }

    const now = new Date().toISOString();
    const payment = await this.payments.create({
      ...scopeFields,id: paymentId,
      tenantId,
      customerId: quote.customerId,
      quoteId: quote.id,
      provider: providerResult.provider,
      providerPaymentId: providerResult.providerPaymentId,
      ...(merchantBindingHash?{merchantBindingHash}:{}),
      method: input.method,
      // PSP create responses are not settlement evidence: verified GET is mandatory.
      status:providerResult.status==='CONFIRMED'?'PENDING':providerResult.status,
      amountMinor: quote.totalMinor,
      currency: quote.currency,
      idempotencyKey: key,
      ...(providerResult.paymentUrl?{paymentUrl:providerResult.paymentUrl}:{}),
      ...(providerResult.pixCode?{pixCode:providerResult.pixCode}:{}),
      ...(providerResult.pixQrCodeBase64?{pixQrCodeBase64:providerResult.pixQrCodeBase64}:{}),
      ...(providerResult.expiresAt?{expiresAt:providerResult.expiresAt}:{}),
      // A confirmation timestamp is written only after verified PSP GET.
      createdAt: now,
      updatedAt: now,
    });
    await this.notifyConfirmed(payment);
    return payment;
  }

  /** OWNER/ADMIN recovery of an already reserved charge. No create/refund
   * PSP operation is allowed. Unit and amount come from the immutable intent. */
  async recoverScoped(context:TenantContext,unitId:string,paymentId:string,providerPaymentId:string):Promise<Payment>{
    const scope=commercialScope(context,unitId);
    if(!['OWNER','ADMIN'].includes(context.role??'')||!this.creationIntents?.readScopedForRecovery||!this.providerResolver)
      return commercialDenied('PAYMENT_RECOVERY_AUTHORITY_REQUIRED');
    const {intent,quote}=await this.creationIntents.readScopedForRecovery(context,scope.unitId,paymentId);
    assertPayableScopedQuote(quote,scope.tenantId,scope.unitId);
    providerIdentityKey(scope.tenantId,intent.providerId,providerPaymentId);
    if(intent.paymentId!==paymentId||intent.tenantId!==scope.tenantId||intent.unitId!==scope.unitId||
      intent.quoteId!==quote.id||intent.quoteVersion!==quote.version||intent.amountMinor!==quote.totalMinor||
      !sameCommercialBinding(intent.unitBinding,quote.unitBinding)||!['PIX','PAYMENT_LINK'].includes(intent.method)||
      !/^[a-f0-9]{64}$/.test(intent.merchantBindingHash??''))return commercialDenied('PAYMENT_RECOVERY_SCOPE_UNPROVEN');
    const existing=await this.payments.findById(scope.tenantId,paymentId);
    if(existing){
      if(existing.unitId!==scope.unitId||existing.quoteId!==quote.id||existing.provider!==intent.providerId||
        existing.providerPaymentId!==providerPaymentId||existing.merchantBindingHash!==intent.merchantBindingHash||
        existing.amountMinor!==intent.amountMinor||existing.quoteVersion!==intent.quoteVersion||
        !sameCommercialBinding(existing.unitBinding,intent.unitBinding))return commercialDenied('PAYMENT_RECOVERY_SCOPE_UNPROVEN','CONFLICT');
      return this.refresh(context,paymentId);
    }
    const now=new Date().toISOString(),draft:Payment={
      id:paymentId,tenantId:scope.tenantId,unitId:scope.unitId,unitBinding:quote.unitBinding,quoteVersion:quote.version,version:1,
      customerId:quote.customerId,quoteId:quote.id,provider:intent.providerId,providerPaymentId,
      merchantBindingHash:intent.merchantBindingHash!,method:intent.method as 'PIX'|'PAYMENT_LINK',
      status:'PENDING',amountMinor:quote.totalMinor,currency:'BRL',idempotencyKey:intent.idempotencyKey,
      createdAt:now,updatedAt:now,
    };
    const provider=await this.providerResolver.forRecordedPayment(draft),observed=await provider.getPaymentStatus(providerPaymentId);
    this.assertVerified(draft,observed);
    // A refund with no recorded original confirmation cannot establish a receipt.
    if(observed.status==='REFUNDED')return commercialDenied('PAYMENT_REFUND_ORIGIN_REQUIRED','CONFLICT');
    if(!['PENDING','CONFIRMED','FAILED','EXPIRED','CANCELLED'].includes(observed.status))
      return commercialDenied('PAYMENT_RECOVERY_STATE_INVALID','CONFLICT');
    const persisted=await this.payments.create(draft);
    return this.applyStatus(persisted,observed.status);
  }

  async refresh(context: TenantContext, id: string): Promise<Payment> {
    const payment = await this.get(context, id);
    if (!payment.providerPaymentId) return payment;
    await this.verifyGlobalIdentity(payment);
    let result;
    try { const provider=this.providerResolver ? await this.providerResolver.forRecordedPayment(payment) : this.provider;
      result = await provider.getPaymentStatus(payment.providerPaymentId); }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError({ category:'PROVIDER', code:'PAYMENT_PROVIDER_ERROR', message:'Payment provider failed.', retryable:true });
    }
    this.assertVerified(payment,result);
    return this.applyStatus(payment, result.status);
  }

  private assertVerified(payment:Payment, result: import('./model').ProviderPaymentResult):void {
    if(result.provider!==payment.provider || result.providerPaymentId!==payment.providerPaymentId ||
      ((payment.unitId!==undefined||['MERCADOPAGO','EFI','ASAAS','BANCO_INTER','BANCO_DO_BRASIL','PAGARME','PAGBANK'].includes(payment.provider)) &&
        (result.amountMinor!==payment.amountMinor ||
         result.referenceId!==(payment.provider==='PAGARME'
           ? pagarmeOrderReference(payment.tenantId,payment.quoteId)
           : payment.provider==='PAGBANK'
            ? 'av-'+bankHash('sha256').update(payment.tenantId+':'+payment.quoteId).digest('hex').slice(0,32)
            : payment.tenantId+':'+payment.quoteId)))) {
      throw new ApplicationError({category:'FORBIDDEN',code:'PAYMENT_PROVIDER_RECONCILIATION_FAILED',message:'Payment verification failed.'});
    }
  }

  private async applyStatus(payment: Payment, status: PaymentStatus): Promise<Payment> {
    if(payment.status==='CONFIRMED' && status!=='REFUNDED') {
      await this.notifyConfirmed(payment);
      return payment;
    }
    if(payment.status==='REFUNDED' ||
      (['FAILED','CANCELLED','EXPIRED'].includes(payment.status)&&status==='PENDING')) return payment;
    if(payment.status===status) {
      // Downstream observer is idempotent and may need a safe retry after an earlier failure.
      if(status==='CONFIRMED') await this.notifyConfirmed(payment);
      return payment;
    }

    const now = new Date().toISOString();
    if(payment.unitId!==undefined&&status==='REFUNDED'&&(!payment.confirmedAt||payment.status!=='CONFIRMED'))
      return commercialDenied('PAYMENT_REFUND_ORIGIN_REQUIRED','CONFLICT');
    const updated: Payment = {
      ...payment,status,
      ...(status==='CONFIRMED'?{confirmedAt:payment.confirmedAt??now}:{}),
      ...(payment.unitId!==undefined?{version:(payment.version??0)+1,
       ...(['CONFIRMED','REFUNDED'].includes(status)?{verificationSource:'PSP_GET' as const,verifiedAt:now}:{})}:{}),
      updatedAt:now,
    };
    const persisted = await this.payments.update(updated,payment.status);
    await this.notifyConfirmed(persisted);
    return persisted;
  }

  async handleWebhook(context: TenantContext, headers: Record<string, string | string[] | undefined>, payload: unknown): Promise<Payment> {
    const tenantId = this.tenant(context);
    const valid = await this.provider.validateWebhook(headers, payload);
    if (!valid) throw new ApplicationError({ category:'FORBIDDEN', code:'PAYMENT_WEBHOOK_INVALID', message:'Payment webhook is invalid.' });

    let normalized;
    try { normalized = await this.provider.normalizeWebhook(payload); }
    catch (error) {
      if (error instanceof ApplicationError) throw error;
      throw new ApplicationError({ category:'PROVIDER', code:'PAYMENT_WEBHOOK_NORMALIZATION_FAILED', message:'Payment webhook could not be normalized.' });
    }

    const duplicate = await this.webhookEvents.findByEventId(tenantId, this.provider.id, normalized.eventId);
    const payment = await this.payments.findByProviderPaymentId(tenantId, this.provider.id, normalized.providerPaymentId);
    if (!payment) throw new ApplicationError({ category:'NOT_FOUND', code:'PAYMENT_NOT_FOUND', message:'Payment not found.' });
    if (duplicate && (payment.status === 'CONFIRMED' || payment.status === 'REFUNDED')) {
      if(payment.status==='CONFIRMED') await this.notifyConfirmed(payment);
      return payment;
    }

    const verified = await this.provider.getPaymentStatus(normalized.providerPaymentId);
    this.assertVerified(payment,verified);

    if (!duplicate) await this.webhookEvents.create({
      id: randomUUID(), tenantId, provider: this.provider.id, eventId: normalized.eventId,
      providerPaymentId: normalized.providerPaymentId, receivedAt: new Date().toISOString(),
    });
    return this.applyStatus(payment, verified.status);
  }
}
