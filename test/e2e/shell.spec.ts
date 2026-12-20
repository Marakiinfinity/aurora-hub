// The shell (web/src/Sidebar.tsx, web/src/nav.ts): the sidebar's pages, a
// page per card, the icon rail and the phone's tab bar, and the old
// addresses still opening what they did.

import { expect, test } from '@playwright/test';

test('the sidebar leads to a page per card, and marks where you are', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/auth/login?next=/today');
  const nav = page.getByRole('navigation', { name: 'Pages' });
  for (const zone of ['Me', 'Team', 'Project']) await expect(nav.getByRole('list', { name: zone })).toBeVisible();

  await nav.getByRole('link', { name: 'Board', exact: true }).click();
  await expect(page).toHaveURL(/\/board$/);
  await expect(nav.getByRole('link', { name: 'Board', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Board');
  await expect(page).toHaveTitle(/Board · Aurora Hub/);
  // Alone on its page: a region named Board, no heading repeating the bar's.
  await expect(page.getByRole('region', { name: 'Board', exact: true })).toBeVisible();
  await expect(page.locator('main section.card h2')).toHaveCount(0);
  // The board's rows aren't PR rows: its own filter, not the PRs'.
  await expect(page.getByRole('region', { name: 'Filter the PRs' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Filter the board' })).toBeVisible();

  // Builds: main's CI and the merge queue together.
  await nav.getByRole('link', { name: 'Builds', exact: true }).click();
  await expect(page.locator('main section.card h2')).toHaveText(['Build health', 'Merge queue']);
  await expect(page.getByRole('region', { name: 'Filter the PRs' })).toBeVisible();

  // Every old address still opens its page.
  for (const [path, heading] of [
    // `/`: their roles' home, the Control room for a planner (homes.spec.ts has the others).
    ['/', 'Control room'],
    // Ship is retired: its address opens Pull requests.
    ['/ship', 'Pull requests'],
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
  // Its name beside it under the pointer and on keyboard focus, not only in a slow tooltip.
  await board.hover();
  const tip = page.locator('.rail-tip');
  await expect(tip).toHaveText('Board');
  // On the top layer, over the page: the sticky sidebar's own z-index would leave it under the page.
  expect(await tip.evaluate((el) => el.matches(':popover-open'))).toBe(true);
});

test('a short window keeps Settings in sight, and a skip link leads past the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await page.goto('/auth/login?next=/today');
  // The pages scroll between the roles and the foot: the foot never falls below the fold.
  await expect(page.getByRole('button', { name: 'Settings' })).toBeInViewport();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to the page' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#page')).toBeFocused();
});

test('on a phone, a tab bar: a home, two pages, search and the menu', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/auth/login?next=/today');
  await expect(page.getByRole('navigation', { name: 'Pages' })).toBeHidden();
  const tabs = page.getByRole('navigation', { name: 'Quick links' });
  // A planner's home first: the Control room.
  await expect(tabs.getByRole('link')).toHaveText(['Control', /^Today/, 'Board']);
  await expect(tabs.getByRole('link', { name: /^Today/ })).toHaveAttribute('aria-current', 'page');
  // The live dot stays in sight, in the header.
  await expect(page.locator('.bar-live')).toBeVisible();
  await expect(page.locator('.bar-live')).toHaveAttribute('data-socket', 'live');

  await tabs.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
  await page.keyboard.press('Escape');

  // The menu: every page; Escape closes it, and so does a pick.
  await tabs.getByRole('button', { name: 'Menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await tabs.getByRole('button', { name: 'Menu' }).click();
  await menu.getByRole('link', { name: 'Crashes' }).click();
  await expect(page).toHaveURL(/\/crashes$/);
  await expect(menu).toBeHidden();
  await expect(page.getByRole('region', { name: 'Crashes', exact: true })).toBeVisible();
});

test('Sign out ends the session and leads to the sign-in page', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/auth/login?next=/today');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  // The sidebar's button posts a form, as a browser does: the Hub took it as a 415 once.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/signin$/);
  await expect(page.getByRole('link', { name: 'Sign in with GitHub' })).toBeVisible();
  await page.goto('/today');
  await expect(page).toHaveURL(/\/signin\?next=%2Ftoday$/);
});

test('on the rail one button shows the role in view and opens the roles', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.goto('/auth/login?next=/today');
  const nav = page.getByRole('navigation', { name: 'Pages' });
  const roles = page.getByRole('button', { name: /^The views of All/ });
  await expect(roles).toHaveText(/^All/);
  await roles.click();
  const menu = page.getByRole('menu', { name: 'Show the views of' });
  await expect(menu.getByRole('menuitemradio')).toHaveText([/^Planner/, /^Dev/, /^All/]);
  await menu.getByRole('menuitemradio', { name: /^Dev/ }).click();
  // The rail narrows to the dev's pages, and the button says so.
  await expect(page.getByRole('button', { name: /^The views of Dev/ })).toHaveText(/^D/);
  await expect(nav.getByRole('link', { name: 'Control room', exact: true })).toHaveCount(0);
  // The tab's count is the role in view's, as the sidebar's is. Both are read together until they agree:
  // the count can move between two reads, and the title follows it a moment later.
  const count = nav.getByRole('link', { name: /^Today/ }).locator('.nav-count');
  await expect
    .poll(async () => {
      const n = (await count.count()) ? (await count.textContent())?.match(/\d+/)?.[0] : undefined;
      const title = await page.title();
      // On a mismatch, both values show in the failure.
      return title === (n ? `(${n}) Today · Aurora Hub` : 'Today · Aurora Hub')
        ? 'agree'
        : `"${title}", rail ${n ?? 'none'}`;
    }, "the title carries the rail's Today count")
    .toBe('agree');
  await page.getByRole('button', { name: /^The views of Dev/ }).click();
  await menu.getByRole('menuitemradio', { name: /^All/ }).click();
});

test("the phone's menu closes from its own button, and search offers what was last opened", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/auth/login?next=/today');
  const tabs = page.getByRole('navigation', { name: 'Quick links' });
  await tabs.getByRole('button', { name: 'Menu' }).click();
  const menu = page.getByRole('dialog', { name: 'Menu' });
  const close = menu.getByRole('button', { name: 'Close the menu' });
  await expect(close).toBeFocused();
  await close.click();
  await expect(menu).toBeHidden();

  // An empty box: your pages; then what you opened from it, first.
  await tabs.getByRole('button', { name: 'Search' }).click();
  const box = page.getByRole('dialog', { name: 'Search' });
  await expect(box.getByRole('group', { name: 'Your pages' })).toBeVisible();
  await box.getByRole('combobox').fill('board');
  await box
    .getByRole('option', { name: /^Board/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/board$/);
  await tabs.getByRole('button', { name: 'Search' }).click();
  await expect(box.getByRole('group', { name: 'Recent' }).getByRole('option')).toHaveText([/Board/]);
});

test('Settings closed with Escape opens again at the next click', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto('/auth/login?next=/today');
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  for (let i = 0; i < 2; i++) {
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});
