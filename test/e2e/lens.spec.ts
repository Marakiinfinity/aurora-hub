// The shared filter: typed once, it narrows the PRs on the dashboard and on
// Ship, stays in the address, and says what it leaves out.

import { expect, test } from '@playwright/test';

test('the filter narrows the cards and Ship, and travels in the address', async ({ page }) => {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: /Filter the PRs/ }).click();
  const field = page.getByRole('textbox', { name: 'Filter the PRs' });
  await field.fill('author:someone fix');
  await field.press('Enter');
  await expect(page).toHaveURL(/\?f=author%3Asomeone%20fix$/);

  const toReview = page.locator('#card-review');
  await expect(toReview.locator('.pr .pr-number')).toHaveText(['#46']);
  await expect(toReview).toContainText('left out by the filter');

  await page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Ship' }).click();
  await expect(page).toHaveURL(/\/ship\?f=author%3Asomeone%20fix$/);
  await expect(page.locator('.lane:not(.lane-landed) .ship-card .pr-number')).toHaveText(['#43', '#46']);

  // A filter a PR row hasn't is not used, and the bar says so.
  await field.fill('status:todo');
  await field.press('Enter');
  await expect(page.locator('.lens-bar')).toContainText('not used by the filter');

  await page.locator('.lens-bar').getByRole('button', { name: 'Clear the filter' }).click();
  await expect(page).toHaveURL(/\/ship$/);
  await expect(page.locator('.lens-bar')).toHaveCount(0);
});

test("a person's page opens Ship on their PRs", async ({ page }) => {
  await page.goto('/auth/login?next=%2Fperson%2Fsomeone');
  await page.getByRole('link', { name: 'Their PRs on Ship' }).click();
  await expect(page).toHaveURL(/\/ship\?f=author%3Asomeone$/);
  const cards = page.locator('.lane:not(.lane-landed) .ship-card .pr-number');
  // The lanes come over the websocket after the page: wait for them before counting.
  await expect(cards.first()).toBeVisible();
  const numbers = await cards.allTextContents();
  expect(numbers.length).toBeGreaterThan(0);
  expect(numbers).not.toContain('#42');
});
