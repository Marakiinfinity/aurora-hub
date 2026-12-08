// A QA's test of an issue (#101, PR 8): from the Test bench, qa-cy carries
// on their test of #936, started before its PR's step 2 was reworded; the
// page offers the new steps and keeps step 1's result, saves each result and
// field as they go (a reload finds them), and a dropped test stays as
// history while a new one starts empty.

import { expect, test } from '@playwright/test';

test('a QA carries on a test, takes the new steps, saves as they go, and drops it to history', async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'qa-cy', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/qa');
  const row = page.locator('.row', { hasText: 'Chat tabs after a relog' });
  await row.getByRole('link', { name: 'Continue test · 2 of 2' }).click();
  await expect(page).toHaveURL(/\/qa\/test\/936$/);
  await expect(page.getByRole('heading', { name: 'Test #936' })).toBeVisible();
  // The Test bench stays marked in the sidebar.
  await expect(page.getByRole('navigation', { name: 'Pages' }).locator('[aria-current="page"]')).toHaveText(
    /Test bench/,
  );

  const form = page.getByRole('region', { name: 'Your test' });
  await expect(form.getByRole('status').first()).toContainText("PR #60's How to test changed since you started");
  await form.getByRole('button', { name: 'Use the new steps' }).click();
  await expect(form.getByText('changed since you started')).toHaveCount(0);
  const steps = form.locator('.test-step');
  await expect(steps).toHaveCount(2);
  await expect(steps.nth(1)).toContainText('Drag the IM tab first, then close and reopen the chat window.');
  // Step 1 didn't change: still passed; step 2 did: empty again.
  await expect(steps.nth(0).getByRole('radio', { name: 'Passed' })).toBeChecked();
  await expect(steps.nth(1).getByRole('radio', { name: 'Failed' })).not.toBeChecked();
  await expect(form).toContainText('1 of 2 steps done');

  await steps.nth(1).locator('label', { hasText: 'Blocked' }).click();
  await steps.nth(1).getByRole('textbox', { name: "Step 2's note" }).fill('The window would not reopen.');
  await form.getByRole('textbox', { name: 'Notes' }).fill('Tried twice.');
  await expect(form).toContainText('2 of 2 steps done');
  await expect(form.getByText(/^Saved/)).toBeVisible();

  // Another device, or a reload: the same test.
  await page.reload();
  const again = page.getByRole('region', { name: 'Your test' });
  await expect(again.locator('.test-step').nth(1).getByRole('radio', { name: 'Blocked' })).toBeChecked();
  await expect(again.getByRole('textbox', { name: "Step 2's note" })).toHaveValue('The window would not reopen.');
  await expect(again.getByRole('textbox', { name: 'Notes' })).toHaveValue('Tried twice.');
  await expect(again.getByRole('textbox', { name: 'Environment' })).toHaveValue('Windows 11, Aditi beta grid');

  page.once('dialog', (d) => d.accept());
  await again.getByRole('button', { name: 'Drop this test' }).click();
  await expect(page.getByRole('button', { name: 'Start test' })).toBeVisible();
  const history = page.getByRole('region', { name: 'Runs of this issue' });
  await expect(history).toContainText('qa-cy · dropped · 2 of 2 steps · nightly-2026.11.28');
  // A new test starts empty, from the environment of the last one.
  await page.getByRole('button', { name: 'Start test' }).click();
  const fresh = page.getByRole('region', { name: 'Your test' });
  await expect(fresh).toContainText('0 of 2 steps done');
  await expect(fresh.getByRole('textbox', { name: 'Environment' })).toHaveValue('Windows 11, Aditi beta grid');
  await expect(fresh.getByRole('combobox', { name: 'Build' })).toHaveValue('nightly-2026.11.28');
});
