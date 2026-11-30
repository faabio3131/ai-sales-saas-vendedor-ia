import {ApplicationError} from './errors';

/** Matches the CRM form policy: a real civil date, bounded clock fields and
 * an explicit timezone. Date.parse alone silently rolls invalid dates over. */
export function isoTimestamp(value:unknown,code:string):string{
 const text=typeof value==='string'?value.trim():'';
 const match=/^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.exec(text);
 const day=match?new Date(match[1]+'T00:00:00.000Z'):new Date(NaN),time=Date.parse(text);
 if(!match||!Number.isFinite(day.valueOf())||day.toISOString().slice(0,10)!==match[1]||!Number.isFinite(time))
  throw new ApplicationError({category:'VALIDATION',code,message:'A valid timestamp with an explicit timezone is required.'});
 return new Date(time).toISOString();
}
