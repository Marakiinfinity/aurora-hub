// Start work from the Hub (C3, src/work/starts.ts): while a PC's desktop app
// asks for requests, an issue that is yours shows Start on my PC; the PC gets
// the request, answers once it started, and the Hub says so.

import { type APIRequestContext, expect, test } from '@playwright/test';

const PC = 'e2e-start';

async function tokenOf(page: import('@playwright/test').Page) {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Create a report token' }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  await page.keyboard.press('Escape');
  return token;
}

/** The tray's ask: what waits for this PC (and the PC is offered from now on). */
async function next(request: APIRequestContext, token: string) {
  const res = await request.get(`/api/work/starts/next?machine=${PC}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { starts: { id: string; number: number; name: string; kind: string }[] }).starts;
}

test('an issue of yours starts on your PC, which answers once Claude started', async ({ page, request }) => {
  const token = await tokenOf(page);
  expect(await next(request, token)).toEqual([]);

  await page.goto('/today');
  const fog = page.locator('.row', { hasText: 'Fog in busy regions' }).first();
  const start = fog.getByRole('button', { name: `Start #901 on ${PC}` });
  await expect(start).toHaveText('Start on my PC');
  await fog.screenshot({ path: test.info().outputPath('today-start.png') });
  await start.click();
  await expect(fog).toContainText(`Asked ${PC}: confirm there`);
  await page.screenshot({ path: test.info().outputPath('today-asked.png'), fullPage: true });

  // The PC gets it: the task's name ends in the issue, a bug is a fix.
  const [order] = await next(request, token);
  expect(order).toMatchObject({ number: 901, name: 'fog-in-busy-regions-901', kind: 'fix' });
  const res = await request.put(`/api/work/starts/${order?.id}`, {
    headers: { authorization: `Bearer ${token}` },
    data: { machine: PC, state: 'started', agent: '7c5dcf5d' },
  });
  expect(res.status()).toBe(204);
  await expect(fog).toContainText(`Started on ${PC}`);

  // The issue panel says it too.
  await fog.locator('.row-title').click();
  const panel = page.getByRole('dialog', { name: 'Issue #901' });
  await expect(panel).toContainText(`Started on ${PC}`);
  await page.screenshot({ path: test.info().outputPath('panel-started.png'), fullPage: true });
});

test("an issue that isn't yours to take has no Start, and the Hub refuses one", async ({ page, request }) => {
  const token = await tokenOf(page);
  await next(request, token);
  // Assigned to someone else: never the tester's to take, whatever other tests highlight.
  await page.goto('/issue/940');
  const card = page.locator('.panel-content').first();
  await expect(card).toContainText('Spatial audio');
  await expect(card.getByRole('button', { name: /^Start #940/ })).toHaveCount(0);
  const res = await page.request.post('/api/work/starts', {
    headers: { origin: 'http://localhost:18087' },
    data: { number: 940, machine: PC },
  });
  expect(res.status()).toBe(404);
  expect(await res.json()).toEqual({ error: '#940 is not offered to you' });
  expect(await next(request, token)).toEqual([]);
});
