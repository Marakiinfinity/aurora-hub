// The person, epic and milestone pages: reached from a name, an epic or a
// milestone wherever the Hub shows one, and from search.

import { expect, test } from '@playwright/test';

const section = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.page-section', { has: page.getByRole('heading', { name, exact: true }) });

test("a name leads to the person's page: their PRs with where each stands", async ({ page }) => {
  await page.goto('/auth/login');
  // From the side panel: the panel closes on the way.
  await page.locator('#card-waiting').getByRole('link', { name: 'fix(chat): a PR with red CI' }).click();
  const panel = page.getByRole('dialog', { name: 'PR #43' });
  await panel.getByRole('link', { name: 'someone' }).click();
  await expect(page).toHaveURL(/\/person\/someone$/);
  await expect(panel).toBeHidden();
  await expect(page).toHaveTitle('someone · Aurora Hub');
  const prs = section(page, 'Their PRs');
  await expect(prs.locator('li', { hasText: '#43' })).toContainText('Waiting on the author');
  await expect(prs.locator('li', { hasText: '#44' })).toContainText('Needs a decision');
});

test("an epic's and a milestone's pages: their issues by board column", async ({ page }) => {
  await page.goto('/auth/login');
  await page.locator('#card-epics').getByRole('link', { name: '1.0 HUDs' }).click();
  await expect(page).toHaveURL(/\/epic\/903$/);
  await expect(section(page, 'Open')).toContainText('In progress');
  await expect(section(page, 'Open')).toContainText('#904');
  await expect(page.locator('.page-meter')).toContainText('20 closed of 27');

  await page.goto('/milestone/1');
  await expect(page).toHaveTitle('1.0 Release · Aurora Hub');
  await expect(section(page, 'Epics')).toContainText('#903');
  await expect(section(page, 'Open')).toContainText('#901');
  await expect(section(page, 'Open').getByRole('link', { name: 'tester' })).toBeVisible();
  await expect(page.locator('.page-summary')).toContainText('5 closed of 8');
});

test('search finds a person, and an epic opens its page', async ({ page }) => {
  await page.goto('/auth/login');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Search' });
  const box = search.getByRole('combobox');
  await box.fill('tester');
  await search.getByRole('option', { name: /^tester/ }).click();
  await expect(page).toHaveURL(/\/person\/tester$/);
  await expect(section(page, 'Issues')).toContainText('#901');

  await page.keyboard.press('Control+k');
  await box.fill('huds');
  await search.getByRole('option', { name: /#903/ }).click();
  await expect(page).toHaveURL(/\/epic\/903$/);
});

test('an unknown epic or milestone says so', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fepic%2F901');
  await expect(page.locator('main.page')).toContainText("The Hub doesn't have epic #901.");
  await page.goto('/milestone/99');
  await expect(page.locator('main.page')).toContainText("The Hub doesn't have milestone #99.");
});
