import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message?: string,
    public details?: unknown,
  ) {
    super(message ?? code);
  }
}

export const notFound = (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'You do not have permission to do this');
export const badRequest = (code: string, message?: string) => new AppError(400, code, message);

// Postgres error codes mapped to API errors.
const PG_ERRORS: Record<string, [number, string, string]> = {
  '23P01': [409, 'APPOINTMENT_OVERLAP', 'This dentist already has an appointment at that time'],
  '23505': [409, 'DUPLICATE', 'A record with these details already exists'],
  '23503': [400, 'INVALID_REFERENCE', 'A referenced record does not exist'],
  '23514': [400, 'CONSTRAINT_FAILED', 'A value is out of the allowed range'],
  '22P02': [400, 'INVALID_INPUT', 'Invalid input format'],
};

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Some fields are invalid',
        fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
    return;
  }
  const pgCode = (err as { code?: string })?.code;
  if (pgCode && PG_ERRORS[pgCode]) {
    const [status, code, message] = PG_ERRORS[pgCode];
    res.status(status).json({ error: { code, message } });
    return;
  }
  if ((err as { type?: string })?.type === 'entity.too.large') {
    res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Request is too large' } });
    return;
  }
  // Never echo internal errors to clients; they may contain patient data.
  console.error(JSON.stringify({ level: 'error', msg: (err as Error)?.message, stack: (err as Error)?.stack }));
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
}
