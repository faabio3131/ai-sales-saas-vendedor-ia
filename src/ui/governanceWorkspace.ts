import {GOVERNED_TOOLS,type AutonomyPolicy,type GovernedTool,type HumanApproval,type ToolReceipt,type ToolRequest} from '../governance/model';

export const governanceTools:Record<GovernedTool,string>={ORDER_STATUS:'Consultar pedido',ORDER_DRAFT:'Criar rascunho de pedido',ORDER_CONFIRM:'Confirmar pedido',PAYMENT_CREATE:'Criar cobrança',PRODUCTION_RELEASE:'Liberar produção',RECOVERY_PREPARE:'Preparar recuperação'};
export const governanceModes={ASSIST:'Assistência com aprovação humana',COPILOT:'Copiloto com aprovação humana',AUTONOMOUS_GOVERNED:'Autonomia dentro dos limites aprovados'};
export const governanceMoney=(minor:number)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency:'BRL'}).format(minor/100);
const ID=/^[A-Za-z0-9_:-]{6,90}$/;
const errors:Record<string,string>={
 GOVERNANCE_SCOPE_INVALID:'A resposta não pertence à empresa, unidade ou operação selecionada. Os dados foram bloqueados.',
 GOVERNANCE_RESPONSE_INVALID:'A resposta não pôde ser validada. Consulte a situação da operação antes de continuar.',
 GOVERNANCE_AMOUNT_INVALID:'Informe um valor de R$ 0,00 a R$ 1.000.000,00 com até duas casas decimais.',
 GOVERNANCE_INPUT_INVALID:'Confira os campos e selecione os registros atuais antes de preparar o comando.',
 GOVERNANCE_AUTH_DENIED:'Seu acesso não permite esta operação. Confira a empresa e sua sessão.',
 GOVERNANCE_REQUEST_FAILED:'Não foi possível confirmar o resultado. Preserve a referência e solicite revisão antes de repetir.',
 AUTONOMY_POLICY_VERSION_CONFLICT:'A política mudou. Atualize a política e confira os limites antes de continuar.',
 AUTONOMY_POLICY_INVALID:'Confira o modo, as ferramentas e os limites. O limite de cobrança não pode superar o limite de pedido.',
 AUTONOMY_TOOL_NOT_ENABLED:'A ferramenta não está autorizada pela política vigente.',
 AUTONOMY_APPROVAL_TOOL_NOT_ALLOWED:'A política vigente não permite aprovar esta ferramenta.',
 AUTONOMY_HUMAN_APPROVAL_REQUIRED:'Esta operação exige uma aprovação humana específica antes da execução.',
 AUTONOMY_APPROVAL_SCOPE_DENIED:'A aprovação não é válida para este comando, operador, limite, prazo ou versão da política.',
 AUTONOMY_APPROVAL_NOT_FOUND:'A aprovação não está disponível nesta empresa e unidade.',
 AUTONOMY_APPROVAL_ALREADY_USED:'A aprovação já foi consumida ou revogada. Consulte a situação atual.',
 AUTONOMY_APPROVAL_EXPIRY_INVALID:'A aprovação deve expirar no futuro em, no máximo, uma hora.',
 AUTONOMY_APPROVAL_INVALID:'Confira o operador, o limite e a validade da aprovação.',
 AUTONOMY_SUPERFLUOUS_APPROVAL:'A política mudou e esta operação já não aceita a aprovação informada. Revise a política.',
 AUTONOMY_CONFIRMATION_STALE:'O pedido mudou desde a confirmação. Consulte a versão e a mensagem atuais.',
 AUTONOMY_CUSTOMER_CHANNEL_UNVERIFIED:'A confirmação não possui evidência autenticada válida do cliente. Confira a conversa original.',
 AUTONOMY_CONFIRMED_ORDER_REQUIRED:'O pedido precisa de confirmação válida do cliente antes desta operação.',
 AUTONOMY_ORDER_NOT_FOUND:'O pedido não está disponível nesta unidade.',
 AUTONOMY_ORDER_SCOPE_DENIED:'O pedido não pertence à empresa e unidade selecionadas.',
 AUTONOMY_ORDER_INVALID:'O estado ou o valor do pedido não permite esta operação.',
 AUTONOMY_RISK_ESCALATION_REQUIRED:'O pedido possui uma exceção que exige revisão humana.',
 AUTONOMY_RECOVERY_CANDIDATE_NOT_FOUND:'A oportunidade de recuperação não está disponível nesta empresa.',
 AUTONOMY_RECOVERY_CONSENT_REQUIRED:'A recuperação exige consentimento autenticado do cliente para esta unidade.',
 AUTONOMY_IDEMPOTENCY_CONFLICT:'A referência já pertence a outro comando. Preserve os registros e solicite revisão.',
 AUTONOMY_EXECUTION_UNCERTAIN:'A operação ficou pendente de revisão humana. Não crie outra solicitação para repetir o efeito.',
 AUTONOMY_REPLAY_REQUIRES_HUMAN_REVIEW:'A operação anterior ainda exige revisão humana. A repetição está bloqueada.',
 AUTONOMY_RECEIPT_NOT_FOUND:'Ainda não há recibo disponível para este operador nesta empresa e unidade. A operação permanece pendente de revisão.',
};
export const governanceError=(value:unknown)=>typeof value==='string'&&Object.hasOwn(errors,value)?errors[value]:errors.GOVERNANCE_REQUEST_FAILED;
export function governanceDefiniteRejection(code:unknown):boolean{
 return typeof code==='string'&&Object.hasOwn(errors,code)&&!['GOVERNANCE_REQUEST_FAILED','GOVERNANCE_RESPONSE_INVALID','GOVERNANCE_SCOPE_INVALID','AUTONOMY_EXECUTION_UNCERTAIN','AUTONOMY_REPLAY_REQUIRES_HUMAN_REVIEW','AUTONOMY_IDEMPOTENCY_CONFLICT'].includes(code);
}
function object(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))throw Error('GOVERNANCE_RESPONSE_INVALID');return v as Record<string,unknown>;}
function integer(v:unknown,min=0,max=100_000_000):v is number{return Number.isSafeInteger(v)&&Number(v)>=min&&Number(v)<=max;}
function stamp(v:unknown):v is string{return typeof v==='string'&&Number.isFinite(Date.parse(v));}
function tool(v:unknown):v is GovernedTool{return typeof v==='string'&&(GOVERNED_TOOLS as readonly string[]).includes(v);}
export function governanceScoped<T extends {tenantId:string;unitId:string}>(raw:unknown,t:string,u:string):T{
 const v=object(raw);if(!t||!u||v.tenantId!==t||v.unitId!==u)throw Error('GOVERNANCE_SCOPE_INVALID');return v as unknown as T;
}
export function governancePolicy(raw:unknown,t:string,u:string):AutonomyPolicy{
 const v=governanceScoped<AutonomyPolicy>(raw,t,u);
 if(!integer(v.version)||!Object.hasOwn(governanceModes,v.mode)||!Array.isArray(v.allowedTools)||v.allowedTools.some(x=>!tool(x))||new Set(v.allowedTools).size!==v.allowedTools.length||!integer(v.maxOrderMinor)||!integer(v.maxPaymentMinor)||v.maxPaymentMinor>v.maxOrderMinor||typeof v.updatedBy!=='string'||!(stamp(v.updatedAt)||v.version===0&&v.updatedAt===''))throw Error('GOVERNANCE_RESPONSE_INVALID');
 return v;
}
export function governanceActor(raw:unknown,tenantId:string):string{
 const v=object(raw);if(v.tenantId!==tenantId||typeof v.userId!=='string'||!ID.test(v.userId)||!['OWNER','ADMIN'].includes(String(v.role)))throw Error('GOVERNANCE_SCOPE_INVALID');return v.userId;
}
export function governanceApproval(raw:unknown,t:string,u:string,id?:string):HumanApproval{
 const v=governanceScoped<HumanApproval>(raw,t,u);
 if(typeof v.id!=='string'||!ID.test(v.id)||id!==undefined&&v.id!==id||!tool(v.tool)||!/^[a-f0-9]{64}$/.test(v.requestHash)||!integer(v.policyVersion,1)||!integer(v.maxAmountMinor)||typeof v.granteeUserId!=='string'||!ID.test(v.granteeUserId)||typeof v.approvedBy!=='string'||!ID.test(v.approvedBy)||!stamp(v.createdAt)||!stamp(v.expiresAt)||!['APPROVED','CONSUMED','REVOKED'].includes(v.status))throw Error('GOVERNANCE_RESPONSE_INVALID');
 return v;
}
export function governanceReceipt(raw:unknown,t:string,u:string,actorId:string,command:Pick<ToolRequest,'tool'|'idempotencyKey'|'approvalId'>):ToolReceipt{
 const v=governanceScoped<ToolReceipt>(raw,t,u);
 if(v.actorId!==actorId||v.idempotencyKey!==command.idempotencyKey||v.tool!==command.tool||v.approvalId!==command.approvalId)throw Error('GOVERNANCE_SCOPE_INVALID');
 if(!/^[a-f0-9]{64}$/.test(v.id)||!/^[a-f0-9]{64}$/.test(v.requestHash)||!integer(v.policyVersion,1)||!stamp(v.createdAt)||!stamp(v.updatedAt)||!['RESERVED','COMPLETED','REVIEW_REQUIRED'].includes(v.status)||v.result!==undefined&&(!v.result||typeof v.result!=='object'||Array.isArray(v.result)))throw Error('GOVERNANCE_RESPONSE_INVALID');
 return v;
}
export async function governanceRequest(tenantId:string,path:string,signal:AbortSignal,method:'GET'|'POST'|'PUT'='GET',body?:unknown):Promise<unknown>{
 if(!tenantId||!path.startsWith('/api/'))throw Error('GOVERNANCE_SCOPE_INVALID');
 let response:Response;
 try{response=await fetch(path,{method,credentials:'same-origin',signal,headers:{'x-tenant-id':tenantId,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})});}catch(e){if(signal.aborted)throw e;throw Error('GOVERNANCE_REQUEST_FAILED');}
 let payload:Record<string,unknown>;
 try{payload=object(await response.json());}catch{throw Error('GOVERNANCE_REQUEST_FAILED');}
 if(!response.ok||payload.ok!==true){
  const code=payload.error&&typeof payload.error==='object'?(payload.error as {code?:unknown}).code:undefined;
  if(typeof code==='string'&&Object.hasOwn(errors,code))throw Error(code);
  throw Error([401,403].includes(response.status)?'GOVERNANCE_AUTH_DENIED':'GOVERNANCE_REQUEST_FAILED');
 }
 return payload.data;
}
export function governanceAmount(value:string):number{
 if(!/^\d{1,7}(?:[,.]\d{1,2})?$/.test(value.trim()))throw Error('GOVERNANCE_AMOUNT_INVALID');
 const [whole,fraction='']=value.trim().replace(',','.').split('.'),amount=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 if(!integer(amount))throw Error('GOVERNANCE_AMOUNT_INVALID');return amount;
}
export function governanceNeedsApproval(policy:AutonomyPolicy,command:ToolRequest,amountMinor:number):boolean{
 return command.tool!=='ORDER_STATUS'&&(policy.mode!=='AUTONOMOUS_GOVERNED'||(command.tool==='PAYMENT_CREATE'?amountMinor>policy.maxPaymentMinor:command.tool==='ORDER_DRAFT'?policy.maxOrderMinor===0:amountMinor>policy.maxOrderMinor));
}
export function governanceCommand(tool:GovernedTool,payload:Record<string,unknown>):ToolRequest{
 if(!Object.hasOwn(governanceTools,tool))throw Error('GOVERNANCE_INPUT_INVALID');
 return {tool,idempotencyKey:'govui_'+crypto.randomUUID().replace(/-/g,''),payload:structuredClone(payload)};
}
/** Browser verification of the existing server canonical request hash; never an authorization. */
export async function governanceHash(tenantId:string,unitId:string,command:ToolRequest):Promise<string>{
 const canonical=(v:unknown):string=>Array.isArray(v)?'['+v.map(canonical).join(',')+']':v!==null&&typeof v==='object'?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical((v as Record<string,unknown>)[k])).join(',')+'}':JSON.stringify(v);
 const bytes=new TextEncoder().encode(canonical({tenantId,unitId,tool:command.tool,key:command.idempotencyKey,payload:command.payload}));
 return [...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(v=>v.toString(16).padStart(2,'0')).join('');
}
/** Minimal UI hold survives navigation/reload, without storing customer data or authority.
 * Only a verified response clears it. Server receipts remain authoritative. */
