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
  await expect(page.locator('.page-head-lead')).toHaveText('Test #936');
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

  // Back to the Test bench leads to the bench; Start over says it posts nothing before it drops the test.
  await expect(again.getByRole('link', { name: 'Back to the Test bench' })).toHaveAttribute('href', '/qa');
  await again.getByRole('button', { name: 'Start over' }).click();
  // It asks on a line in place, saying it posts nothing.
  await expect(page.getByRole('alert')).toContainText('Nothing is posted');
  await page.getByRole('alert').getByRole('button', { name: 'Start over' }).click();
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

// The report (#101, PR 9a): once qa-cy lets the Hub comment as them, the new
// test of #936 (started above, nothing marked) holds Pass back, drafts the
// Fail from the checklist, and posts it: the run ends as reported, its comment
// queued (the fixture server sends nothing to GitHub).
test('a QA posts a Fail drafted from their checklist, once they let the Hub comment as them', async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'qa-cy', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/qa/test/936');
  await expect(page).toHaveURL(/\/qa\/test\/936$/);
  try {
    const report = page.getByRole('region', { name: 'Report' });
    await expect(report.getByRole('heading', { name: 'Done testing? Post your report' })).toBeVisible();
    await expect(report.getByText('once you let the Hub comment as you')).toBeVisible();
    await report.getByRole('button', { name: 'Allow it in Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Allow on GitHub' }).click();
    await expect(settings.locator('#github').getByText(/^Allowed/)).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).first().click();
    // GitHub's page sends them back to their start page: back to the test.
    await page.goto('/qa/test/936');

    const form = page.getByRole('region', { name: 'Your test' });
    const steps = form.locator('.test-step');
    await steps.nth(1).locator('label', { hasText: 'Failed' }).click();
    await steps.nth(1).getByRole('textbox', { name: "Step 2's note" }).fill('The IM tab went last.');
    await expect(form).toContainText('1 of 2 steps done');
    await expect(report).toContainText('Pick Pass or Fail: the Hub drafts your report');
    // Step 1 isn't done, step 2 failed: no Pass.
    await expect(report.getByRole('radio', { name: 'Pass' })).toBeDisabled();
    await expect(report).toContainText('Pass needs every step passed or skipped: 1 failed, 1 not done');

    await report.locator('label', { hasText: 'Fail' }).click();
    const text = report.getByRole('textbox', { name: 'Report text' });
    await expect(text).toHaveValue(
      /^\*\*QA: ❌ Fail\*\* on `nightly-2026\.11\.28`\nEnvironment: Windows 11, Aditi beta grid\nFix: #60/,
    );
    await expect(text).toHaveValue(/2\. ❌ Failed: Drag the IM tab first, then close and reopen the chat window\./);
    await expect(text).toHaveValue(/Note: The IM tab went last\./);
    await expect(report).toContainText('Your report is posted; the issue and its board Status stay as they are.');
    await text.fill('Copilot says it fails.');
    await expect(report.getByText('“Copilot”: names an AI assistant. Take it out to post.')).toBeVisible();
    await expect(report.getByRole('button', { name: 'Post Fail' })).toBeDisabled();
    await report.getByRole('button', { name: 'Redraft from the checklist' }).click();
    await expect(text).toHaveValue(/^\*\*QA: ❌ Fail\*\*/);
    await report.getByRole('button', { name: 'Post Fail' }).click();

    // Reported: a new test may start, and the runs say where the report is.
    await expect(page.getByRole('button', { name: 'Start test' })).toBeVisible();
    const history = page.getByRole('region', { name: 'Runs of this issue' });
    await expect(history.locator('summary').first()).toContainText('qa-cy · Fail · 1 of 2 steps');
    await history.locator('summary').first().click();
    await expect(history).toContainText('The report is on its way to GitHub.');
  } finally {
    // Others' specs comment as qa-cy nowhere, but leave the fixtures as they were.
    await page.evaluate(() => fetch('/api/me/grant', { method: 'DELETE' }));
  }
});
