// Today: what needs the signed-in person now, each item once, opening the PR.

import { expect, test } from '@playwright/test';

const group = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.page-section', { has: page.getByRole('heading', { name, exact: true }) });

test('Today lists your reviews, a maintainer’s decisions and your urgent issues', async ({ page }) => {
  await page.goto('/auth/login?next=%2Ftoday');
  await expect(page).toHaveTitle('Today · Aurora Hub');
  await expect(page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: 'Today' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(group(page, 'Reviews')).toContainText('#45');
  // tester is a planner in the fixtures.
  await expect(group(page, 'As a maintainer')).toContainText('#44');
  await expect(group(page, 'As a maintainer')).toContainText('decide');
  await expect(group(page, 'Your issues')).toContainText('urgent, not started');
  // Each PR once.
  const numbers = await page.locator('.today-item .pr-number').allTextContents();
  expect(new Set(numbers).size).toBe(numbers.length);

  await group(page, 'Reviews').getByRole('link', { name: /#45/ }).click();
  await expect(page.getByRole('dialog', { name: 'PR #45' })).toBeVisible();
});
