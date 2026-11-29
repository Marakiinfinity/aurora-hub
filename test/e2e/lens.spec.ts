// The shared filter: typed once, it narrows the PRs on Pull requests and the
// other pages of PRs, stays in the address, and says what it leaves out.

import { expect, test } from '@playwright/test';

test('the filter narrows Pull requests, and travels in the address', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fpulls');
  await page.getByRole('button', { name: /Filter the PRs/ }).click();
  const field = page.getByRole('textbox', { name: 'Filter the PRs' });
  await field.fill('author:someone fix');
  await field.press('Enter');
  await expect(page).toHaveURL(/\/pulls\?f=author%3Asomeone%20fix$/);
  await expect(page.locator('.pulls .row .row-number')).toHaveText(['#43', '#46']);

  // To another page it narrows, the filter with it.
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'People' }).click();
  await expect(page).toHaveURL(/\/people\?f=author%3Asomeone%20fix$/);

  // A filter a PR row hasn't is not used, and the bar says so.
  await field.fill('status:todo');
  await field.press('Enter');
  await expect(page.locator('.lens-bar')).toContainText('not used by the filter');

  await page.locator('.lens-bar').getByRole('button', { name: 'Clear the filter' }).click();
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.locator('.lens-bar')).toHaveCount(0);
});

test("a person's page opens Pull requests on their PRs", async ({ page }) => {
  await page.goto('/auth/login?next=%2Fperson%2Fsomeone');
  await page.getByRole('link', { name: 'Their pull requests' }).click();
  await expect(page).toHaveURL(/\/pulls\?f=author%3Asomeone$/);
  // The model comes over the websocket after the page: wait for the rows
  // before reading them (only the dashboard test moves a PR, tester's #42).
  const rows = page.locator('.pulls .row .row-number');
  await expect(rows).toHaveCount(4);
  expect((await rows.allTextContents()).sort()).toEqual(['#43', '#44', '#45', '#46']);
});

test("Ship's old address, filtered, opens Pull requests with the filter", async ({ page }) => {
  await page.goto('/auth/login');
  await page.goto('/ship?f=author%3Asomeone');
  await expect(page).toHaveURL(/\/pulls\?f=author%3Asomeone$/);
  await expect(page.locator('.pulls .row .row-number')).toHaveCount(4);
});
