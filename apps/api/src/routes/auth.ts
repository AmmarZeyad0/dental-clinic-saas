import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { z } from 'zod';
import { config } from '../config.js';
import { withTenant, withoutTenant, type Db } from '../db.js';
import { audit } from '../lib/audit.js';
import { DEFAULT_TEMPLATES, seedClinicDefaults } from '../lib/defaults.js';
import { AppError } from '../lib/errors.js';
import { getDummyHash, hashPassword, newToken, passwordRules, sha256, verifyPassword } from '../lib/password.js';
import { generateSecret, otpauthUrl, verifyTotp } from '../lib/totp.js';
import { findSession, requireAuth, SESSION_COOKIE } from '../middleware/auth.js';

export const authRouter = Router();

const password = z.string().min(passwordRules.min, passwordRules.message).max(200);
const email = z.string().trim().toLowerCase().email().max(200);

async function createSession(db: Db, req: Request, res: Response, clinicId: string, userId: string, mfaPending: boolean) {
  const token = newToken();
  await db.query(
    `insert into sessions (clinic_id, user_id, token_hash, mfa_pending, ip, user_agent, expires_at)
     values ($1, $2, $3, $4, $5, $6, now() + make_interval(hours => $7))`,
    [clinicId, userId, sha256(token), mfaPending, req.ip, (req.get('user-agent') ?? '').slice(0, 300), config.sessionHours],
  );
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: config.sessionHours * 3600 * 1000,
  });
}

// ------------------------------------------------------------------ signup
const signupSchema = z.object({
  clinicName: z.string().trim().min(2).max(120),
  fullName: z.string().trim().min(2).max(120),
  email,
  phone: z.string().trim().max(30).optional(),
  password,
  locale: z.enum(['ar', 'en']).default('ar'),
});

authRouter.post('/signup', async (req, res) => {
  const body = signupSchema.parse(req.body);
  const taken = await withoutTenant(
    async (db) => (await db.query('select auth_email_taken($1) as taken', [body.email])).rows[0].taken,
  );
  if (taken) throw new AppError(409, 'EMAIL_TAKEN', 'This email is already registered');

  const clinicId = randomUUID();
  const userId = randomUUID();
  const passwordHash = await hashPassword(body.password);

  await withTenant(clinicId, userId, async (db) => {
    await db.query('insert into clinics (id, name, phone, locale) values ($1, $2, $3, $4)', [
      clinicId,
      body.clinicName,
      body.phone ?? null,
      body.locale,
    ]);
    await db.query(
      `insert into users (id, clinic_id, email, full_name, phone, role, password_hash)
       values ($1, $2, $3, $4, $5, 'owner', $6)`,
      [userId, clinicId, body.email, body.fullName, body.phone ?? null, passwordHash],
    );
    await seedClinicDefaults(db, clinicId);
    await createSession(db, req, res, clinicId, userId, false);
    await audit(db, req, 'clinic.signup', 'clinic', clinicId);
  });
  res.status(201).json({ clinicId, userId });
});

// ------------------------------------------------------------------- login
const loginSchema = z.object({ email, password: z.string().min(1).max(200) });

authRouter.post('/login', async (req, res) => {
  const body = loginSchema.parse(req.body);
  const user = await withoutTenant(
    async (db) => (await db.query('select * from auth_find_user($1)', [body.email])).rows[0],
  );
  const invalid = new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  if (!user) {
    await verifyPassword(body.password, await getDummyHash());
    throw invalid;
  }
  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    throw new AppError(423, 'ACCOUNT_LOCKED', 'Too many failed attempts. Try again in 15 minutes.');
  }
  const ok = (await verifyPassword(body.password, user.password_hash)) && user.active;
  await withoutTenant((db) => db.query('select auth_record_login($1, $2)', [user.id, ok]));
  if (!ok) throw invalid;

  await withTenant(user.clinic_id, user.id, async (db) => {
    await createSession(db, req, res, user.clinic_id, user.id, user.mfa_enabled);
    await audit(db, req, user.mfa_enabled ? 'auth.password_ok' : 'auth.login', 'user', user.id);
  });
  res.json({ mfaRequired: user.mfa_enabled });
});

authRouter.post('/mfa/verify', async (req, res) => {
  const { code } = z.object({ code: z.string().trim() }).parse(req.body);
  const session = await findSession(req);
  if (!session || !session.mfa_pending) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');
  const ok = await withTenant(session.clinic_id, session.user_id, async (db) => {
    const { rows } = await db.query('select mfa_secret from users where id = $1', [session.user_id]);
    const valid = !!rows[0]?.mfa_secret && verifyTotp(rows[0].mfa_secret, code);
    if (valid) {
      await db.query('update sessions set mfa_pending = false where id = $1', [session.session_id]);
      await audit(db, req, 'auth.login', 'user', session.user_id, { mfa: true });
    } else {
      await audit(db, req, 'auth.mfa_failed', 'user', session.user_id);
    }
    return valid;
  });
  if (!ok) throw new AppError(401, 'INVALID_CODE', 'The code is not correct');
  res.json({ ok: true });
});

