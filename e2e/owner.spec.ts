import { expect, test } from '@playwright/test';
import { addPatient, english, newClinic, post } from './helpers';

// Owner-only work: setting up the clinic and correcting money mistakes.

test('a new clinic sets prices and adds a dentist, who then appears in the calendar', async ({ page }) => {
  await english(page);
  await newClinic(page);

  await page.goto('/settings');
  await page.getByRole('tab', { name: 'Procedures & prices' }).click();
  const row = page.getByRole('row', { name: /Scaling and polishing/ });
  await row.getByRole('spinbutton').fill('30');
  await row.getByRole('spinbutton').blur();
  await expect.poll(async () => {
    const list = await (await page.request.get('/api/settings/procedures')).json();
    return Number(list.find((p: { code: string }) => p.code === 'CLEAN').default_price);
  }).toBe(30);

  await page.getByRole('tab', { name: 'Staff' }).click();
  const form = page.locator('.card', { hasText: 'Add staff' });
  await form.getByLabel('Your full name').fill('Dr Nour Dentist');
  await form.getByLabel('Email').fill(`nour-${Date.now()}@e2e.test`);
  await form.getByLabel('Role').selectOption('dentist');
  await form.getByLabel('Temporary password').fill('temporary-pass-1');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('row', { name: /Dr Nour Dentist/ })).toBeVisible();

  await page.getByRole('link', { name: 'Calendar' }).click();
  await expect(page.locator('.cal-col-head', { hasText: 'Dr Nour Dentist' })).toBeVisible();
});

test('voiding a payment and an invoice asks for a reason, in the app', async ({ page }) => {
  await english(page);
  await newClinic(page);
  const id = await addPatient(page, { firstName: 'Void', lastName: 'Case' });
  const inv = await post(page.request, '/invoices', { patientId: id, extraItems: [{ description: 'Crown', unitPrice: 150 }] });
  await post(page.request, '/payments', { patientId: id, invoiceId: inv.id, amount: 150, method: 'cash' });

  await page.goto(`/patients/${id}`);
  await page.getByRole('tab', { name: 'Billing' }).click();

  // The invoice cannot be voided while a payment is on it.
  const invoiceRow = page.locator('.card', { hasText: 'Invoices' }).getByRole('row', { name: /#1/ });
  await invoiceRow.getByRole('button', { name: 'Void' }).click();
  let dialog = page.getByRole('dialog', { name: 'Please confirm' });
  await dialog.getByRole('textbox').fill('no');
  await expect(dialog.getByRole('button', { name: 'Yes, continue' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('Entered twice');
  await dialog.getByRole('button', { name: 'Yes, continue' }).click();
  await expect(page.getByRole('alert')).toHaveText('Void the payments on this invoice first.');

  const paymentRow = page.locator('.card', { hasText: 'Payments' }).getByRole('row', { name: /Cash/ });
  await paymentRow.getByRole('button', { name: 'Void' }).click();
  dialog = page.getByRole('dialog', { name: 'Please confirm' });
  await dialog.getByRole('textbox').fill('Wrong patient');
  await dialog.getByRole('button', { name: 'Yes, continue' }).click();
  await expect(paymentRow).toContainText('Voided');

  await invoiceRow.getByRole('button', { name: 'Void' }).click();
  dialog = page.getByRole('dialog', { name: 'Please confirm' });
  await dialog.getByRole('textbox').fill('Wrong patient');
  await dialog.getByRole('button', { name: 'Yes, continue' }).click();
  await expect(invoiceRow).toContainText('Void');
  await expect(page.locator('.stat', { hasText: 'Balance' }).first()).toContainText('0.00 JOD');
});

test('cancelling an appointment asks first, so a mis-tap does not free the slot', async ({ page }) => {
  await english(page);
  const clinic = await newClinic(page);
  const id = await addPatient(page, { firstName: 'Tap', lastName: 'Safe' });
  await post(page.request, '/appointments', {
    patientId: id, dentistId: clinic.ownerId, startsAt: new Date(Date.now() + 2 * 3600_000).toISOString(), durationMinutes: 30,
  });

  await page.goto('/');
  await page.getByRole('row', { name: /Tap Safe/ }).getByRole('button', { name: 'Open' }).click();
  const appt = page.getByRole('dialog', { name: 'Appointment' });
  await appt.getByRole('button', { name: 'Cancelled' }).click();
  const confirm = page.getByRole('dialog', { name: 'Please confirm' });
  await expect(confirm).toBeVisible();
  // Escape closes only the confirmation, not the appointment behind it.
  await page.keyboard.press('Escape');
  await expect(confirm).toBeHidden();
  await expect(appt).toBeVisible();
  await expect(appt).toContainText('Booked');

  await appt.getByRole('button', { name: 'Cancelled' }).click();
  await page.getByRole('dialog', { name: 'Please confirm' }).getByRole('button', { name: 'Yes, continue' }).click();
  await expect(page.getByRole('row', { name: /Tap Safe/ })).toContainText('Cancelled');
});
