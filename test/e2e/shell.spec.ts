// The shell (web/src/Sidebar.tsx, web/src/nav.ts): the sidebar's pages, a
// page per card, the icon rail and the phone's tab bar, and the old
// addresses still opening what they did.

import { expect, test } from '@playwright/test';

test('the sidebar leads to a page per card, and marks where you are', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/auth/login?next=/today');
  const nav = page.getByRole('navigation', { name: 'Pages' });
  await expect(nav.getByRole('heading')).toHaveText(['Me', 'Team', 'Project']);

  await nav.getByRole('link', { name: 'Board', exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(nav.getByRole('link', { name: 'Board', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Board');
  await expect(page).toHaveTitle(/Board · Aurora Hub/);
  await expect(page.locator('main section.card h2')).toHaveText(['Board']);

  // Builds: main's CI and the merge queue together.
  await nav.getByRole('link', { name: 'Builds', exact: true }).click();
  await expect(page.locator('main section.card h2')).toHaveText(['Build health', 'Merge queue']);

  // Every old address still opens its page.
  for (const [path, heading] of [
    ['/', 'Dashboard'],
    ['/ship', 'Ship'],
    ['/today', 'Today'],
    ['/qa', 'QA'],
  ]) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(heading as string);
  }
});

test('under 1200 px the sidebar is a rail of icons, each still named', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto('/auth/login?next=/today');
  const board = page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Board', exact: true });
  await expect(board).toBeVisible();
  const box = await board.boundingBox();
  expect(box?.width).toBeLessThan(60);
  await expect(board.locator('.nav-label')).toHaveCSS('position', 'absolute');
});

test('on a phone, a tab bar: a home, two pages, search and the menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/auth/login?next=/today');
  await expect(page.getByRole('navigation', { name: 'Pages' })).toBeHidden();
  const tabs = page.getByRole('navigation', { name: 'Tabs' });
  await expect(tabs.getByRole('link')).toHaveText([/^Today/, 'Board', 'Ship']);
  await expect(tabs.getByRole('link', { name: /^Today/ })).toHaveAttribute('aria-current', 'page');

  await tabs.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The menu: every page, and a pick closes it.
  await tabs.getByRole('button', { name: 'Menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await menu.getByRole('link', { name: 'Crashes' }).click();
  await expect(page).toHaveURL(/\/crashes$/);
  await expect(menu).toBeHidden();
  await expect(page.locator('main section.card h2')).toHaveText(['Crashes']);
});
