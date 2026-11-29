// My machines: each PC's reporter, version and last report, its tasks and
// Claude sessions, waiting ones first; with none, how to set one up.

import { expect, test } from '@playwright/test';

test('a PC that reports shows its reporter, its tasks and the session that waits', async ({ page, request }) => {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Create a report token' }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  await page.keyboard.press('Escape');

  const now = new Date().toISOString();
  const res = await request.put('/api/work/report', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      machine: 'e2e-laptop',
      version: 'app-0.4.0',
      tasks: [
        {
          name: 'quiet-task',
          branch: 'feat/quiet',
          lastCommitAt: now,
          lastCommit: 'Start it',
          changedFiles: 2,
          ahead: 1,
          sessions: [{ id: 'aaaa1111', state: 'working', startedAt: now, lastAt: now }],
        },
        {
          name: 'asks-task',
          branch: 'feat/asks',
          lastCommitAt: now,
          lastCommit: 'Ask',
          changedFiles: 1,
          sessions: [{ id: 'bbbb2222', state: 'waiting', startedAt: now, lastAt: now, waitingFor: 'question' }],
        },
      ],
      sessions: [],
    },
  });
  expect(res.status()).toBe(200);

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'My machines' }).click();
  await expect(page).toHaveURL(/\/machines$/);
  const pc = page.locator('section.machine', { has: page.getByRole('heading', { name: 'e2e-laptop' }) });
  await expect(pc).toContainText('Desktop app 0.4.0', { timeout: 5000 });
  await expect(pc).toContainText('1 session waits for you');
  // The waiting one first, saying what it waits for; the other has no PR yet.
  await expect(pc.locator('.row').first()).toContainText('asks-task');
  await expect(pc.locator('.row').first()).toContainText('Answer Claude: a question');
  await expect(pc.locator('.row', { hasText: 'quiet-task' })).toContainText('No PR yet');
  await expect(pc.locator('.row', { hasText: 'quiet-task' })).toContainText('1 commit ahead');
});

test('with no reporter, the page says how to set one up', async ({ page, context }) => {
  // qa-ben runs none (a QA's sidebar doesn't offer the page; its address still opens it).
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ben', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/machines');
  await expect(page.getByRole('heading', { name: 'No reporter on any of your PCs' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create a report token' })).toBeVisible();
});
