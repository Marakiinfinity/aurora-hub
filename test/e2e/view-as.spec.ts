// A planner's View as (/plan/as/<login>): each person's home as they see it
// themselves, read only.

import { type Browser, expect, type Page, test } from '@playwright/test';

/** What a home shows: its rows' titles, in order, and its headings. */
async function home(page: Page) {
  const main = page.locator('main').last();
  await expect(main.locator('.row-title, h2, h3').first()).toBeVisible();
  return {
    headings: await main.locator('h2, h3').allInnerTexts(),
    rows: await main.locator('.row-title').allInnerTexts(),
  };
}

async function own(browser: Browser, login: string) {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: login, url: 'http://localhost:18087' }]);
  const page = await context.newPage();
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
  return { page, close: () => context.close() };
}

// qa-ann stays signed out for access.spec; qa-ben is the QA here. tester, a planner, views as each.
for (const login of ['someone', 'qa-ben', 'visitor', 'tester']) {
  test(`View as ${login} shows their own home, read only`, async ({ page, browser }) => {
    const them = await own(browser, login);
    await page.goto(`/auth/login?next=/plan/as/${login}`);
    await expect(page.getByRole('status').filter({ hasText: `Viewing as ${login}` })).toContainText('Read only');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(`View as ${login}`);
    // The same home: other specs change the shared data, so compare until both have the same snapshot.
    await expect(async () => {
      await them.page.reload();
      await page.reload();
      expect(await home(page)).toEqual(await home(them.page));
    }).toPass({ timeout: 15_000 });
    // Nothing to do as them.
    await expect(
      page
        .locator('main')
        .last()
        .getByRole('button', { name: /^(Claim|Release|Never mind|Offer)\b/ }),
    ).toHaveCount(0);
    await them.close();
  });
}

test('View as is the planners’, from the Control room', async ({ page, browser }) => {
  await page.goto('/auth/login');
  await page.getByLabel('View as').selectOption('someone');
  await expect(page).toHaveURL(/\/plan\/as\/someone$/);
  await page.getByRole('link', { name: 'Back to the Control room' }).click();
  await expect(page).toHaveURL(/\/plan$/);

  const dev = await own(browser, 'someone');
  await dev.page.goto('/plan/as/qa-ben');
  await expect(dev.page.getByText('View as is for the planners.')).toBeVisible();
  await dev.close();
});
