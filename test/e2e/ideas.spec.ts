// The Ideas page (docs/ideas.md): the team proposes and votes; an idea
// voted to the threshold is approved (no issue opened here: the fixture
// Hub has `writes.ideas` off), and an issued one shows its issue and PRs.

import { expect, type Page, test } from '@playwright/test';

const idea = (page: Page, title: string) => page.locator('li.idea', { hasText: title });

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
});

test('the team proposes and votes; an idea at the threshold is approved, an issued one followed to its PR', async ({
  page,
}) => {
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Ideas' }).click();
  await expect(page).toHaveURL(/\/ideas$/);
  await expect(page.getByRole('heading', { name: 'Ideas', level: 2 })).toBeVisible();

  // Issued as #940, which PR #45 closes: in a PR.
  const audio = idea(page, 'Spatial audio for voice chat');
  await expect(audio.locator('.tag').first()).toHaveText('In a PR');
  await expect(audio.getByRole('link', { name: '#940' })).toBeVisible();
  await expect(audio.getByRole('link', { name: '#45' })).toBeVisible();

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
  await expect(mine).toContainText('2 more to approve');
  // Down instead: net -1.
  await mine.getByRole('button', { name: 'Vote down' }).click();
  await expect(mine.locator('.idea-score b')).toHaveText('-1');

  // The third vote up approves Bookmarks: it waits for the switch here.
  const bookmarks = idea(page, 'Bookmarks for favourite regions');
  await expect(bookmarks).toContainText('1 more to approve');
  await bookmarks.getByRole('button', { name: 'Vote up' }).click();
  await expect(bookmarks.locator('.tag').first()).toHaveText('Approved');
  await expect(bookmarks).toContainText('writes.ideas is off');
  await expect(bookmarks.getByRole('button', { name: 'Vote up' })).toBeDisabled();
});
