// A PR's review claim (#101, PR 11a): the tester's #42, whose review river
// claimed four days ago without a word since, shows who has it and that the
// claim went stale. The fixture server writes nothing on GitHub
// (`writes.claims` off), so there is no Claim button here.

import { expect, test } from '@playwright/test';

test("a PR's panel says who claimed its review, and when the claim went quiet", async ({ page }) => {
  await page.goto('/auth/login?next=%2Fpr%2F42');
  await expect(page.getByRole('heading', { name: 'feat(ui): a PR to review', exact: true })).toBeVisible();
  const claim = page.locator('.review-claim');
  await expect(claim).toContainText('Claimed by');
  // river, by login or by the nickname nicknames.spec.ts gives them for a while, in another worker.
  await expect(claim).toContainText(/river/i);
  await expect(claim.getByText('no word for 4 days')).toBeVisible();
  // Nothing to press: this Hub claims nothing on GitHub.
  await expect(page.getByRole('button', { name: 'Claim the review' })).toHaveCount(0);
});
