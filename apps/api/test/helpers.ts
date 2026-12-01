import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';

export const app = createApp();
const CSRF = { 'x-requested-with': 'clinic-app' };

export type Client = ReturnType<typeof client>;

export function client() {
  const agent = request.agent(app);
  return {
    get: (url: string) => agent.get(url),
    post: (url: string, body?: object) => agent.post(url).set(CSRF).send(body ?? {}),
    patch: (url: string, body?: object) => agent.patch(url).set(CSRF).send(body ?? {}),
    del: (url: string) => agent.delete(url).set(CSRF),
    agent,
  };
}

export const uniqueEmail = (prefix = 'user') => `${prefix}-${randomUUID().slice(0, 8)}@example.com`;
export const PASSWORD = 'correct-horse-battery';

export async function signupClinic(name = 'Test Clinic') {
  const c = client();
  const email = uniqueEmail('owner');
  const res = await c.post('/api/auth/signup', {
    clinicName: name, fullName: 'Dr Owner', email, password: PASSWORD, locale: 'en',
  });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { c, email, clinicId: res.body.clinicId as string, ownerId: res.body.userId as string };
}

/** Creates a staff member and returns a signed-in client for them (password already changed). */
export async function addStaff(owner: Client, role: 'dentist' | 'receptionist' | 'assistant' | 'owner') {
  const email = uniqueEmail(role);
  const res = await owner.post('/api/settings/staff', {
    email, fullName: `Staff ${role}`, role, tempPassword: 'temporary-pass-1',
  });
  if (res.status !== 201) throw new Error(`staff create failed: ${JSON.stringify(res.body)}`);
  const c = client();
  await c.post('/api/auth/login', { email, password: 'temporary-pass-1' }).expect(200);
  await c.post('/api/auth/change-password', { currentPassword: 'temporary-pass-1', newPassword: PASSWORD }).expect(200);
  return { c, id: res.body.id as string, email };
}

export async function addPatient(c: Client, overrides: Record<string, unknown> = {}) {
  const res = await c.post('/api/patients', {
    // Fixtures reuse one phone number; duplicate-phone checks are tested on their own.
    firstName: 'Lina', lastName: 'Haddad', phone: '0791234567', consent: true, confirmDuplicate: true, ...overrides,
  });
  if (res.status !== 201) throw new Error(`patient create failed: ${JSON.stringify(res.body)}`);
  return res.body.id as string;
}

/** ISO time `hours` from now, rounded to the minute. */
export function inHours(hours: number): string {
  const d = new Date(Date.now() + hours * 3600_000);
  d.setSeconds(0, 0);
  return d.toISOString();
}
