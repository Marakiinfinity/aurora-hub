// The keyboard (web/src/keys.tsx) and the search's actions (web/src/actions.tsx).

import { expect, test } from '@playwright/test';

test('j and k move along the rows, Enter opens the side panel, o GitHub', async ({ page, context }) => {
  // GitHub stays out of the test: the new tab, answered here, is enough.
  await context.route('https://github.com/**', (r) => r.fulfill({ status: 200, body: 'GitHub' }));
  await page.goto('/auth/login?next=/pulls');
  const rows = page.locator('main .row');
  await expect(rows.first()).toBeVisible();
  const title = (n: number) => rows.nth(n).locator('a.row-title');

  await page.keyboard.press('j');
  await expect(title(0)).toBeFocused();
  await page.keyboard.press('j');
  await expect(title(1)).toBeFocused();
  await page.keyboard.press('k');
  await expect(title(0)).toBeFocused();

  const github = page.waitForEvent('popup');
  await page.keyboard.press('o');
  expect((await github).url()).toMatch(/^https:\/\/github\.com\/.+\/pull\/\d+$/);

  await page.keyboard.press('Enter');
  const panel = page
    .getByRole('dialog')
    .filter({ has: page.locator('.pr-panel, header') })
    .first();
  await expect(panel).toBeVisible();
  // Over a window, the keys are its own.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('g then a letter goes to a page; ? lists the keys in Settings', async ({ page }) => {
  await page.goto('/auth/login?next=/pulse');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  await page.keyboard.press('g');
  await page.keyboard.press('b');
  await expect(page).toHaveURL(/\/board$/);
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/today$/);
  await page.keyboard.press('g');
  await page.keyboard.press('s');
  await expect(page).toHaveURL(/\/pulls$/);

  await page.keyboard.press('?');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByRole('heading', { name: 'Keyboard' })).toBeInViewport();
  await expect(settings.locator('.shortcut', { hasText: 'Go to the Board' })).toContainText('g b');
});

test('the search does things too: a theme, the keys', async ({ page }) => {
  await page.goto('/auth/login?next=/pulse');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  await page.keyboard.press('Control+k');
  const box = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox');
  await box.fill('light theme');
  await expect(page.getByRole('option').first()).toContainText('Light theme');
  await box.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  // Part of an action's name, then Enter: a search, not the action (`sign` doesn't sign out).
  await page.keyboard.press('Control+k');
  await box.fill('sign');
  await expect(page.getByRole('option', { name: /Sign out/ })).toBeVisible();
  await box.press('Enter');
  expect((await page.request.get('/api/me')).status()).toBe(200);
});

test('in a field a letter is a letter, and the letters can be turned off', async ({ page }) => {
  await page.goto('/auth/login?next=/board');
  const field = page.getByPlaceholder(/Search issues/);
  await field.click();
  await page.keyboard.type('jg');
  await page.keyboard.press('t');
  await expect(field).toHaveValue('jgt');
  await expect(page).toHaveURL(/\/board/);
  await expect(page.locator('main .row a.row-title:focus')).toHaveCount(0);

  // Off in Settings: j moves nothing, g t goes nowhere; Ctrl+K still searches.
  await page.locator('.bar h1').click();
  await page.keyboard.press('?');
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByLabel(/Single-letter keys/).uncheck();
  await page.keyboard.press('Escape');
  // On Pull requests, where j moves (the first test): now it doesn't.
  await page.goto('/pulls');
  await expect(page.locator('main .row').first()).toBeVisible();
  await page.keyboard.press('j');
  await expect(page.locator('main a.row-title:focus')).toHaveCount(0);
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/pulls/);
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
});
