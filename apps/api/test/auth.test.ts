import { describe, expect, it } from 'vitest';
import { totp } from '../src/lib/totp.js';
import { addStaff, client, PASSWORD, signupClinic, uniqueEmail } from './helpers.js';

describe('auth', () => {
  it('signs up a clinic and returns the owner session', async () => {
    const { c, email } = await signupClinic();
    const me = await c.get('/api/auth/me').expect(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.user.role).toBe('owner');
    expect(me.body.clinic.subscription_status).toBe('trialing');
    const procedures = await c.get('/api/settings/procedures').expect(200);
    expect(procedures.body.length).toBeGreaterThan(10);
  });

  it('rejects duplicate emails', async () => {
    const { email } = await signupClinic();
    const res = await client().post('/api/auth/signup', { clinicName: 'Other', fullName: 'X Y', email, password: PASSWORD });
    expect(res.status).toBe(409);
  });

  it('rejects state-changing requests without the CSRF header', async () => {
    const res = await client().agent.post('/api/auth/login').send({ email: 'a@b.co', password: 'x' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF');
  });

  it('logs in, logs out, and refuses the old session', async () => {
    const { email } = await signupClinic();
    const c = client();
    await c.post('/api/auth/login', { email, password: 'wrong-password' }).expect(401);
    await c.post('/api/auth/login', { email, password: PASSWORD }).expect(200);
    await c.get('/api/auth/me').expect(200);
    await c.post('/api/auth/logout').expect(200);
    await c.get('/api/auth/me').expect(401);
  });

  it('locks the account after 5 failed attempts', async () => {
    const { email } = await signupClinic();
    const c = client();
    for (let i = 0; i < 5; i++) await c.post('/api/auth/login', { email, password: 'nope-nope-nope' }).expect(401);
    const res = await c.post('/api/auth/login', { email, password: PASSWORD });
    expect(res.status).toBe(423);
  });

  it('gives the same error for unknown emails and wrong passwords', async () => {
    const res = await client().post('/api/auth/login', { email: uniqueEmail(), password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('forces new staff to change their temporary password', async () => {
    const { c: owner } = await signupClinic();
    const email = uniqueEmail('rec');
    await owner.post('/api/settings/staff', { email, fullName: 'Rec One', role: 'receptionist', tempPassword: 'temporary-pass-1' }).expect(201);
    const staff = client();
    await staff.post('/api/auth/login', { email, password: 'temporary-pass-1' }).expect(200);
    const blocked = await staff.get('/api/patients');
    expect(blocked.body.error.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await staff.post('/api/auth/change-password', { currentPassword: 'temporary-pass-1', newPassword: PASSWORD }).expect(200);
    await staff.get('/api/patients').expect(200);
  });

  it('supports authenticator-app MFA', async () => {
    const { c, email } = await signupClinic();
    const setup = await c.post('/api/auth/mfa/setup').expect(200);
    expect(setup.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    await c.post('/api/auth/mfa/enable', { code: '000000' }).expect(400);
    await c.post('/api/auth/mfa/enable', { code: totp(setup.body.secret) }).expect(200);

    const fresh = client();
    const login = await fresh.post('/api/auth/login', { email, password: PASSWORD }).expect(200);
    expect(login.body.mfaRequired).toBe(true);
    const pending = await fresh.get('/api/auth/me');
    expect(pending.body.error.code).toBe('MFA_REQUIRED');
    await fresh.post('/api/auth/mfa/verify', { code: '123456' }).expect(401);
    await fresh.post('/api/auth/mfa/verify', { code: totp(setup.body.secret) }).expect(200);
    await fresh.get('/api/auth/me').expect(200);
  });

  it('signs out a deactivated staff member immediately', async () => {
    const { c: owner } = await signupClinic();
    const staff = await addStaff(owner, 'assistant');
    await staff.c.get('/api/patients').expect(200);
    await owner.patch(`/api/settings/staff/${staff.id}`, { active: false }).expect(200);
    await staff.c.get('/api/patients').expect(401);
  });

  it('makes data read-only when the subscription is inactive', async () => {
    const { c, clinicId } = await signupClinic();
    const pg = await import('pg');
    const db = new pg.default.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    await db.query(`update clinics set subscription_status = 'past_due' where id = $1`, [clinicId]);
    await db.end();
    await c.get('/api/patients').expect(200);
    const res = await c.post('/api/patients', { firstName: 'A', lastName: 'B', consent: true });
    expect(res.status).toBe(402);
  });
});
