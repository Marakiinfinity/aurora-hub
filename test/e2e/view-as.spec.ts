// A planner's View as (/plan/as/<login>): each person's home as they see it
// themselves, read only.

import { type Browser, expect, type Page, test } from '@playwright/test';

/**
 * What a home shows: all its text, once nothing is loading, the times masked
 * (the two pages are read a moment apart), and set aside: the change marks
 * (the planner's own visits) and the controls that write (`data-writes`),
 * both of which View as leaves out.
 */
async function home(page: Page) {
  const main = page.locator('main').last();
  await expect(main.locator('.row-title, h2, h3').first()).toBeVisible();
  await expect(main).not.toContainText('Loading…');
  const text = await main.evaluate((m: HTMLElement) => {
    const marks = [...m.querySelectorAll<HTMLElement>('.change-mark, [data-writes]')];
    for (const e of marks) e.style.display = 'none';
    // biome-ignore lint/performance/useDomNodeTextContent: the text as shown, hidden elements left out.
    const t = m.innerText;
    for (const e of marks) e.style.display = '';
    return t;
  });
  return text
    .replace(/\b\d+\s?(s|min|h|d|w|mo|y)\b|\bnow\b/g, '·')
    .replace(/\s+/g, ' ')
    .trim();
}

async function own(browser: Browser, login: string) {
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: login, url: 'http://localhost:18087' }]);
  const page = await context.newPage();
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  return { page, close: () => context.close() };
}

// qa-ann stays signed out for access.spec; qa-ben is the QA here. tester, a planner, views as each.
for (const login of ['someone', 'qa-ben', 'visitor', 'tester']) {
  test(`View as ${login} shows their own home, read only`, async ({ page, browser }) => {
    const them = await own(browser, login);
    await page.goto(`/auth/login?next=/plan/as/${login}`);
    await expect(page.getByRole('status').filter({ hasText: `Viewing as ${login}` })).toContainText('Read only');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('View as');
    await expect(page).toHaveTitle(new RegExp(`View as ${login} · Aurora Hub$`));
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
  await page.getByRole('button', { name: 'View', exact: true }).click();
  await expect(page).toHaveURL(/\/plan\/as\/someone$/);
  await page.getByRole('link', { name: 'Back to the Control room' }).click();
  await expect(page).toHaveURL(/\/plan$/);

  const dev = await own(browser, 'someone');
  await dev.page.goto('/plan/as/qa-ben');
  await expect(dev.page.getByText('View as is for the planners.')).toBeVisible();
  await dev.close();
});

test("View as someone who doesn't sign in: the way back and the picker, by name and roles", async ({ page }) => {
  await page.goto('/auth/login?next=/plan/as/nobody-here');
  await expect(page.getByText("nobody-here doesn't sign in to the Hub.")).toBeVisible();
  // The picker says each person's roles in words.
  await expect(page.getByLabel('View as').locator('option', { hasText: 'someone' })).toHaveText('someone · Dev');
  await page.getByRole('link', { name: 'Back to the Control room' }).click();
  await expect(page).toHaveURL(/\/plan$/);
});

test('a planner’s star stays under View as, to nudge the person viewed', async ({ page, browser }) => {
  await page.goto('/auth/login?next=/plan/as/someone');
  await expect(page.getByRole('status').filter({ hasText: 'Viewing as someone' })).toBeVisible();
  const main = page.locator('main').last();
  const star = main.getByRole('button', { name: /^Highlight #\d+$/ }).first();
  await expect(star).toBeVisible();
  const n = (await star.getAttribute('aria-label'))?.replace('Highlight #', '') ?? '';
  await star.click();
  // A new highlight starts on the person viewed: Some people, with them picked.
  const popup = page.getByRole('dialog', { name: `Highlight #${n}` });
  await expect(popup.getByRole('button', { name: 'Some people' })).toHaveAttribute('aria-pressed', 'true');
  await expect(popup.locator('.hp-person')).toHaveText([/someone\s*Dev/]);
  await expect(popup.getByRole('button', { name: /^Save/ })).toBeEnabled();
  // Taken off, they head the list of people to add.
  await popup.getByRole('button', { name: 'Remove someone' }).click();
  await popup.getByLabel('Add a person').click();
  await expect(
    page
      .getByRole('listbox', { name: `People who can see #${n}` })
      .getByRole('option')
      .first(),
  ).toContainText('someone');
  // Left unsaved (other specs count the highlights): Escape, as the open list covers Cancel.
  await popup.getByLabel('Add a person').press('Escape');
  await expect(popup).toHaveCount(0);

  // The person viewed gets no star on their own page.
  const them = await own(browser, 'someone');
  await expect(them.page.locator('main').last().locator('.row-title').first()).toBeVisible();
  await expect(them.page.getByRole('button', { name: /^(Highlight|Edit the highlight of) #/ })).toHaveCount(0);
  await them.close();
});
