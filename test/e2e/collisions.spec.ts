// Collisions (src/widgets/collisions.ts): two people's tasks on the same
// issue and the same file, from their PCs' reports, each told on My machines
// and in their Today, and to nobody else. Two devs (someone, river) on #932,
// which no other spec's tasks name; their tasks go at the end, whatever
// happens, so that the other specs (View as compares someone's home with
// their own) find them as before.

import { type Browser, expect, test } from '@playwright/test';

/** Signs `who` in, makes them a report token, and sends their PC's report; `done` takes its tasks away. */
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
  const send = (tasks: object[]) =>
    page.request.put('/api/work/report', {
      headers: { authorization: `Bearer ${token}` },
      data: { machine, version: 'app-0.4.0', tasks },
    });
  const now = new Date().toISOString();
  expect((await send([{ lastCommitAt: now, lastCommit: 'Work', changedFiles: 2, ahead: 1, ...task }])).status()).toBe(
    200,
  );
  const done = async () => {
    await send([]);
    await context.close();
  };
  return { page, done };
}

test("two people's tasks on the same issue and file are each told, with whom and what, to them alone", async ({
  browser,
}) => {
  const river = await report(browser, 'river', 'river-pc', {
    name: 'hud-scale-932',
    branch: 'feat/hud-scale-932',
    paths: ['src/hud.rs', 'src/river-only.rs'],
  });
  const someone = await report(browser, 'someone', 'someone-desk', {
    name: 'hud-932',
    branch: 'fix/hud-932',
    paths: ['src/hud.rs', 'src/mine-only.rs'],
  });
  try {
    // Their machine: the task runs into river, on the issue and the one file both change, never river's other files.
    const page = someone.page;
    await page.goto('/machines');
    const row = page.locator('.row', { hasText: 'hud-932' });
    await expect(row).toContainText('Running into river', { timeout: 10_000 });
    await expect(row).toContainText('river (feat/hud-scale-932) is on #932 too, and changes src/hud.rs too');
    await expect(page.locator('main')).not.toContainText('river-only');

    // Their Today: an item to talk it over; seen, it moves to In flight until it grows.
    await page.goto('/today');
    const item = page.locator('.row', { hasText: 'Talk it over' }).filter({ hasText: 'fix/hud-932' });
    await expect(item).toContainText('Talk it over');
    // Seen, but grown again before Today says so (the server answers, the item stays): the button
    // works again, never dead until a reload. The server is left out: it would move the item.
    const seenIt = item.getByRole('button', { name: 'Seen it' });
    let answer = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/work/collisions/seen', async (route) => {
      await answered;
      await route.fulfill({ status: 204 });
    });
    await seenIt.click();
    await expect(seenIt).toBeDisabled();
    answer();
    await expect(seenIt).toBeEnabled();
    await page.unroute('**/api/work/collisions/seen');
    await seenIt.click();
    // Gone from Act now; In flight (folded) holds it, marked seen.
    await expect(item).toHaveCount(0, { timeout: 10_000 });
    const today = (await (await page.request.get('/api/widgets/today')).json()) as {
      groups: { items: { reason: string; stage: string; flags: { seen?: boolean } }[] }[];
    };
    expect(
      today.groups
        .flatMap((g) => g.items)
        .filter((i) => i.reason === 'collision')
        .map((i) => [i.stage, !!i.flags.seen]),
    ).toEqual([['flight', true]]);

    // River's side says it the other way round (river's access may not show #932: the file at least).
    await river.page.goto('/machines');
    await expect(river.page.locator('.row', { hasText: 'hud-scale-932' })).toContainText('someone (fix/hud-932)', {
      timeout: 10_000,
    });
    await expect(river.page.locator('.row', { hasText: 'hud-scale-932' })).toContainText('changes src/hud.rs too');
    await expect(river.page.locator('main')).not.toContainText('mine-only');

    // Theirs alone: not on someone's person page as river reads it, nor in a planner's View as.
    const person = await river.page.request.get('/api/people/someone');
    expect(person.status()).toBe(200);
    expect(await person.text()).not.toContain('src/hud.rs');
    const planner = await browser.newContext();
    const asPage = await planner.newPage();
    await asPage.goto('/auth/login');
    const viewAs = await asPage.request.get('/api/plan/as/someone/widgets/today');
    expect(viewAs.status()).toBe(200);
    expect(await viewAs.text()).not.toContain('src/hud.rs');
    await planner.close();
  } finally {
    await river.done();
    await someone.done();
  }
});
