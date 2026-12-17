// The Pull requests page: every open PR once, by lane, with views, a sort and
// a decision's notes; Ship's old address leads here. Other specs move #42
// (the dashboard test reviews it): these assertions leave it out.

import { expect, type Page, test } from '@playwright/test';

const lane = (page: Page, name: string) =>
  page.locator('section.pulls-lane', { has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });
const numbers = (page: Page) => page.locator('.pulls .row .row-number').allTextContents();

test('every open PR once, by lane, the stuck flagged and the held last', async ({ page }) => {
  // Ship's address: Pull requests, in place of it in the history.
  await page.goto('/auth/login?next=%2Fship');
  await expect(page).toHaveURL(/\/pulls$/);
  await expect(page).toHaveTitle(/^(\(\d+\) )?Pull requests · Aurora Hub$/);
  await expect(lane(page, 'Waiting on the author')).toContainText('#43');
  await expect(lane(page, 'Waiting on the author').getByRole('heading')).toContainText('1 stuck');
  await expect(lane(page, 'Waiting on the author').locator('.row', { hasText: '#43' })).toContainText('Red CI');
  // A conflict says so, in red, until the author rebases.
  await expect(page.locator('.pulls .row', { hasText: '#46' })).toContainText('Conflicts with main');
  // A decision keeps its review's notes under its row, and its clock starts at the review.
  const decision = lane(page, 'Needs a decision').locator('.row', { hasText: '#44' });
  await expect(decision).toContainText('For the human to decide: A or B');
  await expect(decision.locator('.row-age')).not.toHaveClass(/age-(slow|stuck)/);
  // The Priority of the issue it closes.
  await expect(decision).toContainText('High');
  // Held ones last: waiting for a review slot.
  await expect(lane(page, 'On hold').locator('.row', { hasText: '#48' })).toContainText('Waiting for a review slot');
  const all = await numbers(page);
  expect(new Set(all).size).toBe(all.length);
  expect(all).toEqual(expect.arrayContaining(['#43', '#44', '#45', '#46', '#47', '#48', '#49']));

  await lane(page, 'Waiting on the author')
    .getByRole('link', { name: /a PR with red CI/ })
    .click();
  await expect(page.getByRole('dialog', { name: 'PR #43' })).toBeVisible();
  await page.keyboard.press('Escape');
});

test('a reviewed PR waits on a founder; one not reviewed yet says it will', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fpulls');
  const founder = lane(page, 'Waiting on a founder');
  // Reviewed, but GitHub won't merge it yet: never "Ready to merge".
  await expect(founder.locator('.row', { hasText: '#49' })).toContainText('Waiting on a founder');
  await expect(founder.locator('.row', { hasText: '#49' })).not.toContainText('Ready to merge');
  // #45 is not reviewed yet: still to review, tagged for what comes after.
  await expect(lane(page, 'To review').locator('.row', { hasText: '#45' })).toContainText('founder review');
  // A PR the founders were never asked for carries no tag.
  await expect(page.locator('.pulls .row', { hasText: '#46' })).not.toContainText('founder review');
  // With no PR waiting on a founder in view, no such lane.
  await page
    .getByRole('main')
    .getByRole('button', { name: /^Needs a decision/ })
    .click();
  await expect(page.locator('.pulls .row .row-number')).toHaveText(['#44']);
  await expect(founder).toHaveCount(0);
});

test("a PR waiting on a founder is in each founder's Act now", async ({ page, context }) => {
  // someone is a founder (fixtures.ts FOUNDERS); #49 is outside their Areas, theirs to see all the same.
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=%2Ftoday');
  const row = page.getByRole('region', { name: 'Act now' }).locator('.row', { hasText: '#49' });
  await expect(row).toContainText('Approve on GitHub');
  await expect(row).not.toContainText('Ready to merge');
});

test('its author sees their PR waiting on a founder on their track', async ({ page }) => {
  // tester wrote #49 (fixtures.ts): In flight, at Ready on Today's My PRs, waiting on a founder.
  await page.goto('/auth/login?next=%2Ftoday');
  const strip = page.locator('.side-panel', { has: page.getByRole('heading', { name: 'My PRs' }) });
  await expect(strip).toContainText('#49');
  await expect(strip).toContainText('Waiting on a founder');
});

test('views narrow it, and the sort reorders it', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fpulls');
  // The page's own views: the sidebar's role selector has an All too.
  const view = (name: string) => page.getByRole('main').getByRole('button', { name: new RegExp(`^${name}`) });

  await view('Needs a decision').click();
  await expect(view('Needs a decision')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.pulls .row .row-number')).toHaveText(['#44']);

  await view('From contributors').click();
  await expect(page.locator('.pulls-lane .row .row-number')).toHaveText(['#47', '#48']);
  // Their runs, descriptions and review slots, under the list.
  await expect(page.locator('.pulls section.card h2', { hasText: 'Outside contributors' })).toBeVisible();

  await view('Stuck').click();
  await expect(page.locator('.pulls .row', { hasText: '#43' })).toBeVisible();
  await expect(page.locator('.pulls .row', { hasText: '#44' })).toHaveCount(0);

  // By Priority: the one closing a High issue first, its lane said on its row.
  await view('All').click();
  await page.getByLabel('Sort by').selectOption({ label: 'Priority' });
  await expect(page.locator('.pulls-lane')).toHaveCount(0);
  await expect(page.locator('.pulls .row').first()).toContainText('#44');
});
