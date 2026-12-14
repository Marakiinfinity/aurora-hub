// Epics are landmarks: their own card, with their sub-issues' progress, and
// never In progress work.

import { expect, type Page, test } from '@playwright/test';

const card = (page: Page, title: string) =>
  page.locator('section.card', { has: page.locator('h2', { hasText: new RegExp(`^${title}$`) }) });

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
  await expect(epics.locator('li')).toHaveText([/#903.*1\.0 HUDs.*74%.*20\/27 closed · 7 open · 1 in progress/]);

  await page.goto('/people');
  const work = card(page, 'Work in progress');
  const unassigned = work.locator('h3', { hasText: 'nobody assigned' });
  await expect(unassigned).toHaveText(/In progress, nobody assigned \(1\)/);
  await expect(work.locator('.issues li', { hasText: 'HUD scaling' }).locator('.epic-of')).toHaveText('1.0 HUDs');
  await expect(work.locator('.issues li', { hasText: '#903' })).toHaveCount(0);
});
