import { devices, expect, test, type Page } from '@playwright/test';
import { addPatient, newClinic, post } from './helpers';

// Arabic (the default) and the devices a clinic actually has: the reception
// PC, an iPad at the chair, a phone. No screen may need sideways scrolling.

async function seed(page: Page) {
  const clinic = await newClinic(page);
  const id = await addPatient(page, { firstName: 'ليلى', lastName: 'الخطيب', allergies: ['بنسلين'] });
  await post(page.request, '/appointments', {
    patientId: id, dentistId: clinic.ownerId, startsAt: new Date(Date.now() + 3600_000).toISOString(), durationMinutes: 45, reason: 'تنظيف',
  });
  return id;
}

async function noSidewaysScroll(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${path} scrolls sideways by ${overflow}px`).toBeLessThanOrEqual(1);
}

const screens = (id: string) => ['/', '/calendar', '/patients', `/patients/${id}`, '/billing', '/reports', '/settings'];

for (const [name, device] of [
  ['reception PC', { viewport: { width: 1366, height: 768 } }],
  ['iPad portrait', devices['iPad (gen 7)']],
  ['iPad landscape', devices['iPad (gen 7) landscape']],
  ['phone', devices['iPhone 13']],
] as const) {
  test.describe(name, () => {
    // Device sizes only; every test runs in Chromium (defaultBrowserType would force a new worker).
    const { defaultBrowserType: _browser, ...size } = device as typeof device & { defaultBrowserType?: string };
    test.use(size);

    test('every screen fits the width and the navigation is reachable', async ({ page }) => {
      const id = await seed(page);
      for (const path of screens(id)) await noSidewaysScroll(page, path);
      await page.goto('/');
      for (const label of ['اليوم', 'المواعيد', 'المرضى', 'الإعدادات']) {
        await expect(page.getByRole('link', { name: label, exact: true })).toBeVisible();
      }
      await expect(page.getByRole('button', { name: 'تسجيل الخروج' })).toBeVisible();
    });
  });
}

test('Arabic is the default, right-to-left, with translated messages', async ({ page }) => {
  const id = await seed(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'اليوم' })).toBeVisible();
  await expect(page.getByRole('row', { name: /ليلى الخطيب/ })).toContainText('محجوز');

  await page.goto(`/patients/${id}`);
  await expect(page.locator('.medical-alert')).toContainText('بنسلين');

  // Errors from the server come back in Arabic too.
  await page.goto('/patients');
  await page.getByRole('button', { name: 'مريض جديد' }).click();
  const patient = await (await page.request.get(`/api/patients/${id}`)).json();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('الاسم الأول').fill('سامي');
  await dialog.getByLabel('اسم العائلة').fill('الخطيب');
  await dialog.getByLabel('الهاتف', { exact: true }).fill(patient.phone);
  await dialog.getByLabel(/وافق المريض/).check();
  await dialog.getByRole('button', { name: 'حفظ' }).click();
  await expect(dialog.getByText('رقم الهاتف هذا مسجّل مسبقاً:')).toBeVisible();

  // Switching language flips direction immediately.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { name: 'Patients' })).toBeVisible();
});
