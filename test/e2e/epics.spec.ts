// Epics are landmarks: their own card, with their sub-issues' progress, and
// never In progress work.

import { expect, type Page, test } from '@playwright/test';
import { cardOf } from './cards.js';

const card = (page: Page, title: string) => cardOf(page, title);

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
});

test('an epic shows its progress on the Epics card, and its sub-issue carries it in Work in progress', async ({
  page,
}) => {
  await page.goto('/epics');
  const epics = card(page, 'Epics');
  await expect(epics.locator('li')).toHaveText([/1\.0 HUDs.*#903.*20 of 27 closed · 1 in progress/]);

  await page.goto('/people');
  const work = card(page, 'Work in progress');
  // Alone on the People page: its parts are h2s under the bar's h1, the count after the name.
  const unassigned = work.getByRole('heading', { level: 2, name: /nobody assigned/ });
  await expect(unassigned).toHaveText(/In progress, nobody assigned\s*1/);
  await expect(work.locator('.row', { hasText: 'HUD scaling' }).locator('.tag', { hasText: '1.0 HUDs' })).toBeVisible();
  await expect(work.locator('.row', { hasText: '#903' })).toHaveCount(0);
});
