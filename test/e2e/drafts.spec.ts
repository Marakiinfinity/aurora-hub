// An agent's draft (#101, PR 10): river's agent, with river's read token,
// drafts a comment on #937; river sees it on Today, finds it in the issue's
// panel, ready to read and post, and discards it. Nothing reaches GitHub.

import { expect, test } from '@playwright/test';

const BASE = 'http://localhost:18087';

test("an agent's draft waits on Today and in the issue's panel, for its person to post or discard", async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'river', url: BASE }]);
  await page.goto('/auth/login?next=%2Ftoday');
  const created = await page.request.post('/api/tokens', { headers: { origin: BASE }, data: { name: 'my agent' } });
  const token = (await created.json()) as { id: number; token: string };
  try {
    const drafted = await page.request.post('/api/issues/937/draft', {
      headers: { authorization: `Bearer ${token.token}` },
      data: { kind: 'comment', text: 'Still jumps on 0.9.5 with two groups open.' },
    });
    expect(drafted.status()).toBe(201);
    // Posting needs river's leave to comment as them: given in Settings.
    await page.goto('/today');
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Allow on GitHub' }).click();
    await expect(settings.locator('#github').getByText(/^Allowed/)).toBeVisible();
    await page.goto('/today');

    await expect(page.getByText('your agent drafted a comment · open it to read, post or discard')).toBeVisible();
    await page.locator('.row', { hasText: 'Group chat scroll jumps' }).first().locator('.row-title').click();
    const panel = page.getByRole('dialog', { name: 'Issue #937' });
    await expect(panel.getByRole('status').filter({ hasText: 'Your agent drafted this comment' })).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Your comment' })).toHaveValue(
      'Still jumps on 0.9.5 with two groups open.',
    );
    await expect(panel.getByRole('button', { name: 'Comment as you' })).toBeEnabled();
    await panel.getByRole('button', { name: 'Discard the draft' }).click();
    await expect(panel.getByText('Discarded: the draft is gone.')).toBeVisible();
    await expect(panel.getByRole('textbox', { name: 'Your comment' })).toHaveValue('');
    // Today follows, live: no reload.
    await page.getByRole('dialog', { name: 'Issue #937' }).getByRole('button', { name: 'Close' }).first().click();
    await expect(page.getByText('your agent drafted a comment')).toHaveCount(0);
  } finally {
    await page.evaluate(() => fetch('/api/me/grant', { method: 'DELETE' }));
    await page.request.delete(`/api/tokens/${token.id}`, { headers: { origin: BASE } });
  }
});
