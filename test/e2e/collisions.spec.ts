// Collisions (src/widgets/collisions.ts): two people's tasks on the same
// issue and the same file, from their PCs' reports, each told on My machines
// and in their Today. Two devs of their own (someone, river): no other spec
// counts their Act now.

import { type Browser, expect, test } from '@playwright/test';

/** Signs `who` in, makes them a report token, and sends their PC's report. */
async function report(browser: Browser, who: string, machine: string, task: object) {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: who, url: 'http://localhost:18087' }]);
  const page = await context.newPage();
  await page.goto('/auth/login');
  const token = await page.evaluate(async () => {
    const r = await fetch('/api/tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'collisions', scope: 'report' }),
    });
    return ((await r.json()) as { token: string }).token;
  });
  const now = new Date().toISOString();
  const res = await page.request.put('/api/work/report', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      machine,
      version: 'app-0.4.0',
      tasks: [{ lastCommitAt: now, lastCommit: 'Work', changedFiles: 2, ahead: 1, ...task }],
    },
  });
  expect(res.status()).toBe(200);
  return { context, page };
}

test("two people's tasks on the same issue and file are each told, with whom and what", async ({ browser }) => {
  const river = await report(browser, 'river', 'river-pc', {
    name: 'hud-scale-904',
    branch: 'feat/hud-scale-904',
    paths: ['src/hud.rs', 'src/river-only.rs'],
  });
  const someone = await report(browser, 'someone', 'someone-desk', {
    name: 'hud-904',
    branch: 'fix/hud-904',
    paths: ['src/hud.rs', 'src/mine-only.rs'],
  });

  // Their machine: the task runs into river, on the issue and the one file both change, never river's other files.
  const page = someone.page;
  await page.goto('/machines');
  const row = page.locator('.row', { hasText: 'hud-904' });
  await expect(row).toContainText('Running into river', { timeout: 10_000 });
  await expect(row).toContainText('river (feat/hud-scale-904) is on #904 too, and changes src/hud.rs too');
  await expect(page.locator('main')).not.toContainText('river-only');

  // Their Today: an item to talk it over.
  await page.goto('/today');
  await expect(page.getByText('Talk it over').first()).toBeVisible();

  // And river's side says it the other way round; river's access doesn't show #904, so only the file.
  await river.page.goto('/machines');
  await expect(river.page.locator('.row', { hasText: 'hud-scale-904' })).toContainText(
    'someone (fix/hud-904) changes src/hud.rs too',
    { timeout: 10_000 },
  );
  await expect(river.page.locator('main')).not.toContainText('mine-only');
  // Theirs alone: not on someone's person page as river reads it, nor in a planner's View as.
  const page2 = await river.page.request.get('/api/people/someone');
  expect(page2.status()).toBe(200);
  expect(await page2.text()).not.toContain('src/hud.rs');
  const planner = await browser.newContext();
  const asPage = await planner.newPage();
  await asPage.goto('/auth/login');
  const viewAs = await asPage.request.get('/api/plan/as/someone/widgets/today');
  expect(viewAs.status()).toBe(200);
  expect(await viewAs.text()).not.toContain('src/hud.rs');
  await planner.close();
  await river.context.close();
  await someone.context.close();
});
