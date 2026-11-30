import {ApplicationError} from '../infrastructure/errors';
/** Rollback only the parallel read path. T05/T12 and all payment writers are
 * independent. No client-controlled selector and no authority cutover. */
export function requireHorizontalReadMode(value=process.env.HORIZONTAL_FINANCE_READ_MODE):void{
 if(value===undefined||value==='PARALLEL')return;
 throw new ApplicationError({category:'CONFLICT',statusCode:503,code:'HORIZONTAL_FINANCE_READ_DISABLED',
  message:'Parallel horizontal finance is unavailable; existing authorized reports remain independent.'});
}
