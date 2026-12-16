// The person, epic and milestone pages: reached from a name, an epic or a
// milestone wherever the Hub shows one, and from search. And the QA page.

import { expect, test } from '@playwright/test';

const section = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.page-section', { has: page.getByRole('heading', { name, exact: true }) });

test("a name leads to the person's page: their work by stage, as their own Today has it", async ({ page }) => {
  await page.goto('/auth/login?next=/pulls');
  // From the side panel: the panel closes on the way.
  await page.locator('.pulls').getByRole('link', { name: 'fix(chat): a PR with red CI' }).click();
  const panel = page.getByRole('dialog', { name: 'PR #43' });
  await panel.getByRole('link', { name: 'someone' }).click();
  await expect(page).toHaveURL(/\/person\/someone$/);
  await expect(panel).toBeHidden();
  await expect(page).toHaveTitle(/^(\(\d+\) )?someone · Aurora Hub$/);
  // Red CI waits on them; a decision after a review is under way.
  await expect(section(page, 'Act now').locator('li', { hasText: '#43' })).toContainText('Red CI');
  await expect(section(page, 'In flight')).toContainText('#44');
});

test("an epic's and a milestone's pages: their issues by board column", async ({ page }) => {
  await page.goto('/auth/login?next=/epics');
  await page.locator('.card-page').getByRole('link', { name: '1.0 HUDs' }).click();
  await expect(page).toHaveURL(/\/epic\/903$/);
  await expect(section(page, 'Open')).toContainText('In progress');
  await expect(section(page, 'Open')).toContainText('#904');
  await expect(page.locator('.page-meter')).toContainText('20 of 27 closed');

  await page.goto('/milestone/1');
  await expect(page).toHaveTitle(/^(\(\d+\) )?1\.0 Release · Aurora Hub$/);
  await expect(section(page, 'Epics')).toContainText('#903');
  await expect(section(page, 'Open')).toContainText('#901');
  await expect(section(page, 'Open').getByRole('link', { name: 'tester' })).toBeVisible();
  await expect(page.locator('.page-summary')).toContainText('5 of 8 closed');
});

test("an epic's free issue is claimed from its page, then let go", async ({ page }) => {
  await page.goto('/auth/login?next=%2Fepic%2F903');
  const hud = section(page, 'Open').locator('li', { hasText: 'HUD scaling' });
  const claim = hud.getByRole('button', { name: 'Claim #904' });
  await expect(claim).toBeVisible();
  try {
    await claim.click();
    // Theirs at the next push: the row names the claimer, with no Claim left.
    await expect(hud.getByRole('link', { name: 'tester' })).toBeVisible();
    await expect(claim).toHaveCount(0);
  } finally {
    // The fixture's #904 stays free for the other specs.
    await page.request.delete('/api/contribute/claims/904', { headers: { origin: 'http://localhost:18087' } });
  }
});

test('search finds a person, and an epic opens its page', async ({ page }) => {
  await page.goto('/auth/login');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Search' });
  const box = search.getByRole('combobox');
  await box.fill('tester');
  await search.getByRole('option', { name: /^tester/ }).click();
  await expect(page).toHaveURL(/\/person\/tester$/);
  await expect(section(page, 'Up next')).toContainText('#901');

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

test("the QA page: each QA's open and done issues, and one QA's alone", async ({ page }) => {
  await page.goto('/auth/login');
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'QA' }).click();
  await expect(page).toHaveURL(/\/qa$/);
  await expect(page).toHaveTitle(/^(\(\d+\) )?QA · Aurora Hub$/);
  // Not a QA: the team's lists first.
  await expect(page.getByRole('radio', { name: 'Team' })).toBeChecked();
  // The counts are the page's lead line.
  await expect(page.locator('.page-head-lead')).toContainText('7 open issues with a QA, 1 with none named');
  await expect(page.locator('.page-head-lead')).toContainText('2 done in 30 days, 3 in all');
  const ann = page.locator('.qa-people tr', { hasText: 'qa-ann' });
  // The name cell holds the phone's line too (Done in all and Last done under the name), hidden here.
  await expect(ann.locator('td')).toHaveText(['qa-ann2 in all · 2 d', '3', '1', '2', '2 d', '']);
  await expect(ann.locator('.qa-more-line')).toBeHidden();
  const open = section(page, 'Open');
  await expect(open.locator('h3').first()).toContainText('No QA named');
  await expect(open.locator('li', { hasText: '#923' })).toContainText('no qa-assigned label');

  await ann.getByRole('button', { name: "Only qa-ann's issues" }).click();
  await expect(open.locator('li')).toHaveCount(3);
  await expect(page.locator('.page-head-lead')).toContainText(
    'qa-ann tests 3 open issues · 1 done in 30 days, 2 in all',
  );
  await expect(section(page, 'Done in the last 30 days').locator('li')).toHaveText([/#924/]);
  await page.getByRole('button', { name: 'qa-ann only' }).click();
  await expect(open.locator('li')).toHaveCount(8);
});
