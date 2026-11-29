import type { NextFunction, Request, Response } from 'express';
import { withTenant, withoutTenant, type Db } from '../db.js';
import { AppError, forbidden } from '../lib/errors.js';
import { sha256 } from '../lib/password.js';

export type Role = 'owner' | 'dentist' | 'receptionist' | 'assistant';

export interface AuthContext {
  sessionId: string;
  userId: string;
  clinicId: string;
  role: Role;
  fullName: string;
  mustChangePassword: boolean;
  clinicWritable: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth: AuthContext;
      tx: <T>(fn: (db: Db) => Promise<T>) => Promise<T>;
    }
  }
}

export const SESSION_COOKIE = 'sid';

interface SessionRow {
  session_id: string;
  clinic_id: string;
  user_id: string;
  mfa_pending: boolean;
}

export async function findSession(req: Request): Promise<SessionRow | null> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token || typeof token !== 'string') return null;
  const rows = await withoutTenant(
    async (db) =>
      (await db.query<SessionRow>('select * from auth_find_session($1)', [sha256(token)])).rows,
  );
  return rows[0] ?? null;
}

/** Requires a fully signed-in user (password and, if enabled, MFA). */
export function requireAuth(opts: { allowPasswordChange?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const session = await findSession(req);
    if (!session) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');
    if (session.mfa_pending) throw new AppError(401, 'MFA_REQUIRED', 'Enter your authenticator code');

    const info = await withTenant(session.clinic_id, session.user_id, async (db) => {
      const { rows } = await db.query(
        `select u.role, u.full_name, u.must_change_password,
                (c.subscription_status = 'active'
                  or (c.subscription_status = 'trialing' and c.trial_ends_at > now())) as writable
           from users u join clinics c on c.id = u.clinic_id
          where u.id = $1`,
        [session.user_id],
      );
      await db.query(
        `update sessions set last_seen_at = now()
          where id = $1 and last_seen_at < now() - interval '5 minutes'`,
        [session.session_id],
      );
      return rows[0];
    });
    if (!info) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');

    req.auth = {
      sessionId: session.session_id,
      userId: session.user_id,
      clinicId: session.clinic_id,
      role: info.role,
      fullName: info.full_name,
      mustChangePassword: info.must_change_password,
      clinicWritable: info.writable,
    };
    req.tx = (fn) => withTenant(session.clinic_id, session.user_id, fn);

    if (req.auth.mustChangePassword && !opts.allowPasswordChange) {
      throw new AppError(403, 'PASSWORD_CHANGE_REQUIRED', 'Please set a new password first');
    }
    const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (isWrite && !req.auth.clinicWritable && !opts.allowPasswordChange) {
      throw new AppError(402, 'SUBSCRIPTION_INACTIVE', 'Your subscription is not active. Data is read-only.');
    }
    next();
  };
}

export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!roles.includes(req.auth.role)) throw forbidden();
    next();
  };
}

// Role groups used across routes.
export const CLINICAL_READ: Role[] = ['owner', 'dentist', 'assistant'];
export const CLINICAL_WRITE: Role[] = ['owner', 'dentist'];
export const BILLING_WRITE: Role[] = ['owner', 'receptionist'];
export const FRONT_DESK: Role[] = ['owner', 'dentist', 'receptionist', 'assistant'];
