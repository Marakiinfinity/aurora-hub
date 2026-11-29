// The PR side panel, Next up's PRs to review and the conflict tag, the Hub status,
// and arranging the cards.

import { expect, type Page, test } from '@playwright/test';

const card = (page: Page, title: string) =>
  page.locator('section.card', { has: page.locator('h2', { hasText: new RegExp(`^${title}$`) }) });

/** The Pull requests page, in a view: the PR cards' place since the dashboard lost them. */
async function pulls(page: Page, view?: string) {
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Pull requests' }).click();
  if (view) await page.getByRole('button', { name: new RegExp(`^${view}`) }).click();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.live')).toHaveText('Live');
});

test('a PR row opens the side panel, with its checks and review', async ({ page }) => {
  await pulls(page, 'Needs a decision');
  await page.locator('.pulls').getByRole('link', { name: 'feat(render): a PR needing a decision' }).click();
  const panel = page.getByRole('dialog', { name: 'PR #44' });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('feat(render): a PR needing a decision');
  await expect(panel.getByRole('heading', { name: /^Checks/ })).toBeVisible();
  await expect(panel).toContainText('For the human to decide: A or B');
  await expect(panel.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', /\/pull\/44$/);
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('an outside PR says what its description misses, on its row and in its panel', async ({ page }) => {
  await pulls(page, "Contributors'");
  const outside = card(page, 'Outside contributors');
  const row = outside.locator('.row', { hasText: '#47' });
  await expect(row).toContainText('missing');
  await expect(row).toContainText('Issue line');
  await expect(row).toContainText('Legacy Viewer origin');
  await expect(row).toContainText('What changes');
  await row.getByRole('link', { name: 'feat(ui): an outside PR with half a description' }).click();
  const panel = page.getByRole('dialog', { name: 'PR #47' });
  await expect(panel.getByRole('heading', { name: 'Description (4 missing)' })).toBeVisible();
  await expect(panel).toContainText('The description mentions #12');
  await expect(panel).toContainText('every box is still unticked');
  // The author's heading is quoted, its link left as text.
  await expect(panel).toContainText('## Origin [docs](https://example.org/docs)');
  await expect(panel.locator('a[href^="https://example.org"]')).toHaveCount(0);
});

test('the review slots say who waits, and what the slot workflow owes', async ({ page }) => {
  await pulls(page, "Contributors'");
  const slots = card(page, 'Outside contributors').locator('ul.slots li', { hasText: 'visitor' });
  await expect(slots).toContainText('1/10 in review');
  await expect(slots).toContainText('1 waiting');
  await expect(slots).toContainText('next back: #48');
  // A slot is free and #48 still waits: the workflow gives it back at its next run.
  await expect(slots).toContainText('#48 back in review');
});

test('My queue sums up your work and opens Today, and a conflicting PR says it needs a rebase', async ({ page }) => {
  const me = card(page, 'My queue');
  await expect(me.locator('.me-counts')).toContainText('act now');
  await expect(me.locator('.me-counts')).toContainText('up next');
  // The first of Act now: a project item of the planner's.
  await expect(me.locator('.row').first()).toBeVisible();
  await expect(page.locator('.row', { hasText: '#46' }).first()).toContainText('Conflicts with main');
  await me.getByRole('link', { name: 'Open Today' }).click();
  await expect(page).toHaveURL(/\/today$/);
});

test('the status button shows the Hub health', async ({ page }) => {
  await page.getByRole('button', { name: /Hub status/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Hub status' });
  await expect(dialog.getByRole('heading', { name: 'GitHub' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Webhooks' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: /^Reporters/ })).toBeVisible();
});

test('cards fold, move and hide, and the layout is kept', async ({ page }) => {
  // Fold Build health to its title.
  await card(page, 'Build health').getByRole('button', { name: 'Fold to its title' }).click();
  await expect(card(page, 'Build health').locator('.card-body')).toHaveCount(0);

  await page.getByRole('button', { name: 'Arrange the cards' }).click();
  await card(page, 'Activity').getByRole('button', { name: 'Hide this card' }).click();
  await expect(card(page, 'Activity')).toHaveCount(0);
  await card(page, 'Build health').getByRole('button', { name: 'Move earlier' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('section.card h2').first()).toHaveText('Build health');

  await page.reload();
  await expect(page.locator('section.card h2').first()).toHaveText('Build health');
  await expect(card(page, 'Activity')).toHaveCount(0);
  await expect(card(page, 'Build health').locator('.card-body')).toHaveCount(0);

  await page.getByRole('button', { name: 'Arrange the cards' }).click();
  await page
    .locator('.layout-bar')
    .getByRole('button', { name: /Activity/ })
    .click();
  await page.getByRole('button', { name: 'Reset' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('section.card h2').first()).toHaveText('Work in progress');
  await expect(card(page, 'Activity')).toHaveCount(1);
});
