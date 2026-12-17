// Today: the signed-in person's work by stage, each item once, opening the PR;
// the next action on top, the later stages folded, and the side column.

import { expect, test } from '@playwright/test';

const group = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section.stage', { has: page.getByRole('heading', { name, exact: true }) });

test('Today lists your work by stage: reviews, tests, a planner’s items and your issues, by Priority', async ({
  page,
}) => {
  await page.goto('/auth/login?next=%2Ftoday');
  await expect(page).toHaveTitle(/^(\(\d+\) )?Today · Aurora Hub$/);
  const today = page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: /^Today/ });
  await expect(today).toHaveAttribute('aria-current', 'page');
  // The Act now count: on Today's link and leading the tab title, the same number as the page's.
  const count = (await page.locator('.today-lead').textContent())?.match(/(\d+) to act on/)?.[1];
  expect(count).toBeTruthy();
  await expect(today.locator('.nav-count')).toHaveText(`, ${count} to act on now`);
  await expect(page).toHaveTitle(`(${count}) Today · Aurora Hub`);
  await expect(group(page, 'Up next')).toContainText('#45');
  // tester is a planner in the fixtures, not a maintainer: the project's items, no PR to decide.
  const triage = group(page, 'Act now').locator('.row', { hasText: 'A crash to sort' });
  await expect(triage).toContainText('Triage it');
  await expect(triage).toContainText('Triage: no Priority, nobody assigned');
  await expect(group(page, 'Act now')).not.toContainText('decide');
  // In the planners' order, each item saying what placed it.
  // Its start: the planners may change the rest meanwhile (priorities.spec).
  await expect(page.locator('.today-order')).toContainText('Priority, then');
  const urgent = group(page, 'Up next').locator('.row', { hasText: 'Fog in busy regions' });
  await expect(urgent).toContainText('Start it');
  await expect(urgent.getByTitle('Board Priority')).toHaveText('Urgent');
  // Its column, the one detail the reason leaves out.
  await expect(urgent.locator('.row-detail')).toHaveText('Todo');
  // Each PR once.
  const numbers = await page.locator('.rows .row-number').allTextContents();
  expect(new Set(numbers).size).toBe(numbers.length);

  // Act now's first, on top: what to do, on what (which item: another spec may add a waiting
  // session meanwhile, and sessions come first), the rest of Act now under it.
  const next = page.getByRole('region', { name: 'Next action' });
  await expect(next.locator('.next-what')).not.toBeEmpty();
  await expect(next.locator('.next-on')).not.toBeEmpty();
  await expect(page.locator('.stage-head', { hasText: 'Act now' })).toContainText(/\d+ more/);
  // The later stages, a line each, opening on a click (#42 moves between them as the dashboard
  // spec reviews it: whichever comes first).
  const later = page.locator('details.later-stage').first();
  await expect(later.locator('summary')).toContainText(/#\d+/);
  await expect(later.locator('.row').first()).toBeHidden();
  await later.locator('summary').click();
  await expect(later.locator('.row').first()).toBeVisible();
  // Beside them: what you did today, your PRs through the pipeline, main.
  const side = page.getByRole('complementary', { name: 'Around your work' });
  await expect(side.getByRole('heading', { name: 'Done today' })).toBeVisible();
  await expect(side.locator('.my-pr', { hasText: '#42' })).toBeVisible();
  await expect(side.getByRole('heading', { name: 'My machines' })).toBeVisible();
  await expect(side.getByRole('heading', { name: 'main' })).toBeVisible();

  // As QA: the issue waiting for their test, not the one they have commented on since; tagged
  // with its hat, as they wear several.
  const toTest = group(page, 'Act now').locator('.row', { hasText: 'Weather presets' });
  await expect(toTest).toContainText('Test it');
  await expect(toTest).toContainText('QA');
  await expect(page.locator('.row', { hasText: 'Sky colours' })).toHaveCount(0);

  await group(page, 'Up next').locator('.row', { hasText: '#45' }).locator('.row-title').click();
  const prPanel = page.getByRole('dialog', { name: 'PR #45' });
  await expect(prPanel).toBeVisible();
  // The issue its description refers to, apart from the one it closes.
  await expect(prPanel.locator('dt', { hasText: 'Refs' }).locator('+ dd')).toContainText('#904 HUD scaling');
  // The issue it closes opens its own panel, which leads back to the PR.
  await prPanel.getByRole('link', { name: '#940' }).click();
  const closed = page.getByRole('dialog', { name: 'Issue #940' });
  await expect(closed).toContainText('Spatial audio');
  await expect(closed.getByRole('link', { name: /#45 / })).toBeVisible();
  await closed.getByRole('button', { name: 'Close' }).click();
  await prPanel.getByRole('button', { name: 'Close' }).click();

  // An issue's row opens its own side panel: its column, its people, the way to GitHub.
  await urgent.locator('.row-title').click();
  const issuePanel = page.getByRole('dialog', { name: 'Issue #901' });
  await expect(issuePanel).toContainText('Fog in busy regions');
  await expect(issuePanel.getByTitle('Board column')).toHaveText('Todo');
  await expect(issuePanel).toContainText('tester');
  await expect(issuePanel.getByRole('link', { name: 'GitHub' })).toHaveAttribute('href', /\/issues\/901$/);
});

test('an issue of yours waiting for its reporter waits on others, not in Up next', async ({ page }) => {
  await page.goto('/auth/login?next=%2Ftoday');
  await expect(group(page, 'Up next')).toContainText('#45');
  await expect(group(page, 'Up next').locator('.row', { hasText: '#938' })).toHaveCount(0);
  const waiting = page.locator('details.later-stage', { hasText: 'Waiting on others' });
  await waiting.locator('summary').click();
  const row = waiting.locator('.row', { hasText: 'Packet loss on a busy region' });
  await expect(row).toContainText('With the reporter');
  // The reason says the board's Status: not said twice.
  await expect(row.locator('.row-detail')).toHaveCount(0);
});

test("j reaches the next action first, and a Test it row's panel leads to the test", async ({ page }) => {
  await page.goto('/auth/login?next=/today');
  const next = page.getByRole('region', { name: /^Next action/ });
  await expect(next).toBeVisible();
  // The next action is the first stop of j, before Act now's rows.
  await page.locator('.bar h1').click();
  await page.keyboard.press('j');
  // Its button, or the card itself when its item has none (another spec may change which item leads).
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.next-action') != null)).toBe(true);

  // The tester is #928's QA: its panel offers the test page.
  await page
    .locator('.row', { hasText: 'Weather presets' })
    .first()
    .getByRole('link', { name: 'Weather presets' })
    .click();
  await expect(page.getByRole('link', { name: 'Start test' })).toHaveAttribute('href', '/qa/test/928');
});