authRouter.post('/logout', async (req, res) => {
  const session = await findSession(req);
  if (session) {
    await withTenant(session.clinic_id, session.user_id, async (db) => {
      await db.query('delete from sessions where id = $1', [session.session_id]);
      await audit(db, req, 'auth.logout', 'user', session.user_id);
    });
  }
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

// ------------------------------------------------------- signed-in account
authRouter.get('/me', requireAuth({ allowPasswordChange: true }), async (req, res) => {
  const data = await req.tx(async (db) => {
    const user = (
      await db.query(
        'select id, email, full_name, phone, role, color, mfa_enabled, must_change_password from users where id = $1',
        [req.auth.userId],
      )
    ).rows[0];
    const clinic = (
      await db.query(
        `select id, name, phone, address, timezone, currency, locale,
                to_char(day_start, 'HH24:MI') as day_start, to_char(day_end, 'HH24:MI') as day_end,
                working_days, plan, subscription_status, trial_ends_at, reminder_template,
                jofotara_enabled, jofotara_track
           from clinics`,
      )
    ).rows[0];
    // The wording the SMS worker uses, so WhatsApp reminders from the front desk match it.
    clinic.reminder_template ||= DEFAULT_TEMPLATES.reminder[clinic.locale as 'ar' | 'en'];
    return { user, clinic };
  });
  res.json({ ...data, writable: req.auth.clinicWritable });
});

authRouter.post('/change-password', requireAuth({ allowPasswordChange: true }), async (req, res) => {
  const body = z.object({ currentPassword: z.string().min(1), newPassword: password }).parse(req.body);
  await req.tx(async (db) => {
    const { rows } = await db.query('select password_hash from users where id = $1', [req.auth.userId]);
    if (!(await verifyPassword(body.currentPassword, rows[0].password_hash))) {
      throw new AppError(400, 'WRONG_PASSWORD', 'Current password is incorrect');
    }
    await db.query('update users set password_hash = $1, must_change_password = false where id = $2', [
      await hashPassword(body.newPassword),
      req.auth.userId,
    ]);
    // Sign out every other device.
    await db.query('delete from sessions where user_id = $1 and id <> $2', [req.auth.userId, req.auth.sessionId]);
    await audit(db, req, 'auth.password_changed', 'user', req.auth.userId);
  });
  res.json({ ok: true });
});

authRouter.post('/mfa/setup', requireAuth(), async (req, res) => {
  const secret = generateSecret();
  const emailAddr = await req.tx(async (db) => {
    const { rows } = await db.query('select email, mfa_enabled from users where id = $1', [req.auth.userId]);
    if (rows[0].mfa_enabled) throw new AppError(409, 'MFA_ALREADY_ENABLED', 'MFA is already on');
    await db.query('update users set mfa_secret = $1 where id = $2', [secret, req.auth.userId]);
    return rows[0].email as string;
  });
  const url = otpauthUrl(secret, emailAddr);
  res.json({ secret, otpauthUrl: url, qrDataUrl: await QRCode.toDataURL(url) });
});

authRouter.post('/mfa/enable', requireAuth(), async (req, res) => {
  const { code } = z.object({ code: z.string().trim() }).parse(req.body);
  await req.tx(async (db) => {
    const { rows } = await db.query('select mfa_secret from users where id = $1', [req.auth.userId]);
    if (!rows[0].mfa_secret || !verifyTotp(rows[0].mfa_secret, code)) {
      throw new AppError(400, 'INVALID_CODE', 'The code is not correct');
    }
    await db.query('update users set mfa_enabled = true where id = $1', [req.auth.userId]);
    await audit(db, req, 'auth.mfa_enabled', 'user', req.auth.userId);
  });
  res.json({ ok: true });
});

authRouter.post('/mfa/disable', requireAuth(), async (req, res) => {
  const { password: pw } = z.object({ password: z.string().min(1) }).parse(req.body);
  await req.tx(async (db) => {
    const { rows } = await db.query('select password_hash from users where id = $1', [req.auth.userId]);
    if (!(await verifyPassword(pw, rows[0].password_hash))) {
      throw new AppError(400, 'WRONG_PASSWORD', 'Password is incorrect');
    }
    await db.query('update users set mfa_enabled = false, mfa_secret = null where id = $1', [req.auth.userId]);
    await audit(db, req, 'auth.mfa_disabled', 'user', req.auth.userId);
  });
  res.json({ ok: true });
});
