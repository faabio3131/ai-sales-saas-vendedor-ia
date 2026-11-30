import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { LeadRepository, OpportunityRepository } from './contracts';
import { Lead, Opportunity } from './model';
import {crmConflict,definedFields,sameCrmSnapshot} from '../infrastructure/crmWrites';

function db() {
  if (!getApps().length) {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    initializeApp(projectId ? { projectId } : undefined);
  }
  return getFirestore();
}

export class FirestoreLeadRepository implements LeadRepository {
  async listByTenant(tenantId: string): Promise<Lead[]> {
    const snapshot = await db().collection('leads').where('tenantId', '==', tenantId).get();
    return snapshot.docs.map((doc) => doc.data() as Lead);
  }

  async findById(tenantId: string, id: string): Promise<Lead | null> {
    const doc = await db().collection('leads').doc(id).get();
    if (!doc.exists) return null;
    const lead = doc.data() as Lead;
    return lead.tenantId === tenantId && lead.id===id ? lead : null;
  }

  async findActiveByCustomer(tenantId: string, customerId: string): Promise<Lead | null> {
    const snapshot = await db().collection('leads')
      .where('tenantId', '==', tenantId)
      .where('customerId', '==', customerId)
      .get();
    const leads = snapshot.docs.map((doc) => doc.data() as Lead);
    const active=leads.filter(lead=>!['FECHADO','PERDIDO'].includes(lead.stage));
    if(active.length>1)crmConflict();
    return active[0]??null;
  }

  async create(lead: Lead): Promise<Lead> {
    const database=db();
    return database.runTransaction(async tx=>{
      const customer=await tx.get(database.collection('customers').doc(lead.customerId));
      if(customer.get('id')!==lead.customerId||customer.get('tenantId')!==lead.tenantId)crmConflict();
      if(lead.conversationId){
        const conv=await tx.get(database.collection('conversations').doc(lead.conversationId));
        if(conv.get('id')!==lead.conversationId||conv.get('tenantId')!==lead.tenantId||conv.get('customerId')!==lead.customerId)crmConflict();
      }
      const rows=await tx.get(database.collection('leads').where('tenantId','==',lead.tenantId).where('customerId','==',lead.customerId));
      const active=rows.docs.map(d=>{const v=d.data() as Lead;if(v.id!==d.id||v.tenantId!==lead.tenantId||v.customerId!==lead.customerId)crmConflict();return v;}).filter(v=>!['FECHADO','PERDIDO'].includes(v.stage));
      if(active.length>1)crmConflict();
      if(active.length)return active[0];
      const next=definedFields(lead);tx.create(database.collection('leads').doc(next.id),next);return next;
    });
  }

  async update(lead: Lead,expected?:Lead): Promise<Lead> {
    const database=db(),ref=database.collection('leads').doc(lead.id);
    return database.runTransaction(async tx=>{
      const current=(await tx.get(ref)).data() as Lead|undefined;
      if(!current||current.id!==lead.id||current.tenantId!==lead.tenantId||current.customerId!==lead.customerId||
        current.conversationId!==lead.conversationId||current.createdAt!==lead.createdAt||!sameCrmSnapshot(current,expected))crmConflict();
      if(!['FECHADO','PERDIDO'].includes(lead.stage)){
        const rows=await tx.get(database.collection('leads').where('tenantId','==',lead.tenantId).where('customerId','==',lead.customerId));
        if(rows.docs.some(d=>d.id!==lead.id&&!['FECHADO','PERDIDO'].includes(String(d.get('stage')))))crmConflict();
      }
      const next=definedFields(lead);tx.set(ref,next,{merge:false});return next;
    });
  }
}

export class FirestoreOpportunityRepository implements OpportunityRepository {
  async listByTenant(tenantId: string): Promise<Opportunity[]> {
    const snapshot = await db().collection('opportunities').where('tenantId', '==', tenantId).get();
    return snapshot.docs.map((doc) => doc.data() as Opportunity);
  }

  async findById(tenantId: string, id: string): Promise<Opportunity | null> {
    const doc = await db().collection('opportunities').doc(id).get();
    if (!doc.exists) return null;
    const opportunity = doc.data() as Opportunity;
    return opportunity.tenantId === tenantId && opportunity.id===id ? opportunity : null;
  }

  async create(opportunity: Opportunity): Promise<Opportunity> {
    const database=db();
    return database.runTransaction(async tx=>{
      if(opportunity.leadId){
        const lead=await tx.get(database.collection('leads').doc(opportunity.leadId));
        if(lead.get('id')!==opportunity.leadId||lead.get('tenantId')!==opportunity.tenantId||lead.get('customerId')!==opportunity.customerId||lead.get('stage')!==opportunity.stage)crmConflict();
      }
      const customer=await tx.get(database.collection('customers').doc(opportunity.customerId));
      if(customer.get('id')!==opportunity.customerId||customer.get('tenantId')!==opportunity.tenantId)crmConflict();
      const next=definedFields(opportunity);tx.create(database.collection('opportunities').doc(next.id),next);return next;
    });
  }

  async update(opportunity: Opportunity,expected?:Opportunity): Promise<Opportunity> {
    const database=db(),ref=database.collection('opportunities').doc(opportunity.id);
    return database.runTransaction(async tx=>{
      const current=(await tx.get(ref)).data() as Opportunity|undefined;
      if(!current||current.id!==opportunity.id||current.tenantId!==opportunity.tenantId||current.customerId!==opportunity.customerId||
        current.leadId!==opportunity.leadId||current.currency!==opportunity.currency||current.createdAt!==opportunity.createdAt||!sameCrmSnapshot(current,expected))crmConflict();
      const next=definedFields(opportunity);tx.set(ref,next,{merge:false});return next;
    });
  }
}
