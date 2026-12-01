import {useEffect,useState} from 'react';
type Metric='aiActions'|'followUps'|'recoveryActions';
const labels:Record<Metric,string>={aiActions:'Ações de IA',followUps:'Retornos executados',recoveryActions:'Ações de recuperação'};
type Row={metric:Metric;used:number;limit:number;remaining:number;thresholds:number[];blocked:boolean};
type Snapshot={tenantId:string;periodKey:string;metrics:Row[]};
export function parseUsageQuotaSnapshot(value:unknown,tenantId:string):Snapshot{
 if(!value||typeof value!=='object')throw Error('QUOTA_SOURCE_INVALID');
 const v=value as Snapshot;
 if(v.tenantId!==tenantId||typeof v.periodKey!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(v.periodKey)||!Array.isArray(v.metrics)||v.metrics.length!==3)throw Error('QUOTA_SOURCE_INVALID');
 const seen=new Set<string>();
 for(const r of v.metrics){
  if(!r||!Object.hasOwn(labels,r.metric)||seen.has(r.metric)||![r.used,r.limit,r.remaining].every(x=>Number.isSafeInteger(x)&&x>=0)||r.remaining!==Math.max(0,r.limit-r.used)||r.blocked!==(r.used>=r.limit)||!Array.isArray(r.thresholds))throw Error('QUOTA_SOURCE_INVALID');
  const expected=[70,90,100].filter(n=>r.limit===0?n===100:BigInt(r.used)*100n>=BigInt(r.limit)*BigInt(n));
  if(JSON.stringify(expected)!==JSON.stringify(r.thresholds))throw Error('QUOTA_SOURCE_INVALID');
  seen.add(r.metric);
 }
 return {tenantId,periodKey:v.periodKey,metrics:v.metrics.map(r=>({metric:r.metric,used:r.used,limit:r.limit,remaining:r.remaining,blocked:r.blocked,thresholds:[...r.thresholds]}))};
}
export function UsageQuotaPanel({tenantId}:{tenantId:string}){
 const [state,setState]=useState<{tenantId:string;kind:'loading'|'error'|'ready';data?:Snapshot}>({tenantId,kind:'loading'}),[reload,setReload]=useState(0);
 useEffect(()=>{
  const c=new AbortController();setState({tenantId,kind:'loading'});
  void (async()=>{try{
   const res=await fetch('/api/plans/usage',{credentials:'same-origin',headers:{'x-tenant-id':tenantId},signal:c.signal,cache:'no-store'});
   if(!res.ok)throw Error('QUOTA_UNAVAILABLE');
   const payload=await res.json();if(payload.ok!==true)throw Error('QUOTA_UNAVAILABLE');
   const data=parseUsageQuotaSnapshot(payload.data,tenantId);if(!c.signal.aborted)setState({tenantId,kind:'ready',data});
  }catch{if(!c.signal.aborted)setState({tenantId,kind:'error'});}})();
  return ()=>c.abort();
 },[tenantId,reload]);
 const visible=state.tenantId===tenantId?state:{tenantId,kind:'loading' as const};
 return <section aria-label="Consumo e limites do plano" className="mt-5 rounded-2xl border border-slate-700 bg-slate-900/70 p-5">
  <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold text-white">Consumo e limites do plano</h2><button type="button" className="min-h-11 rounded-lg border border-slate-600 px-3 text-sm text-white" onClick={()=>setReload(x=>x+1)}>Atualizar consumo</button></div>
  {visible.kind==='loading'&&<p role="status" className="mt-3 text-slate-300">Carregando consumo…</p>}
  {visible.kind==='error'&&<p role="alert" className="mt-3 text-amber-200">Consumo indisponível. Não foi possível confirmar os limites atuais.</p>}
  {visible.kind==='ready'&&visible.data&&<><p className="mt-2 text-sm text-slate-400">Mês UTC: {visible.data.periodKey}. Inclui ações reservadas ou incertas.</p>
   <div className="mt-4 grid gap-3 sm:grid-cols-3">{visible.data.metrics.map(r=>{
    const threshold=r.thresholds.at(-1),percent=r.limit===0?100:Math.min(100,Math.floor(r.used/r.limit*100));
    return <article key={r.metric} className="rounded-xl border border-slate-700 bg-slate-950 p-4"><h3 className="text-sm font-medium text-white">{labels[r.metric]}</h3>
     <p className="mt-2 text-lg font-bold text-white">{r.used.toLocaleString('pt-BR')} / {r.limit.toLocaleString('pt-BR')}</p>
     <progress aria-label={labels[r.metric]+' — percentual consumido'} className="mt-2 w-full" max={100} value={percent}/>
     <p className="mt-1 text-sm text-slate-300">{r.remaining.toLocaleString('pt-BR')} disponíveis</p>
     {threshold!==undefined&&<p role="status" className={r.blocked?'mt-2 text-sm text-rose-200':'mt-2 text-sm text-amber-200'}>{r.blocked?'Limite atingido ou recurso não incluído.':threshold+'% do limite atingido.'}</p>}
    </article>;
   })}</div></>}
 </section>;
}
