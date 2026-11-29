// Today: the signed-in person's work by stage, each item once, opening the PR.

import { expect, test } from '@playwright/test';

const group = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.page-section', { has: page.getByRole('heading', { name, exact: true }) });

test('Today lists your work by stage: reviews, tests, a planner’s items and your issues, by Priority', async ({
  page,
}) => {
  await page.goto('/auth/login?next=%2Ftoday');
  await expect(page).toHaveTitle(/^(\(\d+\) )?Today · Aurora Hub$/);
  const today = page.getByRole('navigation', { name: 'Views' }).getByRole('link', { name: /^Today/ });
  await expect(today).toHaveAttribute('aria-current', 'page');
  // The Act now count: on Today's link and leading the tab title, the same number as the page's.
  const count = (await page.locator('.page-head .muted').textContent())?.match(/^(\d+) to act on now/)?.[1];
  expect(count).toBeTruthy();
  await expect(today.locator('.nav-count')).toHaveText(`, ${count} to act on now`);
  await expect(page).toHaveTitle(`(${count}) Today · Aurora Hub`);
  await expect(group(page, 'Up next')).toContainText('#45');
  // tester is a planner in the fixtures, not a maintainer: the project's items, no PR to decide.
  const triage = group(page, 'Act now').locator('.today-item', { hasText: 'A crash to sort' });
  await expect(triage).toContainText('Triage: no Priority, nobody assigned');
  await expect(group(page, 'Act now')).not.toContainText('decide');
  // In the planners' order, each item saying what placed it.
  await expect(page.locator('.today-focus')).toContainText('Each stage by Priority');
  const urgent = group(page, 'Up next').locator('.today-item', { hasText: 'Fog in busy regions' });
  await expect(urgent).toContainText('urgent, not started');
  await expect(urgent.getByTitle('Board Priority')).toHaveText('Urgent');
  await expect(urgent.getByTitle('Board column')).toHaveText('Todo');
  // Each PR once.
  const numbers = await page.locator('.today-item .pr-number').allTextContents();
  expect(new Set(numbers).size).toBe(numbers.length);

  // As QA: the issue waiting for their test, not the one they have commented on since; tagged
  // with its hat, as they wear several.
  const toTest = group(page, 'Act now').locator('.today-item', { hasText: 'Weather presets' });
  await expect(toTest).toContainText('waiting for your test');
  await expect(toTest).toContainText('QA');
  await expect(page.locator('.today-item', { hasText: 'Sky colours' })).toHaveCount(0);

  await group(page, 'Up next').getByRole('link', { name: /#45/ }).click();
  await expect(page.getByRole('dialog', { name: 'PR #45' })).toBeVisible();
});
