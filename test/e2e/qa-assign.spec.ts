// A planner's QA picker (docs/writes.md, "A planner's QA"): on the QA page's
// rows with no QA named and on the issue panel's QA line. The fixture server
// keeps `writes.status` off (a QA's report then leaves the board as it is),
// so the picker's fields are put in the server's own answers here, and the
// pick is answered as the server would queue it: the queue and the route are
// test/github/qa-assign.test.ts's.

import { expect, type Page, test } from '@playwright/test';

// A route still reading the server when the test ends would fail the next test ("route.fetch: Test ended").
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

const OPTIONS = ['qa-ann', 'qa-ben', 'qa-cy'];

/** The server's answer at `url`, with `extra` put in. */
const withFields = (page: Page, url: string, extra: Record<string, unknown>) =>
  page.route(url, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    try {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), ...extra } });
    } catch {
      // A read the page dropped as it moved on (the sign-in's redirect): nothing to answer.
    }
  });

/** The picks sent, answered 202 as the server queues them. */
const picks = async (page: Page, n: number) => {
  const sent: unknown[] = [];
  await page.route(`**/api/issues/${n}/qa`, async (route) => {
    sent.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { queued: true } });
  });
  return sent;
};

test('a planner names the QA of a QA page row with none named', async ({ page }) => {
  await withFields(page, '**/api/qa', { assign: { options: OPTIONS, pending: {} } });
  const sent = await picks(page, 922);
  await page.goto('/auth/login?next=%2Fqa');
  await page.getByRole('radio', { name: 'team' }).check();
  const row = page.locator('li.row', { hasText: 'Inventory search' });
  const picker = row.getByRole('combobox');
  await expect(picker).toHaveValue('');
  await expect(picker.locator('option')).toHaveText(['Name a QA…', ...OPTIONS]);
  // Only rows with none named have one.
  await expect(page.locator('li.row', { hasText: 'Chat tabs keep their order' }).getByRole('combobox')).toHaveCount(0);

  await picker.selectOption('qa-ben');
  await expect(row.getByText('Naming qa-ben on GitHub…')).toBeVisible();
  await expect(picker).toBeDisabled();
  expect(sent).toEqual([{ qa: 'qa-ben' }]);
});

test("a planner changes or takes off an issue's QA from its panel", async ({ page }) => {
  await withFields(page, '**/api/issues/920', { qaPick: { options: OPTIONS } });
  const sent = await picks(page, 920);
  await page.goto('/auth/login?next=%2Fissue%2F920');
  const picker = page.getByRole('combobox', { name: 'QA' });
  await expect(picker).toHaveValue('qa-ann');
  await picker.selectOption({ label: 'No QA' });
  await expect(page.getByText('Taking the QA off on GitHub…')).toBeVisible();
  expect(sent).toEqual([{ qa: null }]);
});

test('the QA line is a name, not a picker, without the planner fields', async ({ page }) => {
  await page.goto('/auth/login?next=%2Fissue%2F920');
  await expect(page.locator('dl.facts').getByText('qa-ann')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'QA' })).toHaveCount(0);
});
