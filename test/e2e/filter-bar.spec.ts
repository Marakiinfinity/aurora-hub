// One filter bar for every list page (web/src/FilterBar.tsx): the view, the
// sort and the filter in the address, lanes by `lane:`, and saved views.

import { expect, test } from '@playwright/test';

test('Pull requests keeps its view, sort and filter in the address, and saves a view', async ({ page }) => {
  await page.goto('/auth/login?next=/pulls');
  const bar = page.getByRole('region', { name: 'Filter the PRs' });
  await expect(page.locator('.pulls .row').first()).toBeVisible();

  await bar.getByRole('button', { name: /^Stuck/ }).click();
  await page.getByLabel('Sort by').selectOption('since');
  await expect(page).toHaveURL(/\/pulls\?(view=stuck&sort=since|sort=since&view=stuck)$/);
  await page.reload();
  await expect(bar.getByRole('button', { name: /^Stuck/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Sort by')).toHaveValue('since');

  // Saved under a name, kept in this browser, given back by a click.
  await bar.getByRole('button', { name: 'Save this view' }).click();
  await bar.getByLabel("The saved view's name").fill('Stuck, oldest');
  await bar.getByRole('button', { name: 'Save', exact: true }).click();
  await bar.getByRole('button', { name: /^All/ }).click();
  await page.getByLabel('Sort by').selectOption('lane');
  await expect(page).toHaveURL(/\/pulls$/);
  await bar.getByRole('button', { name: 'Stuck, oldest', exact: true }).click();
  await expect(page).toHaveURL(/view=stuck/);
  await expect(page.getByLabel('Sort by')).toHaveValue('since');
  await expect(bar.getByRole('button', { name: 'Stuck, oldest', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await bar.getByRole('button', { name: 'Remove the saved view Stuck, oldest' }).click();
  await expect(bar.getByRole('button', { name: 'Stuck, oldest', exact: true })).toHaveCount(0);
});

test('lane: keeps the PRs of a lane', async ({ page }) => {
  await page.goto('/auth/login?next=/pulls');
  const bar = page.getByRole('region', { name: 'Filter the PRs' });
  await bar.getByRole('searchbox').fill('lane:review');
  await expect(page).toHaveURL(/f=lane%3Areview/);
  await expect(page.locator('.pulls-lane h2')).toHaveText([/^To review/]);
  await bar.getByRole('searchbox').fill('-lane:review');
  await expect(page.locator('.pulls-lane h2', { hasText: 'To review' })).toHaveCount(0);
});

test('a saved Board view brings back its list, a default one too', async ({ page }) => {
  await page.goto('/auth/login?next=/board');
  const bar = page.getByRole('region', { name: 'Filter the board' });
  const chip = (name: RegExp) => bar.getByRole('button', { name });
  await expect(chip(/^Triage\W*\d+$/)).toHaveAttribute('aria-pressed', 'true');
  await bar.getByRole('searchbox').fill('crash');
  await expect(page).toHaveURL(/\/board\?q=crash$/);
  await bar.getByRole('button', { name: 'Save this view' }).click();
  await bar.getByLabel("The saved view's name").fill('Triage crashes');
  await bar.getByLabel("The saved view's name").press('Enter');
  // The focus on the new chip.
  await expect(bar.getByRole('button', { name: 'Triage crashes', exact: true })).toBeFocused();

  // Another list, remembered in this browser; the saved view still means Triage.
  await chip(/^Todo\W*\d+$/).click();
  await expect(page).toHaveURL(/list=Todo/);
  await bar.getByRole('button', { name: 'Triage crashes', exact: true }).click();
  await expect(page).toHaveURL(/\/board\?q=crash$/);
  await expect(chip(/^Triage\W*\d+$/)).toHaveAttribute('aria-pressed', 'true');
  await expect(bar.getByRole('searchbox')).toHaveValue('crash');
});

test('a link to the page you are on keeps its view; Back gives the filter back', async ({ page }) => {
  await page.goto('/auth/login?next=/pulls?view=stuck');
  await expect(page).toHaveURL(/\/pulls\?view=stuck$/);
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Pull requests' }).click();
  await expect(page).toHaveURL(/\/pulls\?view=stuck$/);

  const field = page.getByRole('region', { name: 'Filter the PRs' }).getByRole('searchbox');
  await field.fill('lane:reviw');
  await expect(page.getByRole('region', { name: 'Filter the PRs' })).toContainText('lane:reviw: no such lane');
  await field.fill('author:someone');
  await expect(page).toHaveURL(/f=author%3Asomeone/);
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Board' }).click();
  await expect(page).toHaveURL(/\/board/);
  await page.goBack();
  await expect(page).toHaveURL(/f=author%3Asomeone/);
  await expect(field).toHaveValue('author:someone');
});
