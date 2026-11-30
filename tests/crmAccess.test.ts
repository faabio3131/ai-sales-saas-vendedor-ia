import {describe,it,expect} from 'vitest';
import type {Request} from 'express';
import {canAdministerCrm,canReadOperationalCustomers,canReadFoodContacts} from '../src/crm/access';
import {requireCrmContext,requireCrmRevision,customerView,projectCustomer} from '../src/crm/httpAccess';
import {attendanceHash} from '../src/channels/evolutionAttendance';
import type {Customer} from '../src/customers/model';
const ctx=(role:string)=>({tenantId:'tenant-a',userId:'membership-a',role,requestId:'fixture'});
const request=(role:string,query:Record<string,unknown>={})=>({tenantContext:ctx(role),authPrincipal:{authUserId:'principal-a'},query} as unknown as Request);
describe('CRM RBAC approved policy',()=>{
 it.each([
  ['OWNER',true,true,true],['ADMIN',true,true,true],['MANAGER',false,true,true],['ATTENDANT',false,true,true],
  ['OPERATOR',false,true,true],['STAFF',false,true,true],['CASHIER',false,true,false],
  ['VIEWER',false,false,false],['DELIVERY',false,false,false],['UNKNOWN',false,false,false],['',false,false,false],['owner',false,false,false],
 ])('role %s admin=%s directory=%s food=%s',(role,admin,read,food)=>{
  expect(canAdministerCrm(role)).toBe(admin);expect(canReadOperationalCustomers(role)).toBe(read);expect(canReadFoodContacts(role)).toBe(food);
  for(const [access,allowed] of [['ADMIN',admin],['CUSTOMER_READ',read]] as const){
   if(allowed)expect(requireCrmContext(request(role),access)).toEqual(ctx(role));
   else expect(()=>requireCrmContext(request(role),access)).toThrow('CRM access is not authorized');
  }
 });
 it('requires actual principal and membership context; never accepts role from body',()=>{
  expect(()=>requireCrmContext({body:{role:'OWNER',tenantId:'tenant-a'}} as Request,'ADMIN')).toThrow();
  expect(()=>requireCrmContext({tenantContext:ctx('OWNER')} as Request,'ADMIN')).toThrow();
  expect(()=>requireCrmContext({...request('STAFF'),body:{role:'OWNER'}} as Request,'ADMIN')).toThrow();
 });
 it('requires revisions for administrative PATCH, allowing explicit null only for absent legacy memory',()=>{
  for(const body of [undefined,{},[],{expectedUpdatedAt:null},{expectedUpdatedAt:'invalid'},{expectedUpdatedAt:1}])
   expect(()=>requireCrmRevision(body)).toThrow('A current CRM revision is required');
  expect(()=>requireCrmRevision({expectedUpdatedAt:'2026-11-30T12:00:00.000Z'})).not.toThrow();
  expect(()=>requireCrmRevision({expectedUpdatedAt:null},true)).not.toThrow();
  expect(()=>requireCrmRevision({},true)).toThrow();
 });
 it('projects only allowlisted fields and verifies the same Evolution identity used by orders',()=>{
  const phone='5511990000000',row:Customer={id:'evo_'+attendanceHash('tenant-a','main',phone),tenantId:'tenant-a',name:'Contato fixture',status:'ACTIVE',phone,email:'private@example.test',externalIdentities:[{source:'evolution',value:'main:'+phone},{source:'other',value:'private-id'}],createdAt:'2026-11-30T12:00:00.000Z',updatedAt:'2026-11-30T12:00:00.000Z'};
  const directory={id:row.id,tenantId:row.tenantId,name:row.name,status:row.status};
  expect(projectCustomer(row,ctx('OWNER'),customerView(request('OWNER'),ctx('OWNER')))).toEqual(row);
  expect(projectCustomer(row,ctx('STAFF'),customerView(request('STAFF'),ctx('STAFF')))).toEqual(directory);
  expect(projectCustomer(row,ctx('OWNER'),customerView(request('OWNER',{view:'directory'}),ctx('OWNER')))).toEqual(directory);
  const food=customerView(request('ATTENDANT',{view:'food',unitId:'main'}),ctx('ATTENDANT'));
  expect(projectCustomer(row,ctx('ATTENDANT'),food)).toEqual({...directory,phone,externalIdentities:[{source:'evolution',value:'main:'+phone}]});
  expect(projectCustomer({...row,id:'evo_fake'},ctx('ATTENDANT'),food)).toBeNull();
  expect(projectCustomer({...row,status:'INACTIVE'},ctx('ATTENDANT'),food)).toBeNull();
  expect(projectCustomer(row,ctx('ATTENDANT'),{kind:'FOOD',unitId:'other'})).toBeNull();
  expect(()=>projectCustomer({...row,tenantId:'foreign'},ctx('STAFF'),{kind:'DIRECTORY'})).toThrow('Invalid customer scope');
  expect(()=>customerView(request('CASHIER',{view:'food',unitId:'main'}),ctx('CASHIER'))).toThrow();
  expect(()=>customerView(request('OWNER',{view:'full'}),ctx('OWNER'))).toThrow();
  expect(()=>customerView(request('OWNER',{view:'food',unitId:['main','other']}),ctx('OWNER'))).toThrow();
 });
});
