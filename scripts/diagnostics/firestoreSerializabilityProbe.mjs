// Diagnostic only. Independent synthetic clients, no business or production data.
// Regression class: firebase/firebase-tools#11241. A transaction must not
// acknowledge a stale selected document after an intervening conflicting write.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Firestore} from '@google-cloud/firestore';
assert.equal(process.env.NODE_ENV,'test');
assert.equal(process.env.FIRESTORE_EMULATOR_HOST,'127.0.0.1:8089');
assert.equal(process.env.FIREBASE_PROJECT_ID,'demo-atendevende-t10');
assert(!process.env.GOOGLE_APPLICATION_CREDENTIALS);
const options={projectId:'demo-atendevende-t10',host:'127.0.0.1:8089',ssl:false};
const reader=new Firestore(options),writer=new Firestore(options);
let failed=0,complete=0;
try{
 // Prewarm both independent channels before introducing the race.
 await reader.collection('diagWarmup').doc('reader').get();
 await writer.collection('diagWarmup').doc('writer').get();
 for(let rep=1;rep<=12;rep++){
  const prefix='iso_'+randomUUID().replaceAll('-','');
  const parent=reader.collection(prefix+'_parents').doc('p');
  const selected=reader.collection(prefix+'_records').doc('r');
  const writerRef=writer.doc(selected.path);
  const group=prefix+'_group',tag=prefix;
  const batch=reader.batch();
  batch.create(parent,{observed:-1});
  batch.create(selected,{active:true,revision:1});
  batch.create(parent.collection(group).doc('g'),{ids:[tag]});
  await batch.commit();
  let attempts=0, outside, outsideOutcome, outsideBeforeReturn=false;
  let observed=-1;
  const start=Date.now();
  try{
   await reader.runTransaction(async tx=>{
    attempts++;
    const [p]=await tx.getAll(parent);
    assert(p.exists);
    const rows=await tx.get(reader.collection(prefix+'_records').where('active','==',true).select('revision').limit(10));
    assert.equal(rows.size,1);
    const g=await tx.get(reader.collectionGroup(group).where('ids','array-contains',tag));
    assert.equal(g.size,1);
    observed=rows.docs[0].get('revision');
    if(attempts===1){
     outside=writerRef.update({revision:2}).then(()=>{outsideOutcome={ok:true,elapsedMs:Date.now()-start};},e=>{outsideOutcome={ok:false,code:e?.code??'UNKNOWN'};});
     // Give the conflicting writer time to finish, while the read transaction is open.
     // This delay is only in the diagnostic, never in production or the original probe.
     await Promise.race([outside,delay(500)]);
     outsideBeforeReturn=outsideOutcome?.ok===true;
    }
    tx.update(parent,{observed});
   });
   if(outside)await outside;
   const [p,r]=await reader.getAll(parent,selected);
   // If the first transaction observed revision 1 and the external conflicting
   // write completed before its callback returned, a one-attempt successful
   // commit has failed the stated serializable-read regression check.
   const staleCommit=outsideBeforeReturn&&attempts===1&&observed===1;
   const passed=outsideOutcome?.ok===true&&!staleCommit&&r.get('revision')===2&&p.get('observed')===observed&&[1,2].includes(observed);
   if(!passed)failed++;
   complete++;
   console.log('ISOLATION_PROBE '+JSON.stringify({rep,attempts,observed,outsideBeforeReturn,outsideOutcome,staleCommit,passed}));
  }catch(e){
   if(outside)await outside;
   failed++;complete++;
   console.log('ISOLATION_PROBE '+JSON.stringify({rep,attempts,observed,outsideBeforeReturn,outsideOutcome,errorCode:e?.code??'UNKNOWN',passed:false}));
  }
 }
}finally{await Promise.all([reader.terminate(),writer.terminate()]);}
console.log('ISOLATION_TOTAL '+JSON.stringify({complete,failed}));
assert.equal(complete,12);
assert.equal(failed,0);
