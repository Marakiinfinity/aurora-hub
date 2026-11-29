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
  await expect(toReview.locator('.row .row-number')).toHaveText(['#46']);
  await expect(toReview).toContainText('left out by the filter');

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Ship' }).click();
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
  // The Ship model comes over the websocket after the page: wait for the cards
  // before reading them (only the dashboard test moves a PR, tester's #42).
  const cards = page.locator('.lane:not(.lane-landed) .ship-card .pr-number');
  await expect(cards).toHaveCount(4);
  expect((await cards.allTextContents()).sort()).toEqual(['#43', '#44', '#45', '#46']);
});
