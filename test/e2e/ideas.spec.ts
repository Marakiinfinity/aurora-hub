// The Ideas page (docs/ideas.md): the team proposes and votes; votes never
// approve an idea, a planner does and is named on it (no issue opened here:
// the fixture Hub has `writes.ideas` off), and an issued one shows its issue
// and PRs.

import { expect, type Page, test } from '@playwright/test';

const idea = (page: Page, title: string) => page.locator('li.idea', { hasText: title });

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
});

test('the team proposes and votes; a planner approves an idea, named on it; an issued one followed to its PR', async ({
  page,
  browser,
}) => {
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Ideas' }).click();
  await expect(page).toHaveURL(/\/ideas$/);
  await expect(page.getByText('Feature ideas the team votes on')).toBeVisible();
  // No threshold to set: a planner approves by hand.
  await expect(page.getByLabel('Score that approves an idea')).toHaveCount(0);

  // Issued as #940, which PR #45 closes: in a PR, with the planner who approved it.
  const audio = idea(page, 'Spatial audio for voice chat');
  await expect(audio.locator('.tag').first()).toHaveText('In a PR');
  await expect(audio.getByRole('link', { name: '#940' })).toBeVisible();
  // Its PR in the one row: its title, its number.
  await expect(audio.locator('li.row', { hasText: '#45' })).toBeVisible();
  await expect(audio.locator('.idea-meta')).toContainText('approved by tester');

  // A declined one, folded, with why.
  await page.locator('details.idea-declined summary').click();
  await expect(idea(page, 'A built-in voice changer')).toContainText('Out of scope');

  // Proposed: with the author's vote up.
  await page.getByRole('button', { name: 'Propose an idea' }).click();
  // What already looks like it shows while the title is written: duplicates first.
  await page.getByLabel('Title').fill('Region bookmarks');
  await expect(page.locator('.idea-similar')).toContainText('Bookmarks for favourite regions');
  await page.getByLabel('Title').fill('Teleport history');
  await page.getByLabel('Description').fill('The last ten places you teleported to.');
  // An area is needed: its issue's label.
  const propose = page.getByRole('button', { name: 'Propose', exact: true });
  await expect(propose).toBeDisabled();
  await page.locator('label.idea-area-choice', { hasText: /^ui$/ }).click();
  await expect(page.getByRole('checkbox', { name: 'ui', exact: true })).toBeChecked();
  await propose.click();
  const mine = idea(page, 'Teleport history');
  await expect(mine.locator('.idea-score b')).toHaveText('1');
  await expect(mine.locator('.idea-area')).toHaveText(['ui']);
  await expect(mine).not.toContainText('to approve');
  // Down instead: net -1.
  await mine.getByRole('button', { name: 'Vote down' }).click();
  await expect(mine.locator('.idea-score b')).toHaveText('-1');

  // A third vote up doesn't approve Bookmarks: votes never do.
  const bookmarks = idea(page, 'Bookmarks for favourite regions');
  await bookmarks.getByRole('button', { name: 'Vote up' }).click();
  await expect(bookmarks.locator('.idea-score b')).toHaveText('3');
  await expect(bookmarks.getByRole('button', { name: 'Vote up' })).toBeEnabled();

  // Not a planner: no Approve.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const theirs = await dev.newPage();
  await theirs.goto('/auth/login?next=/ideas');
  await expect(idea(theirs, 'Bookmarks for favourite regions').locator('.idea-score b')).toHaveText('3');
  await expect(theirs.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await dev.close();

  // The tester, a planner, approves it: named on it, waiting for the switch here.
  // It asks first, in place, saying what follows.
  await bookmarks.getByRole('button', { name: 'Approve' }).click();
  await expect(bookmarks.getByRole('alert')).toContainText('Its votes stop, and you are named as approving it.');
  await bookmarks.getByRole('button', { name: 'Approve' }).click();
  await expect(bookmarks.locator('.tag').first()).toHaveText('Approved');
  await expect(bookmarks.locator('.idea-meta')).toContainText('approved by tester');
  await expect(bookmarks).toContainText("This Hub doesn't open issues yet");
  // Voting is over: its score alone, no arrows.
  await expect(bookmarks.getByRole('button', { name: 'Vote up' })).toHaveCount(0);
  await expect(bookmarks.locator('.idea-score b')).toHaveText('3');
  await expect(bookmarks.getByRole('button', { name: 'Approve' })).toHaveCount(0);
});
