import { expect, test } from '@playwright/test';
import { addPatient, english, newClinic, post } from './helpers';

// Each test clinic is its own taxpayer at the simulator, as at JoFotara.
const taxNumber = () => String(10_000_000 + Math.floor(Math.random() * 89_999_999));

// JoFotara through the real screens, against the simulator (the real system has no test mode).

test('the owner connects JoFotara; invoices then print with the government QR code, and voids become returns', async ({ page }) => {
  await english(page);
  await newClinic(page);
  const patient = await addPatient(page, { firstName: 'Hala', lastName: 'Masri' });

  await page.goto('/settings');
  await page.getByRole('tab', { name: 'E-invoicing' }).click();
  // The owner is told plainly which JoFotara this server talks to.
  await expect(page.getByText('This server sends to a JoFotara simulator, not the real system.')).toBeVisible();
  await expect(page.getByText(/no test mode/)).toBeVisible();

  // Switching on before the details are complete is refused, with the reason.
  await page.getByLabel('Send invoices to JoFotara').check();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert')).toContainText('Fill in every JoFotara field first.');

  await page.getByLabel('Tax number').fill(taxNumber());
  await page.getByLabel('Registered name').fill('Smile Dental Clinic');
  await page.getByLabel('Income source sequence').fill('9876543');
  await page.getByLabel('Client ID').fill('test-client');
  await page.getByLabel('Secret key').fill('test-secret');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await expect(page.getByText('Nothing waiting. Every invoice was accepted.')).toBeVisible();
  // The secret is never shown again.
  await expect(page.getByLabel('Secret key')).toHaveValue('');
  await expect(page.getByText('Saved. Type a new one only to replace it.')).toBeVisible();

  const inv = await post(page.request, '/invoices', { patientId: patient, extraItems: [{ description: 'Root canal', unitPrice: 120 }] });
  await page.goto(`/print/invoice/${inv.id}`);
  await expect(page.getByText('JoFotara: accepted')).toBeVisible();
  await expect(page.getByRole('img', { name: 'National e-invoice' })).toBeVisible();
  await expect(page.getByText('INV-1')).toBeVisible();

  await page.goto(`/patients/${patient}`);
  await page.getByRole('tab', { name: 'Billing' }).click();
  await expect(page.locator('.card', { hasText: 'Invoices' }).getByText('JoFotara: accepted')).toBeVisible();
  await page.locator('.card', { hasText: 'Invoices' }).getByRole('button', { name: 'Void' }).click();
  await page.getByRole('dialog', { name: 'Please confirm' }).getByRole('textbox').fill('Wrong patient');
  await page.getByRole('dialog', { name: 'Please confirm' }).getByRole('button', { name: 'Yes, continue' }).click();

  await page.goto(`/print/invoice/${inv.id}`);
  await expect(page.getByText(/Return sent to JoFotara/)).toBeVisible();
  await expect(page.getByText('RET-1')).toBeVisible();
  await expect(page.locator('.einv-block').getByText('JoFotara: accepted')).toHaveCount(2);
});

test('a wrong secret key shows up as a rejection the owner can fix and resend', async ({ page }) => {
  await english(page);
  await newClinic(page);
  const patient = await addPatient(page, { firstName: 'Sami', lastName: 'Zaid' });
  await page.request.patch('/api/settings/einvoicing', {
    headers: { 'X-Requested-With': 'clinic-app' },
    data: { taxNumber: taxNumber(), sellerName: 'Smile Dental', incomeSource: '1', clientId: 'test-client', secretKey: 'typo', enabled: true },
  });
  const inv = await post(page.request, '/invoices', { patientId: patient, extraItems: [{ description: 'Exam', unitPrice: 10 }] });
  await page.goto(`/print/invoice/${inv.id}`);
  await expect(page.getByText('JoFotara: rejected')).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('tab', { name: 'E-invoicing' }).click();
  const row = page.getByRole('row', { name: /Sami Zaid/ });
  await expect(row).toContainText('JoFotara: rejected');
  await expect(row).toContainText('Client-Id / Secret-Key');
  await page.getByLabel('Secret key').fill('test-secret');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Send again' }).click();
  await expect(page.getByText('Nothing waiting. Every invoice was accepted.')).toBeVisible();
});
