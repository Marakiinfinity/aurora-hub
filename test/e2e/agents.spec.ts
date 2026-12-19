// The Agents page (/agents, src/work/lanes.ts): a lane per PC, its Claude
// sessions over the span, from the fixture's day of spans (fixtures.ts
// seedLanes). The team's for a dev or planner; a contributor's own.

import { expect, test } from '@playwright/test';

test("a dev planner sees the team's PCs, each lane with its states, and widens the span", async ({ page }) => {
  await page.goto('/auth/login');
  await page.goto('/agents');
  const lanes = page.locator('.lanes');
  await expect(page.locator('.agents-lead')).toContainText("The team's PCs");
  for (const pc of ['tester-desk', 'tester-laptop', 'someone-desk'])
    await expect(lanes.locator('.lane-machine', { hasText: pc })).toBeVisible();
  // The desk worked and waited on avatar-gaze; its stretches tell where.
  const desk = lanes.locator('.lane-row', { hasText: 'tester-desk' });
  await expect(desk.locator('.lane-working').first()).toHaveAttribute(
    'title',
    /avatar-gaze \(feat\/avatar-gaze\): working/,
  );
  await expect(desk.locator('.lane-waiting')).toHaveCount(3);
  await expect(desk.locator('.lane-total')).toContainText('working');
  // The sidebar offers it under Team.
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Agents', exact: true })).toBeVisible();

  await page.getByText('7 days', { exact: true }).click();
  await expect(page.locator('.agents-lead')).toContainText('over the last 7 days');
});

test('a contributor sees only their own PCs: none here', async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: 'visitor', url: 'http://localhost:18087' }]);
  const page = await context.newPage();
  await page.goto('/auth/login');
  await page.goto('/agents');
  await expect(page.locator('.empty')).toContainText('None of your PCs reported over the last 24 hours');
  await expect(page.locator('.agents-page')).not.toContainText('tester-desk');
  const lanes = await (await page.request.get('/api/agents/lanes?days=14')).json();
  expect(lanes).toMatchObject({ team: false, people: [] });
  await context.close();
});

test("a planner forgets someone's offline PC from its lane", async ({ page }) => {
  // The tester is a planner; someone's attic PC went silent yesterday (fixtures.ts seedOfflinePc):
  // back if an earlier run forgot it.
  expect((await page.request.post('/e2e/offline-pc', { data: { machine: 'someone-attic' } })).status()).toBe(204);
  await page.goto('/auth/login');
  await page.goto('/agents');
  await page.getByText('7 days', { exact: true }).click();
  const lanes = page.locator('.lanes');
  await lanes.getByRole('button', { name: "Forget: someone's someone-attic" }).click();
  const ask = lanes.getByRole('alert');
  await expect(ask).toContainText("Forget someone's someone-attic?");
  await ask.getByRole('button', { name: 'Forget', exact: true }).click();
  await expect(lanes.locator('.lane-machine', { hasText: 'someone-attic' })).toHaveCount(0);
});

test("a dev is offered no Forget on someone else's PC, and can't forget one", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: 'river', url: 'http://localhost:18087' }]);
  const page = await context.newPage();
  await page.goto('/auth/login');
  await page.goto('/agents');
  await page.getByText('14 days', { exact: true }).click();
  await expect(page.locator('.agents-lead')).toContainText('over the last 14 days');
  await expect(page.locator('.lane-forget')).toHaveCount(0);
  const res = await page.request.post('/api/work/machines/forget', {
    headers: { origin: 'http://localhost:18087' },
    data: { machine: 'tester-laptop', login: 'tester' },
  });
  expect(res.status()).toBe(403);
  await context.close();
});
