// "Open this session" (C1, src/work/links.ts): a session connected to Remote
// Control opens at claude.ai, from My machines and Today, for its owner; with
// none connected, My machines says how to connect them.

import { expect, test } from '@playwright/test';

test('a session connected to Remote Control opens from My machines and Today; with none, the hint', async ({
  page,
  request,
}) => {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Create a report token' }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  await page.keyboard.press('Escape');

  const send = async (remote?: string) => {
    const now = new Date().toISOString();
    const res = await request.put('/api/work/report', {
      headers: { authorization: `Bearer ${token}` },
      data: {
        machine: 'e2e-remote',
        version: 'app-0.4.0',
        tasks: [
          {
            name: 'rc-task',
            branch: 'feat/rc',
            lastCommitAt: now,
            lastCommit: 'Try it',
            changedFiles: 1,
            sessions: [
              {
                id: 'dddd4444',
                state: 'waiting',
                waitingFor: 'permission',
                startedAt: now,
                lastAt: now,
                ...(remote ? { remote } : {}),
              },
            ],
          },
        ],
        sessions: [],
        hook: 'on',
      },
    });
    expect(res.status()).toBe(200);
  };
  const pc = page.locator('section.machine', { has: page.getByRole('heading', { name: 'e2e-remote' }) });

  // Not connected: no link, and how to get one (unless another PC's session has one already).
  await send();
  await page.goto('/machines');
  await expect(pc.locator('.row', { hasText: 'rc-task' })).toContainText('Answer Claude: an approval');
  await expect(pc.getByRole('link', { name: 'Open session' })).toHaveCount(0);
  const links = (await (await page.request.get('/api/work/links')).json()).links as unknown[];
  if (!links.length) await expect(page.locator('.machine-hint')).toContainText('Enable Remote Control for all sessions');

  // Connected: the row opens the session at claude.ai, in a new tab.
  await send('session_01e2eRemote');
  await page.reload();
  const open = pc.locator('.row', { hasText: 'rc-task' }).getByRole('link', { name: 'Open session' });
  await expect(open).toHaveAttribute('href', 'https://claude.ai/code/session_01e2eRemote');
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(page.locator('.machine-hint')).toHaveCount(0);

  // Today's item for it, too.
  await page.goto('/today');
  const item = page.locator('.next-action, .row').filter({ hasText: 'rc-task' }).first();
  await expect(item.getByRole('link', { name: 'Open session' })).toHaveAttribute(
    'href',
    'https://claude.ai/code/session_01e2eRemote',
  );
});

test("someone else gets none of a person's links", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: 'visitor', url: 'http://localhost:18087' }]);
  const page = await context.newPage();
  await page.goto('/auth/login');
  expect(await (await page.request.get('/api/work/links')).json()).toEqual({ links: [] });
  await context.close();
});
