// What changed since your last visit: a mark on each PR that moved, a chip
// that lists them with the ones gone, and "Mark all seen". Kept per person in
// the browser. Other specs move PRs on the shared fixture server, so these
// assertions stay on #43, which none of them touches.

import { expect, type Page, test } from '@playwright/test';

const seenPr = { ci: 'Ok', review: 'Pending', queue: '', waiting: '', conflicting: false, draft: false, hidden: false };
const KEY = 'hub-seen:tester';

/** The last visit: #43's CI was green, and #999 was open then. */
async function plantLastVisit(page: Page) {
  await page.addInitScript(
    ({ key, seen }) => {
      if (!sessionStorage.getItem('planted')) {
        localStorage.setItem(key, JSON.stringify(seen));
        sessionStorage.setItem('planted', '1');
      }
    },
    {
      key: KEY,
      seen: { at: new Date(Date.now() - 3 * 3_600_000).toISOString(), prs: { '43': seenPr, '999': seenPr } },
    },
  );
}

const row43 = (page: Page) => page.locator('.pulls .row', { hasText: '#43' });
const mark43 = (page: Page) => row43(page).locator('.change-mark');

test('PRs that moved since the last visit are marked, listed and can be marked seen', async ({ page }) => {
  await plantLastVisit(page);
  await page.goto('/auth/login?next=/pulls');
  await expect(mark43(page)).toHaveAttribute('aria-label', 'Changed since your last visit: CI turned red');

  await page.getByRole('button', { name: /changed since your last visit/ }).click();
  const list = page.getByRole('dialog', { name: 'Since your last visit' });
  await expect(list).toContainText('CI turned red');
  await expect(list).toContainText('#999');
  await expect(list).toContainText('no longer open');

  await list.getByRole('button', { name: 'Mark all seen' }).click();
  await expect(list).toBeHidden();
  await expect(mark43(page)).toHaveCount(0);
  // Seen stays seen after a reload.
  await page.reload();
  await expect(row43(page)).toBeVisible();
  await expect(mark43(page)).toHaveCount(0);
});

test('hiding the page stores what it showed, and the marks stay while it is open', async ({ page }) => {
  await plantLastVisit(page);
  await page.goto('/auth/login?next=/pulls');
  await expect(mark43(page)).toHaveAttribute('aria-label', 'Changed since your last visit: CI turned red');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    dispatchEvent(new Event('visibilitychange'));
  });
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null')?.prs?.['43']?.ci, KEY))
    .toBe('Fail');
  // Back in a moment: the marks compare with the visit before, still.
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    dispatchEvent(new Event('visibilitychange'));
  });
  await expect(mark43(page)).toHaveAttribute('aria-label', 'Changed since your last visit: CI turned red');
});

test('a first visit marks nothing, and remembers what it saw', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('main .row').first()).toBeVisible();
  await expect(page.locator('.change-mark')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null')?.prs?.['43']?.ci, KEY))
    .toBe('Fail');
});
