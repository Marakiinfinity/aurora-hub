// Priorities: a planner makes a profile (labels, PR review, a limit tried
// in the preview), sets it as the team focus, and Today says so, with each
// row's reason.

import { expect, type Locator, type Page, test } from '@playwright/test';

/** Today's line on how it is ordered. */
const order = (page: Page) => page.locator('.today-order');

test('a planner makes a profile, sets the team focus, and Today follows it', async ({ page }) => {
  await page.goto('/auth/login?next=/today');
  await expect(page.locator('.live')).toHaveText('Live');
  await expect(order(page)).toContainText('Priority, then time waiting');

  await page.getByRole('link', { name: 'Priorities: how Today is ordered' }).click();
  const pane = page.getByRole('region', { name: 'Priorities' });
  await pane.getByRole('button', { name: 'New profile' }).click();
  await pane.getByLabel('Profile name').fill('1.0 push');
  await pane.getByLabel('What it is for').fill('Bugs first');
  await pane.getByLabel('Add a label').fill('bug');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByLabel('Add a label').fill('render');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.locator('.label-edit li', { hasText: 'render' }).getByRole('button', { name: 'Move render up' }).click();
  await expect(pane.locator('.label-edit li').first()).toContainText('render');
  await expect(pane.locator('.preview')).toContainText('board issues in Todo, epics left out');
  // The PRs ready for a review, as an entry of their own, once.
  await pane.getByRole('button', { name: 'PR review', exact: true }).click();
  await expect(pane.locator('.label-edit li').nth(2)).toContainText('PR review');
  await expect(pane.getByRole('button', { name: 'PR review', exact: true })).toBeDisabled();
  // A limit: only what matches it shows, the rest is counted; unticked, it only orders again.
  await pane.getByLabel('render is a limit').check();
  await expect(pane.locator('.preview')).toContainText('left out by the limits');
  await pane.getByLabel('render is a limit').uncheck();
  await expect(pane.locator('.preview')).not.toContainText('left out by the limits');
  await pane.getByRole('button', { name: 'Save' }).click();

  await expect(pane.locator('.profiles > li', { hasText: '1.0 push' }).locator('.label-order li')).toHaveText([
    'render',
    'bug',
    'PR review',
  ]);
  await pane.getByLabel('Team focus').selectOption({ label: '1.0 push' });
  await expect(pane.locator('.history')).toContainText('tester set the team focus to "1.0 push"');
  await expect(pane.locator('.profiles > li', { hasText: '1.0 push' })).toContainText('team focus');

  // A planner sets each person's own labels under People: they come before the team focus.
  await pane.getByRole('button', { name: "Set tester's own labels" }).click();
  await pane.getByLabel('Add a label').fill('ui');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(pane.getByLabel("tester's profile").locator('option:checked')).toHaveText('Their own labels');
  await expect(pane.locator('.people li', { hasText: 'tester' }).locator('.own-labels')).toContainText('ui');
  await expect(pane.locator('.history')).toContainText('tester set their own labels: ui');
  // Your profile shows them, read-only.
  await expect(pane.locator('.own-labels').first()).toContainText('Your own labels:');

  // Someone else's own labels can't take tester's: the editor says whose, and won't save.
  await pane.getByRole('button', { name: "Set someone's own labels" }).click();
  await pane.getByLabel('Add a label').fill('UI');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(pane.locator('.label-edit li', { hasText: 'UI' })).toContainText("tester's");
  await expect(pane.locator('.editor')).toContainText("UI is tester's: two people's own labels don't share a label.");
  // In the danger tone, not the grey of an ordinary hint.
  const color = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color);
  expect(await color(pane.locator('.editor .hint.tone-danger'))).not.toBe(
    await color(pane.locator('.people').locator('xpath=preceding-sibling::p[1]')),
  );
  await expect(pane.getByRole('button', { name: 'Save' })).toBeDisabled();
  await pane.getByRole('button', { name: 'Remove UI' }).click();
  await pane.getByLabel('Add a label').fill('audio');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(pane.locator('.people li', { hasText: 'someone' }).locator('.own-labels')).toContainText('audio');
  // A page now: back to Today, which follows it.
  await page.goto('/today');

  await expect(order(page)).toContainText('your own labels, 1.0 push (team)');
  // On Today, the PRs to review up next say the review entry placed them; the urgent issue its Priority.
  await page.goto('/today');
  const next = page.locator('section.stage', {
    has: page.getByRole('heading', { name: 'Up next', exact: true }),
  });
  await expect(next.locator('.row', { hasText: '#45' })).toContainText('PR review');
  await expect(next.locator('.row', { hasText: 'Fog in busy regions' })).toContainText('Urgent');
});
