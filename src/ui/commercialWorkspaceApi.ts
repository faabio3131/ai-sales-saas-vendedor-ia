/** Browser boundary: use only existing tenant-authenticated API contracts.
 * Never return a mixed-tenant collection or expose raw server errors in the UI.
 */
export interface ScopedRecord {id:string;tenantId:string}
export function scopedRecord<T extends ScopedRecord>(data:unknown,tenant:string,id?:string):T {
 if(!tenant||!data||typeof data!=='object'||Array.isArray(data))throw Error('CRM_SCOPE_INVALID');
 const row=data as Partial<ScopedRecord>;
 if(row.tenantId!==tenant||typeof row.id!=='string'||!row.id||id!==undefined&&row.id!==id)
  throw Error('CRM_SCOPE_INVALID');
 return data as T;
}
export function scopedList<T extends ScopedRecord>(data:unknown,tenant:string):T[]{
 if(!Array.isArray(data))throw Error('CRM_RESPONSE_INVALID');
 const rows=data.map(row=>scopedRecord<T>(row,tenant));
 if(new Set(rows.map(row=>row.id)).size!==rows.length)throw Error('CRM_RESPONSE_INVALID');
 return rows;
}
const commercialOrderErrors:Record<string,string>={
 CATALOG_FIELDS_INVALID:'Confira os campos do produto ou serviço.',
 CATALOG_NAME_INVALID:'Informe um nome válido para o produto ou serviço.',
 CATALOG_TYPE_INVALID:'Selecione produto ou serviço.',
 CATALOG_PRICE_INVALID:'Informe um preço em reais válido, com até duas casas decimais.',
 CATALOG_ITEM_NOT_FOUND:'O item não está disponível nesta empresa. Atualize o catálogo.',
 CATALOG_ITEM_NOT_AVAILABLE:'O item deixou de estar ativo. Atualize o catálogo antes de criar o orçamento.',
 CATALOG_PRICE_REQUIRED:'Cadastre um preço válido para todos os itens do orçamento.',
 CATALOG_IDEMPOTENCY_CONFLICT:'A solicitação de cadastro já identifica outro conteúdo. Confira os registros antes de continuar.',
 COMMERCIAL_UNIT_REQUIRED:'Informe uma unidade válida para o orçamento.',
 COMMERCIAL_UNIT_NOT_CONFIGURED:'Configure o perfil e os módulos desta unidade antes de criar orçamentos.',
 COMMERCIAL_CAPABILITY_REQUIRED:'Os módulos vigentes da unidade não autorizam esta operação comercial.',
 COMMERCIAL_PLAN_FEATURE_REQUIRED:'O plano vigente da empresa não autoriza esta operação comercial.',
 COMMERCIAL_LEGACY_QUOTE_READ_ONLY:'Este orçamento legado está disponível apenas para consulta, sem atribuição automática de unidade.',
 QUOTE_FIELDS_INVALID:'Confira os campos e os itens do orçamento.',
 QUOTE_CUSTOMER_REQUIRED:'Selecione um cliente para o orçamento.',
 QUOTE_ITEMS_REQUIRED:'Inclua pelo menos um produto ou serviço no orçamento.',
 QUOTE_QUANTITY_INVALID:'Informe quantidades inteiras positivas para os itens.',
 QUOTE_AMOUNT_INVALID:'Os valores do orçamento excedem o limite permitido.',
 QUOTE_DISCOUNT_INVALID:'O desconto deve ser válido e não pode exceder o subtotal.',
 QUOTE_VALID_UNTIL_INVALID:'Informe a validade com data, horário e fuso explícitos.',
 QUOTE_VERSION_REQUIRED:'Atualize o orçamento antes de registrar uma alteração.',
 QUOTE_VERSION_CONFLICT:'O orçamento foi alterado em outra operação. Confira a versão atual antes de continuar.',
 QUOTE_CATALOG_CHANGED:'O catálogo foi alterado. Confira os preços atuais antes de criar o orçamento.',
 QUOTE_CUSTOMER_CHANGED:'O cadastro do cliente mudou. Atualize os dados antes de continuar.',
 QUOTE_OPPORTUNITY_CUSTOMER_MISMATCH:'A oportunidade não pertence ao cliente selecionado.',
 QUOTE_UNIT_PROFILE_CHANGED:'O perfil da unidade mudou. Atualize o orçamento antes de continuar.',
 QUOTE_IDEMPOTENCY_CONFLICT:'Esta solicitação já identifica outro orçamento. Confira os registros antes de continuar.',
 QUOTE_NOT_DRAFT:'O orçamento já saiu da etapa de rascunho. Confira seu estado atual.',
 QUOTE_NOT_SENT:'Registre a apresentação antes de registrar o aceite do cliente.',
 QUOTE_EXPIRED:'O prazo deste orçamento terminou. O aceite foi bloqueado.',
 QUOTE_NOT_FOUND:'O orçamento não está disponível nesta empresa.',
 EXPANSION_INPUT_INVALID:'Confira o cliente, o item e o motivo da oferta.',
 EXPANSION_CATALOG_ITEM_UNAVAILABLE:'Selecione um item ativo do catálogo com preço cadastrado.',
 EXPANSION_CATALOG_STALE:'O catálogo mudou desde a preparação da oferta. Revise o item e seu preço antes de continuar.',
 EXPANSION_POLICY_DENIED:'A política vigente da empresa não permite esta oferta.',
 EXPANSION_ENTITLEMENT_DENIED:'O plano vigente não autoriza este tipo de oferta.',
 SUBSCRIPTION_INACTIVE:'A assinatura da empresa não está ativa para esta operação.',
 SUBSCRIPTION_OUT_OF_PERIOD:'A assinatura não está no período válido para esta operação.',
 EXPANSION_IDEMPOTENCY_CONFLICT:'Esta solicitação já identifica outra oferta. Confira os registros antes de continuar.',
 EXPANSION_NOT_FOUND:'A oferta não está disponível nesta empresa.',
 EXPANSION_NOT_APPROVABLE:'A oferta não permite nova aprovação. Atualize seu estado.',
 EXPANSION_NOT_APPROVED:'Aprove a oferta antes de atribuir receita.',
 EXPANSION_PAYMENT_NOT_FOUND:'O pagamento selecionado não é elegível para este cliente e empresa.',
 PAYMENT_NOT_CONFIRMED:'Somente um pagamento confirmado pode receber a atribuição.',
 PAYMENT_ALREADY_ATTRIBUTED:'Este pagamento já foi atribuído a outra oferta.',
 EXPANSION_ALREADY_ATTRIBUTED:'A oferta já recebeu uma atribuição. Atualize os registros.',
};
const activityErrors:Record<string,string>={
 ...commercialOrderErrors,
 ACTIVITY_FEATURE_DENIED:'O plano vigente da empresa não autoriza esta ação de acompanhamento comercial.',
 CONVERSATION_SEND_INPUT_INVALID:'Confira o texto da mensagem antes de enviar.',
 CONVERSATION_STATE_INVALID:'O modo de atendimento informado não é válido. Atualize a conversa.',
 CONVERSATION_HUMAN_REQUIRED:'Assuma uma conversa aberta em atendimento humano antes de responder.',
 CONVERSATION_SEND_BUSY:'Existe um envio em processamento nesta conversa. Atualize o histórico e reconsulte a mesma solicitação.',
 CONVERSATION_SEND_UNCERTAIN:'O canal não confirmou o envio. Consulte o histórico e reconsulte a mesma solicitação. A reconsulta não repete um disparo de resultado incerto.',
 CONVERSATION_SEND_IDEMPOTENCY_CONFLICT:'A solicitação já identifica outro conteúdo. Atualize a conversa antes de continuar.',
 CONVERSATION_CHANNEL_UNVERIFIED:'O canal desta conversa ainda não possui um vínculo verificado para envio.',
 CONVERSATION_CHANNEL_UNAVAILABLE:'O canal está indisponível para este atendimento. Verifique sua conexão e as permissões da empresa.',
 CONVERSATION_CONTACT_WINDOW_EXPIRED:'O prazo autorizado para responder pelo canal terminou. Aguarde uma nova mensagem do cliente.',
 CONVERSATION_CONTACT_OPTED_OUT:'O cliente interrompeu o atendimento automático. O retorno à IA está bloqueado.',
 CONVERSATION_CUSTOMER_UNAVAILABLE:'O cadastro do cliente não está disponível para esta operação.',
 CONVERSATION_NOT_FOUND:'A conversa não está disponível nesta empresa. Atualize os registros.',
 CONVERSATION_MEDIA_NOT_FOUND:'O anexo não está disponível nesta conversa.',
 CONVERSATION_MEDIA_UNAVAILABLE:'O conteúdo deste anexo ainda não está disponível para consulta autorizada.',
 CONVERSATION_MEDIA_INVALID:'O conteúdo do anexo não pôde ser validado e foi bloqueado.',
 FOLLOWUP_INPUT_INVALID:'Confira os campos do retorno antes de agendar.',
 FOLLOWUP_SCHEDULE_INVALID:'Informe uma data de retorno válida com horário e fuso explícitos.',
 FOLLOWUP_REASON_REQUIRED:'Informe o motivo do retorno.',
 FOLLOWUP_OUTCOME_INVALID:'Selecione um resultado válido para o retorno.',
 FOLLOWUP_IDEMPOTENCY_CONFLICT:'Esta solicitação já identifica outro agendamento. Atualize os registros.',
 FOLLOWUP_BUSY:'O retorno está em processamento. Atualize os registros antes de alterá-lo.',
 FOLLOWUP_NOT_FOUND:'O retorno não está disponível nesta empresa. Atualize os registros.',
 FOLLOWUP_REFERENCE_NOT_FOUND:'O cliente ou a conversa deste retorno não está disponível nesta empresa.',
 CUSTOMER_NOT_FOUND:'O cliente não está disponível nesta empresa. Atualize os registros.',
 RECOVERY_POLICY_BLOCKED:'A política vigente da empresa bloqueou esta preparação de recuperação.',
 RECOVERY_CANDIDATE_CLOSED:'A oportunidade de recuperação já foi encerrada. Atualize os registros.',
 RECOVERY_CANDIDATE_NOT_FOUND:'A oportunidade de recuperação não está disponível nesta empresa.',
 RECOVERY_SOURCE_CHANGED:'A oportunidade mudou desde a detecção. Atualize e revise os registros antes de preparar a recuperação.',
 RECOVERY_REFERENCE_NOT_FOUND:'O cliente ou a oportunidade não está disponível nesta empresa. Atualize os registros.',
 RECOVERY_CONCURRENT_STATE_CHANGED:'A recuperação foi alterada em outra operação. Atualize os registros antes de continuar.',
 PILOT_FEATURE_DISABLED:'O envio pelo canal ainda não está habilitado para esta empresa e unidade.',
};
const definiteActivityRejections=new Set(['CRM_AUTH_DENIED','CRM_CONCURRENT_STATE_CHANGED','CRM_REVISION_REQUIRED','CRM_INPUT_INVALID','CONVERSATION_SEND_INPUT_INVALID','CONVERSATION_HUMAN_REQUIRED','CONVERSATION_SEND_IDEMPOTENCY_CONFLICT','CONVERSATION_CHANNEL_UNVERIFIED','CONVERSATION_CHANNEL_UNAVAILABLE','CONVERSATION_CONTACT_WINDOW_EXPIRED','CONVERSATION_CUSTOMER_UNAVAILABLE','CONVERSATION_NOT_FOUND','FOLLOWUP_INPUT_INVALID','FOLLOWUP_SCHEDULE_INVALID','FOLLOWUP_REASON_REQUIRED','FOLLOWUP_IDEMPOTENCY_CONFLICT','FOLLOWUP_REFERENCE_NOT_FOUND','CUSTOMER_NOT_FOUND','PILOT_FEATURE_DISABLED','ACTIVITY_FEATURE_DENIED',...Object.keys(commercialOrderErrors)]);
/** A confirmed precondition denial permits editing; ambiguous transport/response failures retain the same request. */
export function isActivityRequestRejected(code:unknown):boolean{return typeof code==='string'&&definiteActivityRejections.has(code);}
export function commercialError(code:unknown):string {
 if(typeof code==='string'&&Object.prototype.hasOwnProperty.call(activityErrors,code))return activityErrors[code];
 if(code==='CRM_AMOUNT_INVALID'||code==='OPPORTUNITY_VALUE_INVALID')return 'Informe um valor em reais válido, com até duas casas decimais.';
 if(code==='CRM_DATE_INVALID'||code==='OPPORTUNITY_NEXT_ACTION_AT_INVALID')return 'Informe a data com horário e fuso explícitos (ex.: 2026-12-01T14:00-03:00).';
 if(code==='CRM_INPUT_INVALID'||code==='LEAD_AI_OUTPUT_INVALID')return 'Confira os campos e os limites de tamanho antes de salvar.';
 if(code==='CUSTOMER_IDENTITY_ALREADY_EXISTS')return 'Esta identidade externa já pertence a outro cadastro.';
 if(code==='CUSTOMER_NAME_INVALID'||code==='CUSTOMER_PHONE_INVALID'||code==='CUSTOMER_EMAIL_INVALID')return 'Confira nome, telefone e e-mail do cliente.';
 if(code==='CRM_CHANNEL_IDENTITY_IMMUTABLE')return 'A identidade autenticada do canal não pode ser alterada pelo CRM.';
 if(code==='CRM_REVISION_REQUIRED')return 'Atualize os registros para obter a revisão atual antes de salvar.';
 if(code==='CRM_CONCURRENT_STATE_CHANGED')return 'O registro foi alterado em outra operação. Atualize os dados antes de editar novamente.';
 if(code==='CRM_SCOPE_INVALID'||code==='CRM_RESPONSE_INVALID')return 'A resposta não pôde ser validada para esta empresa. Nenhum dado será exibido.';
 if(code==='TENANT_ACCESS_DENIED'||code==='TENANT_CONTEXT_REQUIRED'||code==='AUTHENTICATED_PRINCIPAL_REQUIRED'||code==='CRM_AUTH_DENIED')return 'Acesso não autorizado. Entre novamente ou selecione uma empresa permitida.';
 return 'Não foi possível confirmar a operação. Consulte os registros antes de repetir.';
}
export async function commercialRequest(tenant:string,path:string,signal:AbortSignal,method:'GET'|'POST'|'PATCH'='GET',body?:unknown):Promise<unknown>{
 if(!tenant||!path.startsWith('/api/')||path.startsWith('//'))throw Error('CRM_SCOPE_INVALID');
 const response=await fetch(path,{method,credentials:'same-origin',signal,
  headers:{'x-tenant-id':tenant,...(body===undefined?{}:{'content-type':'application/json'})},
  ...(body===undefined?{}:{body:JSON.stringify(body)})});
 if(response.status===401)throw Error('CRM_AUTH_DENIED');
 let payload:{ok?:boolean;data?:unknown;error?:{code?:string}};
 try{payload=await response.json();}catch{throw Error(response.status===403?'CRM_AUTH_DENIED':'CRM_REQUEST_FAILED');}
 if(response.status===403&&!(typeof payload?.error?.code==='string'&&Object.prototype.hasOwnProperty.call(activityErrors,payload.error.code)))throw Error('CRM_AUTH_DENIED');
 if(!response.ok||payload?.ok!==true){
  const code=payload?.error?.code;
  if(response.status>=400&&response.status<600&&typeof code==='string'&&Object.prototype.hasOwnProperty.call(activityErrors,code))throw Error(code);
  if([400,409].includes(response.status)&&typeof code==='string'&&['CRM_CONCURRENT_STATE_CHANGED','CRM_REVISION_REQUIRED','CRM_CHANNEL_IDENTITY_IMMUTABLE','CRM_INPUT_INVALID','LEAD_AI_OUTPUT_INVALID','OPPORTUNITY_VALUE_INVALID','OPPORTUNITY_NEXT_ACTION_AT_INVALID','CUSTOMER_IDENTITY_ALREADY_EXISTS','CUSTOMER_NAME_INVALID','CUSTOMER_PHONE_INVALID','CUSTOMER_EMAIL_INVALID'].includes(code))throw Error(code);
  throw Error('CRM_REQUEST_FAILED');
 }
 return payload.data;
}
/** Only map recognized codes; no error body, token or customer data is rendered. */
export function financeFailureMessage(code:unknown):string {
 if(code==='CAPABILITY_EXECUTION_NOT_AUTHORIZED')return 'O relatório financeiro atual exige o módulo financeiro alimentar. A cobertura dos demais segmentos ainda não está disponível; nenhum total foi calculado.';
 if(code==='FINANCE_BUSINESS_PROFILE_REQUIRED')return 'Cadastre e confirme o perfil vigente da unidade antes de consultar o financeiro.';
 if(code==='FINANCE_SOURCE_LIMIT_EXCEEDED')return 'A consulta excedeu o limite de reconciliação segura. Solicite revisão do relatório; os totais não serão estimados.';
 if(code==='FINANCE_SCOPE_VIOLATION')return 'O escopo dos dados financeiros não pôde ser validado. Os totais foram bloqueados.';
 if(code==='TENANT_ACCESS_DENIED'||code==='FINANCE_ADMIN_ACCESS_DENIED'||code==='AUTHENTICATED_PRINCIPAL_REQUIRED')return 'Não há autorização para consultar o financeiro desta unidade.';
 return 'Não foi possível obter dados financeiros verificados para esta unidade.';
}
