import { expect, test } from '@playwright/test';
import { addPatient, addStaff, english, newClinic, phone, setPrice, signInAs } from './helpers';

// The front desk's day, end to end, through the real screens.

test('a receptionist runs a whole visit: new caller, check-in, treatment, invoice, payment, receipt', async ({ page, browser }) => {
  await english(page);
  await newClinic(page);
  const exam = await setPrice(page, 'EXAM', 25);
  const reception = await addStaff(page, 'receptionist', 'Huda Reception');

  // First day at work: temporary password must be changed.
  const desk = await signInAs(browser, reception);

  // A new patient calls. Reception registers them from inside the booking form.
  const mobile = phone();
  await desk.getByRole('button', { name: 'New appointment' }).click();
  const dialog = desk.getByRole('dialog', { name: 'New appointment' });
  await dialog.getByRole('textbox', { name: 'Patient' }).fill('Yara Khalil');
  await dialog.getByRole('button', { name: /New patient: Yara Khalil/ }).click();
  await expect(dialog.getByLabel('First name')).toHaveValue('Yara');
  await expect(dialog.getByLabel('Last name')).toHaveValue('Khalil');
  await dialog.getByLabel('Phone').fill(mobile);
  await dialog.getByLabel(/patient agreed/).check();
  await dialog.locator('.quick-patient').getByRole('button', { name: 'New patient' }).click();
  await expect(dialog.getByText('Yara Khalil')).toBeVisible();
  await dialog.getByLabel('Start time').fill('11:30');
  await dialog.getByLabel('Reason').fill('Check-up');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  // She arrives and goes into the chair.
  const row = desk.getByRole('row', { name: /Yara Khalil/ });
  await expect(row).toContainText('Booked');
  await row.getByRole('button', { name: 'Arrived' }).click();
  await expect(row).toContainText('Arrived');
  await row.getByRole('button', { name: 'In chair' }).click();
  await expect(row).toContainText('In chair');

  // The dentist records the examination (price comes from the price list).
  await page.goto('/patients');
  await page.getByRole('searchbox').fill('Yara');
  await page.getByRole('link', { name: 'Yara Khalil' }).click();
  await page.getByRole('tab', { name: 'Treatments' }).click();
  await page.getByLabel('Procedure').selectOption({ label: exam.name_en });
  await expect(page.getByLabel('Price')).toHaveValue('25');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('row', { name: /Examination/ })).toContainText('Completed');

  // Reception finishes the visit and takes payment.
  await row.getByRole('button', { name: 'Completed' }).click();
  await expect(row).toContainText('Completed');
  await row.getByRole('link', { name: 'Yara Khalil' }).click();
  await desk.getByRole('tab', { name: 'Billing' }).click();
  await desk.getByRole('row', { name: /Examination/ }).getByRole('checkbox').check();
  await expect(desk.getByText('Total: 25.00 JOD')).toBeVisible();
  await desk.getByRole('button', { name: 'Create invoice' }).click();
  // The new invoice is selected and its amount filled in: one more press.
  await expect(desk.getByLabel('Amount')).toHaveValue('25');
  await desk.getByLabel('Method').selectOption('cliq');
  await desk.getByRole('button', { name: 'Record payment' }).click();
  await expect(desk.locator('.stat', { hasText: 'Balance' }).first()).toContainText('0.00 JOD');

  // Printed receipt.
  const [receipt] = await Promise.all([
    desk.context().waitForEvent('page'),
    desk.getByRole('link', { name: 'Print' }).first().click(),
  ]);
  await expect(receipt.getByRole('heading', { name: /Invoice #1/ })).toBeVisible();
  await expect(receipt.getByRole('row', { name: /Balance/ })).toContainText('0.00 JOD');
  await expect(receipt.getByText('Yara Khalil')).toBeVisible();

  // End of day: the cash report shows the money, by method.
  await desk.getByRole('link', { name: 'Reports' }).click();
  await expect(desk.locator('.stat', { hasText: 'Collected' }).first()).toContainText('25.00 JOD');
  await expect(desk.locator('.stat', { hasText: 'CliQ' })).toContainText('25.00 JOD');
});

test('warns when a phone number is already registered and can use the existing file', async ({ page }) => {
  await english(page);
  await newClinic(page);
  const mobile = phone();
  await addPatient(page, { firstName: 'Ahmad', lastName: 'Saleh', phone: mobile });

  await page.goto('/');
  await page.getByRole('button', { name: 'New appointment' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('.picker-new').click();
  await dialog.getByLabel('First name').fill('Ahmed');
  await dialog.getByLabel('Last name').fill('Saleh');
  // Same number, typed with the country code and spaces.
  await dialog.getByLabel('Phone').fill(`+962 ${mobile.slice(1, 3)} ${mobile.slice(3)}`);
  await dialog.getByLabel(/patient agreed/).check();
  await dialog.locator('.quick-patient').getByRole('button', { name: 'New patient' }).click();

  await expect(dialog.getByText('This phone number is already registered:')).toBeVisible();
  await dialog.getByRole('button', { name: 'Use this patient' }).click();
  await expect(dialog.locator('.picked')).toContainText('Ahmad Saleh');

  // Only one file exists.
  await page.keyboard.press('Escape');
  await page.goto('/patients');
  await page.getByRole('searchbox').fill('Saleh');
  await expect(page.getByRole('row', { name: /Saleh/ })).toHaveCount(1);
});

test('a sibling sharing a parent phone can still get their own file', async ({ page }) => {
  await english(page);
  await newClinic(page);
  const mobile = phone();
  await addPatient(page, { firstName: 'Omar', lastName: 'Nasser', phone: mobile });

  await page.goto('/patients');
  await page.getByRole('button', { name: 'New patient' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('First name').fill('Layla');
  await dialog.getByLabel('Last name').fill('Nasser');
  await dialog.getByLabel('Phone', { exact: true }).fill(mobile);
  await dialog.getByLabel(/patient agreed/).check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByText('This phone number is already registered:')).toBeVisible();
  await dialog.getByRole('button', { name: /Different person/ }).click();
  await expect(page.getByRole('heading', { name: 'Layla Nasser' })).toBeVisible();
});

test('refuses to double-book a dentist and says why', async ({ page }) => {
  await english(page);
  const clinic = await newClinic(page);
  const a = await addPatient(page, { firstName: 'First', lastName: 'Patient' });
  await addPatient(page, { firstName: 'Second', lastName: 'Patient' });
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Amman' }).format(new Date(Date.now() + 86400_000));
  const startsAt = new Date(`${day}T10:00:00+03:00`).toISOString();
  await page.request.post('/api/appointments', {
    headers: { 'X-Requested-With': 'clinic-app' },
    data: { patientId: a, dentistId: clinic.ownerId, startsAt, durationMinutes: 60 },
  });

  await page.goto('/calendar');
  await page.getByRole('button', { name: 'New appointment' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Patient' }).fill('Second');
  await dialog.getByRole('button', { name: /Second Patient/ }).click();
  await dialog.getByLabel('Date').fill(day);
  await dialog.getByLabel('Start time').fill('10:30');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('This dentist already has an appointment at that time.');
});

test('WhatsApp reminder opens a chat with the patient, message ready', async ({ page }) => {
  await english(page);
  const clinic = await newClinic(page, { name: 'Bright Smile' });
  const id = await addPatient(page, { firstName: 'Rania', lastName: 'Odeh', phone: '079 111 2233' });
  const startsAt = new Date(Date.now() + 3 * 3600_000).toISOString();
  await page.request.post('/api/appointments', {
    headers: { 'X-Requested-With': 'clinic-app' },
    data: { patientId: id, dentistId: clinic.ownerId, startsAt, durationMinutes: 30 },
  });

  await page.goto('/');
  const link = page.getByRole('row', { name: /Rania Odeh/ }).getByRole('link', { name: 'Send reminder on WhatsApp' });
  const href = new URL(await link.getAttribute('href') ?? '');
  expect(href.origin + href.pathname).toBe('https://wa.me/962791112233');
  const text = href.searchParams.get('text') ?? '';
  expect(text).toContain('Rania');
  expect(text).toContain('Bright Smile');
  expect(text).toContain('065000000');
  await expect(link).toHaveAttribute('target', '_blank');
});

test('patients with a balance can be chased from the billing list', async ({ page }) => {
  await english(page);
  await newClinic(page, { name: 'Pearl Dental' });
  const id = await addPatient(page, { firstName: 'Basel', lastName: 'Fakhoury', phone: '0781234567' });
  await page.request.post('/api/invoices', {
    headers: { 'X-Requested-With': 'clinic-app' },
    data: { patientId: id, extraItems: [{ description: 'Filling', unitPrice: 40 }] },
  });

  await page.goto('/billing');
  const row = page.locator('.card', { hasText: 'Outstanding' }).getByRole('row', { name: /Basel Fakhoury/ });
  await expect(row).toContainText('40.00 JOD');
  const href = await row.getByRole('link', { name: 'Send balance on WhatsApp' }).getAttribute('href');
  const text = new URL(href!).searchParams.get('text') ?? '';
  // The clinic's language is English in this test; amount reads as patients write it.
  expect(text).toContain('40 JD');
  expect(text).toContain('Pearl Dental');
});
