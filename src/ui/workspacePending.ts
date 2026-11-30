import {useState} from 'react';

export type PendingJourney='catalog-create'|'quote-create'|'expansion-create'|'conversation-send'|'followup-create';
export interface PendingScope {tenantId:string;membershipId:string;journey:PendingJourney;unitId?:string;conversationId?:string}
/** Owned by one authenticated workspace mount. Nothing is persisted in browser
 * storage, sent to another account, or cleared merely because a view unmounts. */
export class WorkspacePendingRequests {
 readonly sessionId=crypto.randomUUID();
 private readonly entries=new Map<string,{scope:PendingScope;value:unknown}>();
 scopeKey(scope:PendingScope):string{return JSON.stringify([this.sessionId,scope.tenantId,scope.membershipId,scope.journey,scope.unitId??null,scope.conversationId??null]);}
 read<T>(scope:PendingScope):T|null{
  const item=this.entries.get(this.scopeKey(scope));return item?structuredClone(item.value) as T:null;
 }
 write<T>(scope:PendingScope,value:T|null):void{
  const key=this.scopeKey(scope);if(value===null)this.entries.delete(key);else this.entries.set(key,{scope:{...scope},value:structuredClone(value)});
 }
 scopes(tenantId:string,membershipId:string):PendingScope[]{return [...this.entries.values()].filter(v=>v.scope.tenantId===tenantId&&v.scope.membershipId===membershipId).map(v=>({...v.scope}));}
}
export function useWorkspacePending<T>(store:WorkspacePendingRequests,scope:PendingScope):[T|null,(value:T|null)=>void]{
 const key=store.scopeKey(scope),[state,setState]=useState(()=>({key,value:store.read<T>(scope)}));
 const value=state.key===key?state.value:store.read<T>(scope);
 function update(next:T|null){store.write(scope,next);setState({key,value:next});}
 return [value,update];
}
