// The Reviews page (#101, PR 11b): the tester's review queue on the fixture
// PRs, in review-queue.ps1's order; river's claim on #42, quiet for four
// days, under Stale claims; and, folded, what is out of the queue and why.

import { expect, test } from '@playwright/test';

test('the Reviews page lists the queue, the stale claims and what is left out', async ({ page }) => {
  await page.goto('/auth/login?next=%2Freviews');
  await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Reviews' })).toBeVisible();
  const queue = page.locator('section', { has: page.getByRole('heading', { name: 'Your queue' }) });
  await expect(queue).toContainText('a PR nobody reviews yet');
  await expect(queue.locator('.row', { hasText: 'a PR nobody reviews yet' })).toContainText('New');
  // CI red, a slot, a description: out of it.
  await expect(queue).not.toContainText('a PR with red CI');

  // The tester's ⚠️ on #44, nobody having answered: theirs to decide.
  const waiting = page.locator('section', { has: page.getByRole('heading', { name: 'Waiting on you' }) });
  // Its CI is green, which isn't written: only what holds the merge back is.
  await expect(waiting.locator('.row', { hasText: 'a PR needing a decision' })).toContainText('Decide');
  await expect(waiting.locator('.row', { hasText: 'a PR needing a decision' })).not.toContainText('CI green');
  await expect(queue).not.toContainText('a PR needing a decision');

  const stale = page.locator('section', { has: page.getByRole('heading', { name: 'Stale claims' }) });
  await expect(stale.locator('.row', { hasText: 'a PR to review' })).toContainText(/claimed by river/i); // or by their nickname: nicknames.spec.ts, another worker
  await expect(stale).toContainText('no word for 4 days');

  const left = page.locator('details', { hasText: 'Left out of your queue' });
  await left.getByText(/^Left out of your queue/).click();
  await expect(left.locator('.row', { hasText: 'a PR with red CI' })).toContainText('CI red: waiting on its author');
  await expect(left.locator('.row', { hasText: 'half a description' })).toContainText('Waiting for its description');

  // A row opens its PR's panel.
  await queue.locator('.row', { hasText: 'a PR nobody reviews yet' }).locator('.row-title').click();
  await expect(page.getByRole('dialog', { name: /#45/ })).toBeVisible();
});
