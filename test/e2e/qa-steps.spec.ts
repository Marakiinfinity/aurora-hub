// Test steps the Hub drafts (docs/dashboard.md, "Drafted test steps"):
// #931's fix PR gives no How to test, so qa-ann's bench offers to have the
// Hub draft them; on the test page she asks, with what to focus on, and
// her test follows them, said to be the Hub's, not the PR author's. The
// fixture server's stand-in drafts them (no GitHub, no Claude API).

import { expect, test } from '@playwright/test';

test('a QA has the Hub draft the steps a fix PR lacks, and tests with them', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ann', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/qa');
  const row = page.locator('.row', { hasText: 'Cloud shadows render' });
  await row.getByRole('link', { name: 'have the Hub draft them' }).click();
  await expect(page).toHaveURL(/\/qa\/test\/931$/);

  const panel = page.getByRole('region', { name: 'Drafted steps' });
  await expect(panel).toContainText('PR #61 gives no test steps. The Hub can draft them');
  await panel.getByRole('textbox', { name: 'What to focus on' }).fill('the water reflections');
  await panel.getByRole('button', { name: 'Draft test steps' }).click();
  await expect(panel).toContainText('3 steps drafted by the Hub from PR #61');
  await expect(panel).toContainText('focus: “the water reflections”');
  await expect(panel).toContainText("Not written by the PR's author");
  await panel.getByText('The drafted steps').click();
  await expect(panel.locator('li').nth(2)).toContainText('Check the water reflections.');

  await expect(page.getByText('The 3 steps the Hub drafted, each with what to expect')).toBeVisible();
  await page.getByRole('button', { name: 'Start test' }).click();
  const form = page.getByRole('region', { name: 'Your test' });
  await expect(form.locator('.test-step')).toHaveCount(3);
  await expect(form.locator('.test-step').first()).toContainText('Turn on Advanced Lighting');

  // A redraft with no hint: the test under way is offered the new steps.
  await panel.getByRole('button', { name: 'Redraft' }).click();
  await expect(form.getByRole('status').first()).toContainText('The Hub drafted 2 steps for this test.');
  await form.getByRole('button', { name: 'Use the new steps' }).click();
  await expect(form.locator('.test-step')).toHaveCount(2);
  // Others' specs read qa-ann's bench: no test left under way on it.
  await form.getByRole('button', { name: 'Start over' }).click();
  await page.getByRole('alert').getByRole('button', { name: 'Start over' }).click();
  await expect(page.getByRole('button', { name: 'Start test' })).toBeVisible();

  // Back on the bench, folded under the issue, said to be the Hub's.
  await page.goto('/qa');
  await expect(page.locator('.row', { hasText: 'Cloud shadows render' })).toContainText(
    'How to test: 2 steps, drafted by the Hub from PR #61',
  );
});
