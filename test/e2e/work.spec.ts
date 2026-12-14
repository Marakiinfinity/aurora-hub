// Work in progress: a reporter's report reaches the card live.

import { expect, type Page, test } from '@playwright/test';

const card = (page: Page) => page.locator('section.card', { has: page.locator('h2', { hasText: 'Work in progress' }) });

test('a report token sends tasks that show in Work in progress, and only reports', async ({ page, request }) => {
  await page.goto('/auth/login?next=/people');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  await expect(card(page)).toBeVisible();

  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  // The reporter section makes its own report token.
  await dialog.getByRole('button', { name: 'Create a report token' }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  expect(token).toMatch(/^hub_/);
  // My machines' test makes one too, at the same time: the first will do.
  await expect(dialog.locator('.tokens li', { hasText: 'Reporter (' }).first()).toContainText('report');
  // The desktop app first; the script's commands a click away.
  await expect(dialog.getByRole('link', { name: 'Download the desktop app' })).toBeVisible();
  await dialog.getByText('Script: Linux, macOS').click();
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
          sessions: [{ id: 'abcd1234', state: 'waiting', startedAt: now, lastAt: now, waitingFor: 'question' }],
        },
      ],
      sessions: [{ id: 'ef567890', state: 'working', startedAt: now, lastAt: now, pr: 43 }],
    },
  });
  expect(res.status()).toBe(200);
  await expect(card(page)).toContainText('review-flow', { timeout: 5000 });
  await expect(card(page)).toContainText('Add the flow');
  // Its PR, by branch and author.
  await expect(card(page)).toContainText('PR #42');
  await expect(card(page)).toContainText('reporting');
  // Its PR's state on the task line.
  await expect(card(page).locator('.work-tasks li', { hasText: 'review-flow' })).toContainText('CI OK');
  // The waiting session in the Needs you strip.
  await expect(card(page).locator('.needs-you')).toContainText('tester');
  await expect(card(page).locator('.needs-you')).toContainText('review-flow · e2e-pc');
  await expect(card(page).locator('.needs-you')).toContainText('asks a question');
  // Its Claude session (My machines' test reports another PC at the same time: by its id), and one in
  // the main checkout.
  await expect(card(page).getByTitle('Claude Code session abcd1234')).toContainText('waiting for tester');
  await expect(card(page).locator('.main-sessions')).toContainText('main checkout · e2e-pc');
  await expect(card(page).locator('.main-sessions')).toContainText('working');
  // That session runs `gh pr` on someone else's PR: a review, shown on the PR too.
  await expect(card(page).locator('.main-sessions')).toContainText('on #43');
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Pull requests' }).click();
  await expect(page.locator('.pulls .row', { hasText: '#43' })).toContainText('tester reviewing');
  // Its own PR shows the session on it, waiting for tester.
  const own = page.locator('.pulls .row', { hasText: '#42' });
  await expect(own).toContainText('Claude waiting');
  await expect(own.getByText('Claude waiting')).toHaveAttribute('title', /tester on e2e-pc: 1 waiting/);

  const read = await request.get('/api/prs', { headers: { authorization: `Bearer ${token}` } });
  expect(read.status()).toBe(403);

  // On Today, the waiting session says what it waits for and where.
  await page.goto('/today');
  // Its own row (My machines' test has a session waiting too), or the next action card when it is
  // Act now's first.
  const session = page
    .locator('.row, .next-action')
    .filter({ hasText: 'Answer Claude' })
    .filter({ hasText: 'review-flow' });
  await expect(session).toContainText('a question');
  await expect(session).toContainText('review-flow');
  await expect(session).toContainText('e2e-pc');
});
