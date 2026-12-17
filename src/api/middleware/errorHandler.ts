import { Request, Response, NextFunction } from 'express';
import { ApplicationError } from '../../infrastructure/errors';

const standardErrorNames = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'AbortError',
]);
const requestIdFormat = /^(?:req-[0-9]{1,8}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
const errorCodeFormat = /^[A-Z]{2,20}(?:_[A-Z]{2,20}){0,2}$/;

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof ApplicationError) {
    res.status(err.statusCode).json({ ok:false, error:{ category:err.category, code:err.code, message:err.message, retryable:err.retryable } });
    return;
  }

  const candidate = err as { type?: unknown; status?: unknown; code?: unknown } | null;
  if (candidate && (candidate.type === 'entity.too.large' || candidate.status === 413)) {
    res.status(413).json({ ok:false, error:{ category:'VALIDATION', code:'PAYLOAD_TOO_LARGE', message:'Request payload is too large.', retryable:false } });
    return;
  }

  const requestId = req.headers?.['x-request-id'];
  const errorName = err instanceof Error && standardErrorNames.has(err.name) ? err.name : 'Error';
  const code = candidate?.code;
  // Use the registered route template. Raw URLs can contain personal data and credentials.
  const routePath: unknown = req.route?.path;
  console.error(JSON.stringify({
    level: 'error',
    event: 'http.unhandled_exception',
    statusCode: 500,
    requestId: typeof requestId === 'string'
      ? (requestIdFormat.test(requestId) ? requestId : '[redacted]')
      : undefined,
    method: req.method,
    path: typeof routePath === 'string' ? routePath : '[unmatched]',
    errorName,
    errorCode: typeof code === 'string' && errorCodeFormat.test(code) ? code : undefined,
  }));

  res.status(500).json({ ok:false, error:{ category:'INTERNAL', code:'UNHANDLED_EXCEPTION', message:'Internal server error', retryable:false } });
}
