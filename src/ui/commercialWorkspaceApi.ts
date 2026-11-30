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
export function commercialError(code:unknown):string {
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
 if(response.status===401||response.status===403)throw Error('CRM_AUTH_DENIED');
 const payload=await response.json() as {ok?:boolean;data?:unknown;error?:{code?:string}};
 if(!response.ok||payload?.ok!==true){
  const code=payload?.error?.code;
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
