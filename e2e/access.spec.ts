import { expect, test } from '@playwright/test';
import { addPatient, addStaff, english, newClinic, PASSWORD, signInAs, sql } from './helpers';

// Who sees what. The API enforces these rules (see apps/api/test); here we
// check the screens match, so staff never hit a button that will be refused.

test('reception sees front desk and billing, not clinical notes or clinic settings', async ({ page, browser }) => {
  await english(page);
  await newClinic(page);
  const id = await addPatient(page, { firstName: 'Mona', lastName: 'Ali', allergies: ['Penicillin'] });
  const desk = await signInAs(browser, await addStaff(page, 'receptionist'));

  await expect(desk.getByRole('link', { name: 'Billing' })).toBeVisible();
  await desk.goto(`/patients/${id}`);
  // Medical alerts are shown to everyone who handles the patient.
  await expect(desk.getByText(/Medical alerts.*Penicillin/)).toBeVisible();
  const tabs = desk.getByRole('tablist');
  await expect(tabs.getByRole('tab', { name: 'Billing' })).toBeVisible();
  await expect(tabs.getByRole('tab', { name: 'Clinical notes' })).toHaveCount(0);
  await expect(tabs.getByRole('tab', { name: 'Dental chart' })).toHaveCount(0);

  await desk.getByRole('link', { name: 'Settings' }).click();
  await expect(desk.getByRole('tab', { name: 'My account' })).toBeVisible();
  await expect(desk.getByRole('tab', { name: 'Staff' })).toHaveCount(0);
});

test('assistants get the chart but no money screens', async ({ page, browser }) => {
  await english(page);
  await newClinic(page);
  const id = await addPatient(page);
  const assistant = await signInAs(browser, await addStaff(page, 'assistant'));

  await expect(assistant.getByRole('link', { name: 'Billing' })).toHaveCount(0);
  await expect(assistant.getByRole('link', { name: 'Reports' })).toHaveCount(0);
  await assistant.goto(`/patients/${id}`);
  await expect(assistant.getByRole('tab', { name: 'Dental chart' })).toBeVisible();
  await assistant.getByRole('tab', { name: 'Dental chart' }).click();
  // Can read the chart, cannot write to it.
  await expect(assistant.getByRole('button', { name: 'Add to chart' })).toHaveCount(0);
});

test('a clinic whose subscription lapsed can still read, but not change, its data', async ({ page }) => {
  await english(page);
  const clinic = await newClinic(page);
  await addPatient(page, { firstName: 'Kept', lastName: 'Record' });
  await sql(`update clinics set subscription_status = 'past_due' where id = $1`, [clinic.clinicId]);

  await page.goto('/');
  await expect(page.getByText(/subscription is not active/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'New appointment' })).toHaveCount(0);
  await page.goto('/patients');
  await expect(page.getByRole('link', { name: 'Kept Record' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New patient' })).toHaveCount(0);
});

test('signing out ends the session; pages then ask to sign in', async ({ page, browser }) => {
  await english(page);
  const clinic = await newClinic(page);
  const owner = await signInAs(browser, { email: clinic.ownerEmail, password: PASSWORD });
  await owner.getByRole('button', { name: 'Sign out' }).click();
  await expect(owner).toHaveURL(/\/login$/);
  await owner.goto('/patients');
  await expect(owner).toHaveURL(/\/login$/);
  await expect(owner.getByRole('button', { name: 'Sign in' })).toBeVisible();
});

test('a wrong password gives a plain message, not a crash', async ({ page }) => {
  await english(page);
  const clinic = await newClinic(page);
  await page.context().clearCookies();
  await page.goto('/login');
  await page.getByLabel('Email').fill(clinic.ownerEmail);
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');
});
