// One error type for everything a request can be refused with. `code` is stable (the admin and storefront switch
// on it); `message` is for people. Anything else thrown is a 500 and its details stay in the server log.
export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(status: number, code: string, message?: string, details?: Record<string, unknown>) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code: string, message?: string, details?: Record<string, unknown>) => new AppError(400, code, message, details);
export const unauthorized = (message = 'Please sign in') => new AppError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have permission to do this', details?: Record<string, unknown>) =>
  new AppError(403, 'forbidden', message, details);
export const notFound = (what = 'Not found') => new AppError(404, 'not_found', what);
export const conflict = (code: string, message?: string, details?: Record<string, unknown>) => new AppError(409, code, message, details);
export const unavailable = (code: string, message?: string) => new AppError(503, code, message);
