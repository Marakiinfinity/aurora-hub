// The My PRs page: the tester's own open PR on the fixture, #42, as
// Contribute explains it, with its CI and river's review claim, quiet for
// four days; the merged ones folded (the fixture's merges are dana's); and
// Today's My PRs strip leading to it.

import { expect, test } from '@playwright/test';

test('My PRs lists your open PRs with their review claim, the merged ones folded', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fmy-prs');
  await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'My PRs' })).toBeVisible();
  const open = page.locator('section', { has: page.getByRole('heading', { name: 'Open' }) });
  const row = open.locator('.row', { hasText: 'a PR to review' });
  await expect(row).toBeVisible();
  // A green CI isn't written (docs/design.md, "Colour means state"): only a red or a running one.
  await expect(row).not.toContainText('CI green');
  await expect(row).toContainText('Review claimed by river');
  await expect(row).toContainText('stale');
  // Someone else's: not listed.
  await expect(open).not.toContainText('a PR with red CI');

  const merged = page.locator('details', { hasText: 'Merged in the last 30 days' });
  await expect(merged.getByText('Merged in the last 30 days (0)')).toBeVisible();
  await merged.getByText(/^Merged in the last 30 days/).click();
  await expect(merged).toContainText('None.');

  // Today's strip leads here.
  await page.goto('/today');
  const strip = page.locator('.side-panel', { has: page.getByRole('heading', { name: 'My PRs' }) });
  await strip.getByRole('link', { name: 'My PRs' }).click();
  await expect(page).toHaveURL(/\/my-prs$/);
  await expect(open.locator('.row', { hasText: 'a PR to review' })).toBeVisible();
});
