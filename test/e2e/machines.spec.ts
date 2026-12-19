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
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString();
  const earlier = new Date(Date.now() - 60_000).toISOString();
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
          sessions: [
            {
              id: 'aaaa1111',
              state: 'working',
              startedAt: now,
              lastAt: now,
              hub: [
                { tool: 'issue', number: 904, at: earlier },
                { tool: 'draft', number: 904, at: now },
                { tool: 'search', at: now },
              ],
              status: { text: 'writing the gaze tests', at: now },
            },
          ],
        },
        {
          // Before any PR, on the issue its branch names: the status shows beside the live marker.
          name: 'hud-904',
          branch: 'fix/hud-904',
          lastCommitAt: now,
          lastCommit: 'Scale it',
          changedFiles: 1,
          sessions: [
            {
              id: 'cccc3333',
              state: 'working',
              startedAt: now,
              lastAt: now,
              status: { text: 'measuring the HUD at 4K', at: now },
            },
          ],
        },
        {
          name: 'asks-task',
          branch: 'feat/asks',
          lastCommitAt: now,
          lastCommit: 'Ask',
          changedFiles: 1,
          sessions: [{ id: 'bbbb2222', state: 'waiting', startedAt: now, lastAt: now, waitingFor: 'question' }],
        },
        {
          // Two commits only this PC holds, the last two days ago; main changed the rules since.
          name: 'risky-task',
          branch: 'feat/risky',
          lastCommitAt: daysAgo(2),
          lastCommit: 'Half done',
          changedFiles: 0,
          ahead: 2,
          upstream: 'none',
          unpushed: 2,
          rulesBehind: ['AGENTS.md'],
        },
      ],
      sessions: [],
      hook: 'partial',
      rulesBehind: ['CLAUDE.md'],
    },
  });
  expect(res.status()).toBe(200);

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'My machines' }).click();
  await expect(page).toHaveURL(/\/machines$/);
  const pc = page.locator('section.machine', { has: page.getByRole('heading', { name: 'e2e-laptop' }) });
  await expect(pc).toContainText('Desktop app 0.4.0', { timeout: 5000 });
  await expect(pc).toContainText('1 session waits for you');
  // Still reporting: nothing to forget (it would come back at its next report).
  await expect(pc.getByRole('button', { name: /^Forget this PC/ })).toHaveCount(0);
  // The waiting one first, saying what it waits for; the other has no PR yet.
  await expect(pc.locator('.row').first()).toContainText('asks-task');
  await expect(pc.locator('.row').first()).toContainText('Answer Claude: a question');
  await expect(pc.locator('.row', { hasText: 'quiet-task' })).toContainText('No PR yet');
  await expect(pc.locator('.row', { hasText: 'quiet-task' })).toContainText('1 commit ahead');
  // Its session's calls to the Hub's tools, each once, newest first.
  await expect(pc.locator('.row', { hasText: 'quiet-task' })).toContainText('on the Hub: drafted on #904, read #904');
  // And the status its agent set, in its words.
  await expect(pc.locator('.row', { hasText: 'quiet-task' })).toContainText('“writing the gaze tests”');
  // Work only this PC holds, and what the desktop app tells of its setup.
  const risky = pc.locator('.row', { hasText: 'risky-task' });
  await expect(risky).toContainText('Never pushed: 2 commits only on this PC');
  await expect(risky).toContainText('agent rules behind main: merge main');
  await expect(pc.locator('.machine-setup')).toContainText("Claude's hook is only partly set");
  await expect(pc.locator('.machine-setup')).toContainText(
    "The main checkout's agent rules are behind main (CLAUDE.md)",
  );

  // Today's side panel counts it.
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Today' }).click();
  await expect(page.locator('.machine-line', { hasText: 'e2e-laptop' })).toContainText('1 at risk');

  // The issue its task is on says who is on it now, and what their agent says it does.
  await page.goto('/issue/904');
  await expect(page.getByText('Claude now')).toBeVisible();
  await expect(page.locator('dd', { hasText: 'on e2e-laptop' })).toContainText('1 working, “measuring the HUD at 4K”');
});

test('with no reporter, the page says how to set one up', async ({ page, context }) => {
  // qa-ben runs none (a QA's sidebar doesn't offer the page; its address still opens it).
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ben', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/machines');
  await expect(page.getByRole('heading', { name: 'No reporter on any of your PCs' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create a report token' })).toBeVisible();
});

test('an offline PC is forgotten from My machines, asked first', async ({ page, context }) => {
  // someone's PC silent since yesterday (fixtures.ts seedOfflinePc): back if an earlier run forgot it.
  expect((await page.request.post('/e2e/offline-pc', { data: { machine: 'someone-old-pc' } })).status()).toBe(204);
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/machines');
  const pc = page.locator('section.machine', { has: page.getByRole('heading', { name: 'someone-old-pc' }) });
  await expect(pc).toContainText('offline');
  await pc.getByRole('button', { name: 'Forget this PC: someone-old-pc' }).click();
  const ask = pc.getByRole('alert');
  await expect(ask).toContainText('Forget someone-old-pc? It leaves the Hub now');
  // Cancel keeps it; Forget takes it away.
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(pc.getByRole('alert')).toHaveCount(0);
  await pc.getByRole('button', { name: 'Forget this PC: someone-old-pc' }).click();
  await pc.getByRole('alert').getByRole('button', { name: 'Forget', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'someone-old-pc' })).toHaveCount(0);
});
