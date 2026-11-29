// Priorities: a planner makes a profile (labels, PR review, a limit tried
// in the preview), sets it as the team focus, and My queue says so, with
// each row's reason.

import { expect, type Locator, type Page, test } from '@playwright/test';

const me = (page: Page) => page.locator('section.card', { has: page.locator('h2', { hasText: 'My queue' }) });

test('a planner makes a profile, sets the team focus, and My queue follows it', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
  await expect(me(page).locator('.focus')).toContainText('Ordered by Priority, then time waiting.');

  await page.getByRole('button', { name: 'Priorities: how My queue and Today are ordered' }).click();
  const dialog = page.getByRole('dialog', { name: 'Priorities' });
  await dialog.getByRole('button', { name: 'New profile' }).click();
  await dialog.getByLabel('Profile name').fill('1.0 push');
  await dialog.getByLabel('What it is for').fill('Bugs first');
  await dialog.getByLabel('Add a label').fill('bug');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog.getByLabel('Add a label').fill('render');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog.locator('.label-edit li', { hasText: 'render' }).getByRole('button', { name: 'Move render up' }).click();
  await expect(dialog.locator('.label-edit li').first()).toContainText('render');
  await expect(dialog.locator('.preview')).toContainText('board issues in Todo, epics left out');
  // The PRs ready for a review, as an entry of their own, once.
  await dialog.getByRole('button', { name: 'PR review', exact: true }).click();
  await expect(dialog.locator('.label-edit li').nth(2)).toContainText('PR review');
  await expect(dialog.getByRole('button', { name: 'PR review', exact: true })).toBeDisabled();
  // A limit: only what matches it shows, the rest is counted; unticked, it only orders again.
  await dialog.getByLabel('render is a limit').check();
  await expect(dialog.locator('.preview')).toContainText('left out by the limits');
  await dialog.getByLabel('render is a limit').uncheck();
  await expect(dialog.locator('.preview')).not.toContainText('left out by the limits');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog.locator('.profiles > li', { hasText: '1.0 push' }).locator('.label-order li')).toHaveText([
    'render',
    'bug',
    'PR review',
  ]);
  await dialog.getByLabel('Team focus').selectOption({ label: '1.0 push' });
  await expect(dialog.locator('.history')).toContainText('tester set the team focus to "1.0 push"');
  await expect(dialog.locator('.profiles > li', { hasText: '1.0 push' })).toContainText('team focus');

  // A planner sets each person's own labels under People: they come before the team focus.
  await dialog.getByRole('button', { name: "Set tester's own labels" }).click();
  await dialog.getByLabel('Add a label').fill('ui');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByLabel("tester's profile").locator('option:checked')).toHaveText('Their own labels');
  await expect(dialog.locator('.people li', { hasText: 'tester' }).locator('.own-labels')).toContainText('ui');
  await expect(dialog.locator('.history')).toContainText('tester set their own labels: ui');
  // Your profile shows them, read-only.
  await expect(dialog.locator('.own-labels').first()).toContainText('Your own labels:');

  // Someone else's own labels can't take tester's: the editor says whose, and won't save.
  await dialog.getByRole('button', { name: "Set someone's own labels" }).click();
  await dialog.getByLabel('Add a label').fill('UI');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.locator('.label-edit li', { hasText: 'UI' })).toContainText("tester's");
  await expect(dialog.locator('.editor')).toContainText("UI is tester's: two people's own labels don't share a label.");
  // In the danger tone, not the grey of an ordinary hint.
  const color = (l: Locator) => l.evaluate((e) => getComputedStyle(e).color);
  expect(await color(dialog.locator('.editor .hint.tone-danger'))).not.toBe(
    await color(dialog.locator('.people').locator('xpath=preceding-sibling::p[1]')),
  );
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Remove UI' }).click();
  await dialog.getByLabel('Add a label').fill('audio');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.locator('.people li', { hasText: 'someone' }).locator('.own-labels')).toContainText('audio');
  await page.keyboard.press('Escape');

  await expect(me(page).locator('.focus')).toContainText('your own labels, 1.0 push (team)');
  // On Today, the PRs to review up next say the review entry placed them; the urgent issue its Priority.
  await page.goto('/today');
  const next = page.locator('section.page-section', {
    has: page.getByRole('heading', { name: 'Up next', exact: true }),
  });
  await expect(next.locator('.today-item', { hasText: '#45' })).toContainText('PR review');
  await expect(next.locator('.today-item', { hasText: 'Fog in busy regions' })).toContainText('Urgent');
});
