// Priorities: a planner sets the Focus (a label and a milestone, Focus only
// tried in the preview), puts the reviews first and gives two people Areas
// sharing a label; Today says so, with each row's reason.

import { expect, type Page, test } from '@playwright/test';

/** Today's line on how it is ordered. */
const order = (page: Page) => page.locator('.today-order');

test('a planner sets the Focus, reviews first and the Areas, and Today follows them', async ({ page }) => {
  await page.goto('/auth/login?next=/today');
  await expect(page.locator('.live')).toHaveText('Live');
  await expect(order(page)).toContainText('Priority, then time waiting');

  await page.getByRole('link', { name: 'Priorities: how Today is ordered' }).click();
  const pane = page.getByRole('region', { name: 'Priorities' });
  await expect(pane.locator('.focus-now')).toContainText('No Focus');
  await pane.getByRole('button', { name: 'Set a Focus' }).click();
  await pane.getByLabel('A label').fill('bug');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByLabel('Kind').selectOption({ label: 'Milestone' });
  await pane.getByLabel('A milestone').selectOption({ label: '1.0 Release' });
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByLabel('Kind').selectOption({ label: 'Label' });
  await pane.getByLabel('A label').fill('render');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  // Three at most.
  await expect(pane.getByText('3 at most: remove one to add another.')).toBeVisible();
  await pane.getByRole('button', { name: 'Move render up' }).click();
  await pane.getByRole('button', { name: 'Remove bug' }).click();
  await expect(pane.locator('.label-edit li')).toHaveText([/^1Label\s*render/, /^2Milestone\s*1\.0 Release/]);
  await expect(pane.locator('.preview')).toContainText('board issues in Todo, epics left out');
  // Focus only: the rest is counted; Focus first again, it only orders.
  await pane.getByText('Focus only: only what it names shows').click();
  await expect(pane.locator('.preview')).toContainText('left out by Focus only');
  await pane.getByText('Focus first: it comes first').click();
  await expect(pane.locator('.preview')).not.toContainText('left out by Focus only');
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(pane.getByRole('list', { name: 'The Focus' }).locator('li')).toHaveText(['render', '1.0 Release']);
  await expect(pane.locator('.focus-now')).toContainText('Focus first');
  await expect(pane.locator('.history')).toContainText(
    /tester set the Focus: render, 1\.0 Release until \d{4}-\d\d-\d\d \d\d:\d\d UTC \(Focus first\)/,
  );

  // Saved as it changes: ticked once the page holds it.
  await pane.getByLabel(/^Reviews before new work/).click();
  await expect(pane.getByLabel(/^Reviews before new work/)).toBeChecked();
  await expect(pane.locator('.history')).toContainText('tester put the reviews before new work');

  // Areas under People: two people may share a label, it is marked.
  await pane.getByRole('button', { name: 'Give tester areas' }).click();
  await pane.getByLabel('Add a label').fill('ui');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(pane.locator('.people > li', { hasText: 'tester' }).locator('.own-labels')).toContainText('ui');
  await expect(pane.locator('.history')).toContainText('tester set their areas: ui');
  await pane.getByRole('button', { name: 'Give someone areas' }).click();
  await pane.getByLabel('Add a label').fill('UI');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(pane.locator('.label-edit li', { hasText: 'UI' })).toContainText("tester's too");
  await pane.getByRole('button', { name: 'Save' }).click();
  const row = (login: string) =>
    pane.locator('.people > li').filter({ has: page.locator('.person', { hasText: login }) });
  await expect(row('someone').locator('.own-labels')).toContainText("UI (tester's too)");
  await expect(row('tester').locator('.own-labels')).toContainText("ui (someone's too)");

  // Today follows: the Focus, then their areas; the PRs to review up next first, the urgent issue by its Priority.
  await page.goto('/today');
  await expect(order(page)).toContainText('the Focus (render, 1.0 Release), your areas');
  const next = page.locator('section.stage', {
    has: page.getByRole('heading', { name: 'Up next', exact: true }),
  });
  await expect(next.locator('.row', { hasText: '#45' })).toContainText('PR review');
  await expect(next.locator('.row', { hasText: 'Fog in busy regions' })).toContainText('Urgent');
});
