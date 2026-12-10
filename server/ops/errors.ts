// Typed API errors. Messages are written for the operator reading them in
// the ops UI: what happened and what to do next.
export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const denied = (msg = 'You do not have access to this.', code = 'forbidden') => new ApiError(403, code, msg);
export const notFound = (what = 'record') => new ApiError(404, 'not_found', `That ${what} does not exist or is not available to you.`);
export const conflict = (code: string, msg: string, details?: Record<string, unknown>) => new ApiError(409, code, msg, details);
export const invalid = (msg: string, details?: Record<string, unknown>) => new ApiError(400, 'invalid', msg, details);
/** 422: the request is well-formed but names something this record does not offer. */
export const unprocessable = (code: string, msg: string, details?: Record<string, unknown>) => new ApiError(422, code, msg, details);
export const unauthenticated = (msg = 'Sign in to continue.') => new ApiError(401, 'unauthenticated', msg);
export const unavailable = (code: string, msg: string) => new ApiError(503, code, msg);

/** Map Postgres constraint failures to API errors. */
export function fromPg(err: unknown): ApiError | undefined {
  const e = err as { code?: string; constraint?: string; message?: string };
  if (e?.code === '23505') return conflict('duplicate', 'That already exists.', { constraint: e.constraint });
  if (e?.code === '23503') return notFound('linked record');
  if (e?.code === '23514') return invalid('A value is not allowed here.', { constraint: e.constraint });
  if (e?.code === '40001') return conflict('retry', 'Someone else changed this at the same time — reload and try again.');
  return undefined;
}
