// The Crashes card: reports grouped by the triage's signature.

import { expect, type Page, test } from '@playwright/test';

const card = (page: Page) => page.locator('section.card', { has: page.locator('h2', { hasText: /^Crashes$/ }) });

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
});

test('a crash shows under its first report with its duplicates counted, and what waits for the triage', async ({
  page,
}) => {
  await page.goto('/crashes');
  const c = card(page);
  const group = c.locator('li', { hasText: '#905' });
  await expect(group).toContainText('Crash: native exception 0xC0000005 in aurora_render::draw');
  await expect(group).toContainText('×3');
  await expect(group).toContainText('3 this week');
  await expect(group).toContainText('0.8.0, 0.9.0');
  await expect(group).toContainText('Windows, Linux');
  await expect(group).toContainText('0123456789abcdef');
  await expect(c.getByRole('heading', { name: 'Waiting for the triage' })).toBeVisible();
  await expect(c).toContainText('#913');
});
