// The planners' Control room (web/src/ControlRoom.tsx): their home, the six
// cards, the project's items and their filters, Triage, the steering pages,
// the team's load by Devs, QA and Contributors.

import { expect, test } from '@playwright/test';

test("a planner's home is the Control room: the project's items, Triage, steering and the team's load", async ({
  page,
}) => {
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.locator('.plan-lead')).toContainText('need you');
  const cards = page.getByRole('region', { name: 'Flow' });
  await expect(cards.locator('.tile')).toHaveCount(7);
  // Waiting to ship, by the Releases page's rule: #60 and #61 merged since v0.9.0, their QA issues still to test.
  const ship = cards.getByRole('link', { name: /Waiting to ship/ });
  await expect(ship).toContainText('PRs merged since v0.9.0');
  await expect(ship).toContainText('still being tested 2');
  await expect(ship).toHaveAttribute('href', '/releases');
  // The closing queue (#183): no Pass from QA in the fixtures.
  const closing = cards.getByRole('link', { name: /To close/ });
  await expect(closing).toContainText('no Pass from QA waiting for a planner');
  await expect(closing).toHaveAttribute('href', '/plan/closing');

  // The project manager's items: Triage to sort, never a PR to decide or merge.
  const act = page.locator('section', { has: page.getByRole('heading', { name: 'Needs you' }) });
  await expect(act.locator('.row', { hasText: 'A crash to sort' })).toBeVisible();
  await expect(act).not.toContainText('Ready to merge');

  // Triage: GitHub to sort it, the Hub only reads.
  const triage = page.locator('section', { has: page.getByRole('heading', { name: 'Triage inbox' }) });
  const row = triage.locator('.row', { hasText: 'A crash to sort' });
  await expect(row.getByRole('link', { name: 'Assign or set Priority on GitHub' })).toHaveAttribute(
    'href',
    /github\.com\/.+\/issues\/\d+$/,
  );

  // Needs you's filters: QA has the issue in Waiting Review with no QA named, and not the crash to sort.
  await act.getByRole('button', { name: /^QA/ }).click();
  await expect(act.locator('.row', { hasText: 'Inventory search' })).toBeVisible();
  await expect(act.getByRole('link', { name: 'Name a QA on GitHub' }).first()).toHaveAttribute(
    'href',
    /github\.com\/.+\/issues\/\d+$/,
  );
  await expect(act).not.toContainText('A crash to sort');
  await act.getByRole('button', { name: /^All/ }).click();
  await expect(act.locator('.row', { hasText: 'A crash to sort' })).toBeVisible();

  // The team's load, by group: every QA listed, qa-ann's test counted once.
  const qa = page.getByRole('table', { name: /^QA/ });
  await expect(qa.getByRole('rowheader', { name: /qa-ann/ })).toBeVisible();
  await expect(page.getByRole('table', { name: /^Devs/ })).toBeVisible();

  // Steering: the Team page opens from here.
  await page
    .locator('section', { has: page.getByRole('heading', { name: 'Steering' }) })
    .getByRole('link', { name: /^Team/ })
    .click();
  await expect(page).toHaveURL(/\/plan\/team$/);
  await expect(page.getByRole('region', { name: 'Team' })).toBeVisible();
  // The old addresses lead to it, at their tab.
  await page.goto('/plan/access');
  await expect(page).toHaveURL(/\/plan\/team\/access$/);
  await expect(page.getByRole('link', { name: 'Access', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.goto('/plan/priorities');
  await expect(page).toHaveURL(/\/plan\/team$/);
});

test('the Control room is for the planners', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/plan');
  await expect(page.getByText('The Control room is for the planners.')).toBeVisible();
});

test("the Team page is the planners', not a dev's", async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/today');
  await expect(page.locator('.today-order')).toContainText('Priority, then');
  // No way in: not in the sidebar's foot, not by Today's order line.
  await expect(page.getByRole('link', { name: /^Team/ })).toHaveCount(0);
  await expect(page.locator('.today-order').getByRole('link')).toHaveCount(0);
  // And refused by address, the old ones too.
  for (const path of ['/plan/team', '/plan/team/access', '/plan/priorities', '/plan/access']) {
    await page.goto(path);
    await expect(page.getByRole('region', { name: 'Team' })).toContainText('The Team page is for the planners.');
  }
});

test('on a wide screen the Control room opens on its seven Flow tiles, above Needs you', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/auth/login?next=/plan');
  const flow = page.getByRole('region', { name: 'Flow' });
  await expect(flow.locator('.tile')).toHaveCount(7);
  const needsYou = page.getByRole('heading', { name: 'Needs you' });
  const [flowBox, needsBox] = [await flow.boundingBox(), await needsYou.boundingBox()];
  if (!flowBox || !needsBox) throw new Error('Flow or Needs you is not on the page');
  // Its bottom, not its top: side by side, Flow's top could sit a little higher too.
  expect(flowBox.y + flowBox.height).toBeLessThanOrEqual(needsBox.y);
});

test('under 1100 px the Control room opens on Needs you, its seven figures folded into one line', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/auth/login?next=/plan');
  const fold = page.locator('.plan-flow-fold');
  await expect(fold.locator('summary')).toContainText('to ship');
  await expect(fold.locator('.tile').first()).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Needs you' })).toBeInViewport();
  await fold.locator('summary').click();
  await expect(fold.locator('.tile')).toHaveCount(7);
  await expect(fold.locator('.tile').first()).toBeVisible();
});
