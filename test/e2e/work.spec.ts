// Work in progress: a reporter's report reaches the card live.

import { expect, type Page, test } from '@playwright/test';

const card = (page: Page) => page.locator('section.card', { has: page.locator('h2', { hasText: 'Work in progress' }) });

test('a report token sends tasks that show in Work in progress, and only reports', async ({ page, request }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
  await expect(card(page)).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByText('Report my agent tasks').click();
  await dialog.getByLabel('Token name').fill('e2e reporter');
  await dialog.getByRole('button', { name: 'Create' }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  await expect(dialog.locator('.tokens li', { hasText: 'e2e reporter' })).toContainText('report');
  await expect(dialog.locator('pre.commands')).toContainText('hub-reporter.ps1 -Setup -Hub http://localhost:18087');
  await page.keyboard.press('Escape');

  const now = new Date().toISOString();
  const res = await request.put('/api/work/report', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      machine: 'e2e-pc',
      version: '1',
      tasks: [
        {
          name: 'review-flow',
          branch: 'feat/a-pr-to-review',
          lastCommitAt: now,
          lastCommit: 'Add the flow',
          changedFiles: 1,
        },
      ],
    },
  });
  expect(res.status()).toBe(200);
  await expect(card(page)).toContainText('review-flow', { timeout: 5000 });
  await expect(card(page)).toContainText('Add the flow');
  // Its PR, by branch and author.
  await expect(card(page)).toContainText('PR #42');
  await expect(card(page)).toContainText('reporting');

  const read = await request.get('/api/prs', { headers: { authorization: `Bearer ${token}` } });
  expect(read.status()).toBe(403);
});
