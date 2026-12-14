// The role selector (web/src/roleView.ts): a planner who is a dev too picks
// the role the views show, or All; the sidebar, the homes and Today follow,
// each button counting its role's Act now. The tester is a dev and a planner.

import { expect, test } from '@playwright/test';

test('a dev planner shows one role at a time, and All again', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/plan$/);
  const roles = page.getByRole('group', { name: 'Show the views of' });
  const nav = page.getByRole('navigation', { name: 'Pages' });
  const pick = (name: string) => roles.getByRole('button', { name: new RegExp(`^${name}\\b`) });

  // All by default: every role's pages, as before.
  await expect(roles.getByRole('button')).toHaveText([/^Planner/, /^Dev/, /^All/]);
  await expect(pick('All')).toHaveAttribute('aria-pressed', 'true');
  await expect(nav.getByRole('link', { name: 'Control room' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'My machines' })).toBeVisible();

  // Dev: the Control room isn't a dev's page, so its home, Today, opens; no planner's pages.
  await pick('Dev').click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(pick('Dev')).toHaveAttribute('aria-pressed', 'true');
  for (const name of ['Control room', 'QA', 'Offers'])
    await expect(nav.getByRole('link', { name, exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Access/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /^Priorities/ })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'My machines' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'My PRs' })).toBeVisible();
  // Kept in this browser.
  await page.reload();
  await expect(pick('Dev')).toHaveAttribute('aria-pressed', 'true');

  // Planner: Today is a planner's page too, so it stays, with the planner's items alone.
  await pick('Planner').click();
  await expect(page).toHaveURL(/\/today$/);
  await expect(nav.getByRole('link', { name: 'Control room' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'My machines' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'My PRs' })).toHaveCount(0);
  // Today's count on its entry is the planner's, as on the Planner button.
  const planner = (await pick('Planner').textContent())?.match(/\d+/)?.[0] ?? '';
  await expect(nav.getByRole('link', { name: /^Today/ })).toContainText(planner);
  // The logo leads to the planner's home.
  await page.getByRole('link', { name: 'Aurora Hub' }).first().click();
  await expect(page).toHaveURL(/\/plan$/);

  // All: everything together again.
  await pick('All').click();
  await expect(nav.getByRole('link', { name: 'My machines' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Control room' })).toBeVisible();
});

test('search picks a role too, for the rail where the buttons are out of sight', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto('/auth/login?next=/board');
  await expect(page.locator('.live').first()).toHaveAttribute('data-socket', 'live');
  await page.keyboard.press('Control+k');
  const box = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox');
  await box.fill('show the dev view');
  await expect(page.getByRole('option').first()).toContainText('Show the Dev view');
  await box.press('Enter');
  // The Board is a dev's page too: it stays, and the rail loses the planner's pages.
  await expect(page).toHaveURL(/\/board$/);
  await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Control room' })).toHaveCount(
    0,
  );
});
