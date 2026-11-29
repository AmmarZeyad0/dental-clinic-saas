import type { Request } from 'express';
import { z } from 'zod';
import { badRequest } from './errors.js';
import type { Db } from '../db.js';

export const uuid = z.string().uuid();
export const money = z.coerce.number().min(0).max(1_000_000).multipleOf(0.001);
export const optionalText = (max = 2000) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .nullable()
    .transform((v) => (v === '' ? null : v));

export function idParam(req: Request, name = 'id'): string {
  const parsed = uuid.safeParse(req.params[name]);
  if (!parsed.success) throw badRequest('INVALID_ID', 'Invalid id');
  return parsed.data;
}

/** The request's tenant-scoped transaction runner (set by requireAuth). */
export function tx<T>(req: Request, fn: (db: Db) => Promise<T>): Promise<T> {
  return req.tx(fn);
}

export function page(req: Request): { limit: number; offset: number } {
  const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
  return { limit, offset };
}

/** Rounds to 3 decimals (JOD fils) and returns a string for NUMERIC columns. */
export function fils(n: number): string {
  return (Math.round(n * 1000) / 1000).toFixed(3);
}
