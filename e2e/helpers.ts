import { expect, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

export const PASSWORD = 'correct-horse-battery';
const H = { 'X-Requested-With': 'clinic-app' };

export const uid = () => randomUUID().slice(0, 8);
export const email = (role: string) => `${role}-${uid()}@e2e.test`;
/** A Jordanian mobile number no other test uses. */
export const phone = () => `079${String(Math.floor(1_000_000 + Math.random() * 8_999_999))}`;

async function call(req: APIRequestContext, method: 'post' | 'patch', url: string, data: object) {
  const res = await req[method](`/api${url}`, { headers: H, data });
  expect(res.ok(), `${method.toUpperCase()} ${url} -> ${res.status()} ${await res.text()}`).toBeTruthy();
  return res.json();
}
export const post = (req: APIRequestContext, url: string, data: object = {}) => call(req, 'post', url, data);
export const patch = (req: APIRequestContext, url: string, data: object = {}) => call(req, 'patch', url, data);

/** Shows the app in English for the given page (the clinic default is Arabic). */
export async function english(page: Page) {
  await page.addInitScript(() => localStorage.setItem('lang', 'en'));
}

export interface Clinic { ownerEmail: string; ownerId: string; clinicId: string; name: string }

/**
 * Signs up a brand-new clinic through the API in this page's browser context,
 * so the page is signed in as its owner. Every test gets its own clinic.
 */
export async function newClinic(page: Page, opts: { name?: string } = {}): Promise<Clinic> {
  const name = opts.name ?? `Clinic ${uid()}`;
  const ownerEmail = email('owner');
  const res = await post(page.request, '/auth/signup', {
    clinicName: name, fullName: 'Dr Rami Owner', email: ownerEmail, password: PASSWORD, locale: 'en',
  });
  await patch(page.request, '/settings/clinic', { phone: '065000000' });
  return { ownerEmail, ownerId: res.userId, clinicId: res.clinicId, name };
}

/** Adds a staff member (as the signed-in owner) and returns their sign-in details. */
export async function addStaff(page: Page, role: 'dentist' | 'receptionist' | 'assistant', fullName = `${role} ${uid()}`) {
  const e = email(role);
  const temp = 'temporary-pass-1';
  const res = await post(page.request, '/settings/staff', { email: e, fullName, role, tempPassword: temp });
  return { email: e, temp, id: res.id as string, fullName };
}

export async function setPrice(page: Page, code: string, price: number) {
  const list = await (await page.request.get('/api/settings/procedures')).json();
  const proc = list.find((p: { code: string }) => p.code === code);
  await patch(page.request, `/settings/procedures/${proc.id}`, { defaultPrice: price });
  return proc as { id: string; name_en: string };
}

export async function addPatient(page: Page, fields: Record<string, unknown> = {}) {
  const res = await post(page.request, '/patients', {
    firstName: 'Lina', lastName: `Haddad ${uid()}`, phone: phone(), consent: true, ...fields,
  });
  return res.id as string;
}

/** Opens a new browser context signed in through the login screen. */
export async function signInAs(browser: Browser, user: { email: string; password?: string; temp?: string }) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 860 }, locale: 'en-GB', timezoneId: 'Asia/Amman' });
  const page = await ctx.newPage();
  await english(page);
  await page.goto('/login');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(user.temp ?? user.password ?? PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (user.temp) {
    await expect(page.getByText('Set a new password to continue.')).toBeVisible();
    await page.getByLabel('Current password').fill(user.temp);
    await page.getByLabel(/New password/).fill(PASSWORD);
    await page.getByRole('button', { name: 'Change password' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Today' })).toBeVisible();
  return page;
}

/** Direct database access for states the UI cannot create (e.g. a lapsed subscription). */
export async function sql(text: string, params: unknown[] = []) {
  const url = new URL(process.env.E2E_PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres');
  url.pathname = `/${process.env.E2E_DB_NAME ?? 'clinic_e2e'}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
}

/** Today's date in the clinic's timezone, YYYY-MM-DD. */
export const todayAmman = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman' }).format(new Date());
