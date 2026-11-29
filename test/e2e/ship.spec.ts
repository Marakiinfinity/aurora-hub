// The Ship view: each PR in one lane, the stuck ones flagged, yours on
// their own, and a card opening the PR's panel.

import { expect, test } from '@playwright/test';

const lane = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.lane', { has: page.getByRole('heading', { name, exact: true }) });

test('the Ship view puts each PR in one lane and flags the stuck', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fship');
  await expect(page).toHaveURL(/\/ship$/);
  await expect(page).toHaveTitle(/^(\(\d+\) )?Ship · Aurora Hub$/);
  await expect(lane(page, 'Waiting on the author')).toContainText('#43');
  await expect(lane(page, 'Needs a decision')).toContainText('#44');
  // Its review was posted just now: the lane's clock starts there, not at its commit days ago.
  await expect(lane(page, 'Needs a decision').locator('.ship-card.age-fresh')).toHaveCount(1);
  await expect(lane(page, 'On main')).toContainText('CI OK');
  // Every PR once.
  const numbers = await page.locator('.lane:not(.lane-landed) .ship-card .pr-number').allTextContents();
  expect(new Set(numbers).size).toBe(numbers.length);

  await lane(page, 'Waiting on the author').getByRole('link', { name: /#43/ }).click();
  await expect(page.getByRole('dialog', { name: 'PR #43' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Mine' }).click();
  await expect(page.locator('.lane:not(.lane-landed) .ship-card .pr-number')).toHaveText(['#42']);

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Dashboard' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('section.card').first()).toBeVisible();
});
