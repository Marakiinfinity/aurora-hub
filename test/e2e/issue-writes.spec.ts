// The issue panel's On GitHub part (#101, PR 6): it leads to Settings until
// the reader lets the Hub comment as them; then a comment is queued, the
// draft check holds back one naming an assistant, and a planner gets Close
// with its reasons, the summary started from the merged PRs.

import { expect, type Page, test } from '@playwright/test';

const group = (page: Page, name: string) =>
  page.locator('section.stage', { has: page.getByRole('heading', { name, exact: true }) });
const openFog = async (page: Page) => {
  await group(page, 'Up next').locator('.row', { hasText: 'Fog in busy regions' }).locator('.row-title').click();
  return page.getByRole('dialog', { name: 'Issue #901' });
};

test('the issue panel comments as you once allowed, holds back what it may not say, and offers a planner Close', async ({
  page,
}) => {
  await page.goto('/auth/login?next=%2Ftoday');
  try {
    let panel = await openFog(page);
    await expect(panel.getByText('once you let the Hub comment as you')).toBeVisible();
    await panel.getByRole('button', { name: 'Allow it in Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Allow on GitHub' }).click();
    await expect(settings.locator('#github').getByText(/^Allowed/)).toBeVisible();
    await settings.getByRole('button', { name: 'Close' }).first().click();

    await page.goto('/today');
    panel = await openFog(page);
    const box = panel.getByRole('textbox', { name: 'Your comment' });
    await box.fill('Claude found the cause.');
    await expect(panel.getByText('“Claude”: names an AI assistant. Take it out to post.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Comment as you' })).toBeDisabled();
    await box.fill('It still happens on 0.9.5 in busy regions.');
    await panel.getByRole('button', { name: 'Comment as you' }).click();
    await expect(panel.getByText('Sent: your comment is on GitHub in a few seconds.')).toBeVisible();

    // The tester is a planner: Close, with its reasons.
    await panel.getByText('Close the issue', { exact: true }).click();
    await expect(panel.getByRole('radio', { name: 'Not planned' })).toBeVisible();
    await panel.getByText('Duplicate of', { exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Comment and close' })).toBeDisabled();
    // The start follows the reason while untouched: a duplicate names the issue it repeats.
    await panel.getByRole('textbox', { name: 'The issue it repeats' }).fill('940');
    await expect(panel.getByRole('textbox', { name: 'The summary, posted first' })).toHaveValue('Duplicate of #940.');
  } finally {
    // Others' specs open this panel as the tester too: their leave taken back, whatever happened above.
    await page.evaluate(() => fetch('/api/me/grant', { method: 'DELETE' }));
  }
});
