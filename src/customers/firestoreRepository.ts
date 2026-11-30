import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore,type Firestore,type Transaction } from 'firebase-admin/firestore';
import {ApplicationError} from '../infrastructure/errors';
import {crmConflict,definedFields,sameCrmSnapshot,assertEvolutionIdentityPreserved} from '../infrastructure/crmWrites';
import { CustomerMemoryRepository, CustomerRepository } from './contracts';
import { Customer, CustomerMemory, ExternalIdentity } from './model';

function db() {
  if (!getApps().length) {
    const projectId = process.env.FIREBASE_PROJECT_ID;
    initializeApp(projectId ? { projectId } : undefined);
  }
  return getFirestore();
}

function identityKey(identity: ExternalIdentity): string {
  return `${identity.source.trim().toLowerCase()}:${identity.value.trim().toLowerCase()}`;
}

function customerRecord(raw:FirebaseFirestore.DocumentData):Customer{
 const {externalIdentityKeys:_keys,...record}=raw;return record as Customer;
}
async function uniqueIdentities(database:Firestore,tx:Transaction,customer:Customer){
 for(const identity of customer.externalIdentities){
  const rows=await tx.get(database.collection('customers').where('tenantId','==',customer.tenantId).where('externalIdentityKeys','array-contains',identityKey(identity)));
  if(rows.docs.some(d=>d.id!==customer.id))
   throw new ApplicationError({category:'CONFLICT',code:'CUSTOMER_IDENTITY_ALREADY_EXISTS',message:'Customer identity already exists.'});
 }
}
export class FirestoreCustomerRepository implements CustomerRepository {
  async listByTenant(tenantId: string): Promise<Customer[]> {
    const snapshot = await db().collection('customers').where('tenantId', '==', tenantId).get();
    return snapshot.docs.map(doc=>customerRecord(doc.data()));
  }

  async findById(tenantId: string, id: string): Promise<Customer | null> {
    const doc = await db().collection('customers').doc(id).get();
    if (!doc.exists) return null;
    const customer = customerRecord(doc.data()!);
    return customer.tenantId === tenantId && customer.id===id ? customer : null;
  }

  async findByExternalIdentity(tenantId: string, identity: ExternalIdentity): Promise<Customer | null> {
    const key = identityKey(identity);
    const snapshot = await db().collection('customers')
      .where('tenantId', '==', tenantId)
      .where('externalIdentityKeys', 'array-contains', key)
      .limit(1)
      .get();
    if (snapshot.empty) return null;
    const raw = snapshot.docs[0].data();
    const { externalIdentityKeys: _ignored, ...customer } = raw;
    return customer as Customer;
  }

  async create(customer: Customer): Promise<Customer> {
    const database=db(),next=definedFields(customer);
    assertEvolutionIdentityPreserved(undefined,next);
    return database.runTransaction(async tx=>{
      await uniqueIdentities(database,tx,next);
      tx.create(database.collection('customers').doc(next.id),{...next,externalIdentityKeys:next.externalIdentities.map(identityKey)});
      return next;
    });
  }

  async update(customer: Customer,expected?:Customer): Promise<Customer> {
    const database=db(),ref=database.collection('customers').doc(customer.id),next=definedFields(customer);
    return database.runTransaction(async tx=>{
      const row=await tx.get(ref),current=row.exists?customerRecord(row.data()!):undefined;
      if(!current||current.id!==customer.id||current.tenantId!==customer.tenantId||current.createdAt!==customer.createdAt||!sameCrmSnapshot(current,expected))crmConflict();
      assertEvolutionIdentityPreserved(current,next);
      await uniqueIdentities(database,tx,next);
      tx.set(ref,{...next,externalIdentityKeys:next.externalIdentities.map(identityKey)},{merge:false});return next;
    });
  }
}

export class FirestoreCustomerMemoryRepository implements CustomerMemoryRepository {
  async findByCustomer(tenantId: string, customerId: string): Promise<CustomerMemory | null> {
    const doc = await db().collection('customerMemories').doc(`${tenantId}_${customerId}`).get();
    if (!doc.exists) return null;
    const memory = doc.data() as CustomerMemory;
    return memory.tenantId === tenantId && memory.customerId === customerId ? memory : null;
  }

  async upsert(memory: CustomerMemory,expected?:CustomerMemory|null): Promise<CustomerMemory> {
    const database=db(),ref=database.collection('customerMemories').doc(`${memory.tenantId}_${memory.customerId}`);
    return database.runTransaction(async tx=>{
      const row=await tx.get(ref),current=row.exists?row.data() as CustomerMemory:undefined;
      if(current&&(current.tenantId!==memory.tenantId||current.customerId!==memory.customerId))crmConflict();
      if((expected===null&&current)||(expected!==undefined&&expected!==null&&(!current||!sameCrmSnapshot(current,expected))))crmConflict();
      const next=definedFields(memory);
      tx.set(ref,next,{merge:false});return next;
    });
  }
}
