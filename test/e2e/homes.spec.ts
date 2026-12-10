// A home for each role: `/` leads a dev to Today, a planner to the Control room, a QA alone to
// the QA page, a community manager alone to the Showcase (a contributor alone to Contribute: access.spec.ts), and a
// Start page chosen in Settings comes before it, in this browser.

import { expect, test } from '@playwright/test';

test('a dev alone lands on Today', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/today$/);
  // One role: no role selector.
  await expect(page.getByRole('group', { name: 'Show the views of' })).toHaveCount(0);
});

test('a QA alone lands on the QA page', async ({ page, context }) => {
  // qa-ben: access.spec counts on qa-ann not having signed in before it.
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ben', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/qa$/);
});

test('a community manager alone lands on the Showcase, with Ideas and no Today', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/showcase$/);
  const nav = page.getByRole('navigation').first();
  await expect(nav.getByRole('link', { name: 'Ideas' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Today' })).toHaveCount(0);
});

test('a planner lands on the Control room, and a Start page comes before it', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/plan$/);

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByLabel('Start page')).toHaveValue('');
  await dialog.getByLabel('Start page').selectOption({ label: 'Pull requests' });
  await page.keyboard.press('Escape');
  // The logo, as `/`, now leads there.
  await page.getByRole('link', { name: 'Aurora Hub' }).first().click();
  await expect(page).toHaveURL(/\/pulls$/);

  // Back to the home of their roles.
  await page.getByRole('button', { name: 'Settings' }).click();
  await dialog.getByLabel('Start page').selectOption('');
  await page.keyboard.press('Escape');
  await page.goto('/');
  await expect(page).toHaveURL(/\/plan$/);
});
