// A QA's Fail on the dev's Today (#101, PR 9b): qa-cy's report on #937,
// posted from the Hub, puts it in river's Act now (their Next action) as Failed QA, with the
// report to read, in place of the plain Todo.

import { expect, test } from '@playwright/test';

test("a QA's Fail is the dev's to act on, with the report", async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'river', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/today');
  // Their one thing to act on: Today's Next action.
  const next = page.getByRole('region', { name: 'Next action' });
  await expect(next).toContainText('Fix what failed');
  await expect(next).toContainText('Group chat scroll jumps #937');
  await expect(next).toContainText("qa-cy's test failed");
  await expect(next.getByRole('link', { name: 'Read the report' })).toHaveAttribute(
    'href',
    'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/937#issuecomment-1',
  );
  // Once: no row of it again, under Up next as a Todo.
  await expect(page.locator('.row', { hasText: 'Group chat scroll jumps' })).toHaveCount(0);
});
