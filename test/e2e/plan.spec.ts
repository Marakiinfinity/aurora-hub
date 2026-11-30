// The planners' Control room (web/src/ControlRoom.tsx): their home, the
// project's items, Triage, the steering pages, each person's load.

import { expect, test } from '@playwright/test';

test("a planner's home is the Control room: the project's items, Triage, steering and the team's load", async ({
  page,
}) => {
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.getByRole('heading', { name: 'Control room', level: 2 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Flow' }).locator('.tile')).toHaveCount(4);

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

  // Each person's load, from their own Today.
  const load = page.getByRole('table');
  await expect(load.getByRole('rowheader', { name: /tester/ })).toBeVisible();
  await expect(load.getByRole('rowheader', { name: /qa-ann/ })).toBeVisible();

  // Steering: the Priorities page opens from here.
  await page
    .locator('section', { has: page.getByRole('heading', { name: 'Steering' }) })
    .getByRole('link', { name: /^Priorities/ })
    .click();
  await expect(page).toHaveURL(/\/plan\/priorities$/);
  await expect(page.getByRole('region', { name: 'Priorities' })).toBeVisible();
});

test('the Control room is for the planners', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/plan');
  await expect(page.getByText('The Control room is for the planners.')).toBeVisible();
});

test('a dev reads Priorities on its page, and Access is not theirs', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/today');
  await page.getByRole('link', { name: 'Priorities', exact: true }).click();
  await expect(page).toHaveURL(/\/plan\/priorities$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Priorities');
  const pane = page.getByRole('region', { name: 'Priorities' });
  await expect(pane.getByText('Team focus', { exact: false }).first()).toBeVisible();
  // Read only: no profile to make.
  await expect(pane.getByRole('button', { name: 'New profile' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Access: who sees what' })).toHaveCount(0);
  await page.goto('/plan/access');
  await expect(page.getByRole('region', { name: 'Access' })).toContainText('planner');
});
