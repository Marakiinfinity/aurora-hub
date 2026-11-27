// Today: what needs the signed-in person now, each item once, opening the PR.

import { expect, test } from '@playwright/test';

const group = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.page-section', { has: page.getByRole('heading', { name, exact: true }) });

test('Today lists your reviews, a maintainer’s decisions and your issues, by Priority', async ({ page }) => {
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
  // In the planners' order, each item saying what placed it.
  await expect(page.locator('.today-focus')).toContainText('Each group by Priority');
  const urgent = group(page, 'Your issues').locator('.today-item', { hasText: 'Fog in busy regions' });
  await expect(urgent).toContainText('urgent, not started');
  await expect(urgent.getByTitle('Board Priority')).toHaveText('Urgent');
  await expect(urgent.getByTitle('Board column')).toHaveText('Todo');
  // Each PR once.
  const numbers = await page.locator('.today-item .pr-number').allTextContents();
  expect(new Set(numbers).size).toBe(numbers.length);

  // As QA: the issue waiting for their test, not the one they have commented on since.
  const toTest = group(page, 'To test');
  await expect(toTest.locator('.today-item')).toHaveCount(1);
  await expect(toTest.locator('.today-item')).toContainText('Weather presets');
  await expect(toTest.locator('.today-item')).toContainText('waiting for your test');

  await group(page, 'Reviews').getByRole('link', { name: /#45/ }).click();
  await expect(page.getByRole('dialog', { name: 'PR #45' })).toBeVisible();
});
