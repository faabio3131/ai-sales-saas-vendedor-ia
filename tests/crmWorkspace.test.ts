import {describe,it,expect} from 'vitest';
import {parseCrmData,brlMinor,leadDraft,leadFields,opportunityDraft,opportunityFields,blankLead,blankOpportunity,createFields,stagePatch} from '../src/ui/crmWorkspace';
import type {Customer} from '../src/customers/model';
import type {Lead,Opportunity} from '../src/leads/model';
const now='2026-11-30T12:00:00.000Z',tenantId='a',common={tenantId,createdAt:now,updatedAt:now};
const c:Customer={...common,id:'c',name:'Cliente',status:'ACTIVE',externalIdentities:[]};
const l:Lead={...common,id:'l',customerId:c.id,stage:'NOVO',interest:'Plano',budgetMinor:1234,confidence:0.8};
const o:Opportunity={...common,id:'o',customerId:c.id,leadId:l.id,stage:'NOVO',currency:'BRL',title:'Proposta',estimatedValueMinor:1200,nextAction:'Ligar',nextActionAt:now};
describe('CRM workspace canonical response and form boundaries',()=>{
 it('validates all three collections and their identity links',()=>{
  expect(parseCrmData([c],[l],[o],tenantId)).toEqual({customers:[c],leads:[l],opportunities:[o]});
  for(const candidate of [{...l,customerId:'missing'},{...l,tenantId:'b'},{...l,stage:'unknown'},{...l,budgetMinor:1.2},{...l,confidence:2}])
   expect(()=>parseCrmData([c],[candidate],[o],tenantId)).toThrow();
  for(const candidate of [{...o,leadId:'missing'},{...o,currency:'USD'},{...o,estimatedValueMinor:-1},{...o,nextActionAt:'invalid'}])
   expect(()=>parseCrmData([c],[l],[candidate],tenantId)).toThrow();
  expect(()=>parseCrmData([{...c,externalIdentities:[null]}],[l],[o],tenantId)).toThrow();
  expect(()=>parseCrmData([c,c],[l],[o],tenantId)).toThrow();
 });
 it('parses exact BRL minor units and rejects precision, overflow and malformed amounts',()=>{
  expect(brlMinor('12,34')).toBe(1234);expect(brlMinor('0')).toBe(0);
  expect(brlMinor('90071992547409,91')).toBe(Number.MAX_SAFE_INTEGER);
  for(const raw of ['90071992547409,92','-1','1e5','1.234','1,2,3','x','9'.repeat(30)])expect(()=>brlMinor(raw)).toThrow('CRM_AMOUNT_INVALID');
  expect(brlMinor('')).toBeUndefined();
 });
 it('patches only changed fields and preserves read-only confidence',()=>{
  expect(leadFields(leadDraft(l),l)).toEqual({});
  expect(stagePatch('QUALIFICADO',l,leadFields({...leadDraft(l),budget:'',interest:'Novo'},l))).toEqual({stage:'QUALIFICADO',budgetMinor:null,interest:'Novo',expectedUpdatedAt:now});
  expect(createFields(leadFields(blankLead()))).toEqual({});
  expect(opportunityFields(opportunityDraft(o),o)).toEqual({});
  expect(opportunityFields({...opportunityDraft(o),value:'0',title:'',nextActionAt:''},o)).toEqual({estimatedValueMinor:0,title:null,nextActionAt:null});
 });
 it('requires an explicit offset for opportunity dates and never invents values',()=>{
  expect(createFields(opportunityFields(blankOpportunity()))).toEqual({});
  expect(opportunityFields({...blankOpportunity(),nextActionAt:'2026-12-01T14:00-03:00'})).toEqual({nextActionAt:'2026-12-01T17:00:00.000Z'});
  for(const date of ['2026-12-01T14:00','not a date','2026-02-30T14:00-03:00','2026-12-01T24:00Z'])expect(()=>opportunityFields({...blankOpportunity(),nextActionAt:date})).toThrow('CRM_DATE_INVALID');
 });
});