export interface GovernanceHold {key:string;tool:GovernedTool;hash:string;actorId:string;approvalId?:string;startedAt:string}
const holdKey=(tenantId:string,unitId:string)=>'governance-pending:'+JSON.stringify([tenantId,unitId]);
export function readGovernanceHold(tenantId:string,unitId:string):GovernanceHold|null{
 const raw=sessionStorage.getItem(holdKey(tenantId,unitId));if(raw===null)return null;
 try{const v=object(JSON.parse(raw));if(typeof v.key!=='string'||!ID.test(v.key)||!tool(v.tool)||typeof v.hash!=='string'||!/^[a-f0-9]{64}$/.test(v.hash)||typeof v.actorId!=='string'||!ID.test(v.actorId)||v.approvalId!==undefined&&(typeof v.approvalId!=='string'||!ID.test(v.approvalId))||!stamp(v.startedAt))throw Error();return v as unknown as GovernanceHold;}catch{throw Error('GOVERNANCE_RESPONSE_INVALID');}
}
export function writeGovernanceHold(tenantId:string,unitId:string,command:ToolRequest,actorId:string,hash:string):void{
 sessionStorage.setItem(holdKey(tenantId,unitId),JSON.stringify({key:command.idempotencyKey,tool:command.tool,hash,actorId,...(command.approvalId?{approvalId:command.approvalId}:{}),startedAt:new Date().toISOString()}));
}
export function clearGovernanceHold(tenantId:string,unitId:string):void{sessionStorage.removeItem(holdKey(tenantId,unitId));}
