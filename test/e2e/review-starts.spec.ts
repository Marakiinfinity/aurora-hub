// Review on my PC (src/work/starts.ts): a PR's panel offers it next to Claim
// while one of your PCs takes reviews; asked, it says where the request
// stands, and once Claude started there the panel reads the PR again (the Hub
// claimed its review). The fixture Hub claims nothing on GitHub (`writes.claims`
// off, so it offers no reviews): the switch and the PC's side are played here,
// the server's in test/github/review-claims.test.ts.

import { expect, type Page, test } from '@playwright/test';

// A route still reading the server when the test ends would fail the next test ("route.fetch: Test ended").
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

const PC = 'e2e-review';

/** The Hub as it is with claims on and a PC that takes reviews; `state`, the request's, once asked. */
async function play(page: Page) {
  const seen = { state: null as null | 'asked' | 'started', asks: [] as unknown[], prReads: 0 };
  const start = () => ({
    id: '0123456789abcdef0123456789abcdef',
    number: 43,
    machine: PC,
    name: 'review-43',
    kind: 'chore',
    what: 'review',
    state: seen.state,
    ...(seen.state === 'started' ? { agent: '7c5dcf5d' } : {}),
  });
  await page.route('**/api/work/starts', (route) =>
    route.fulfill({ json: { pcs: [PC], reviewPcs: [PC], starts: seen.state ? [start()] : [] } }),
  );
  await page.route('**/api/prs/43/review/start', async (route) => {
    seen.asks.push(route.request().postDataJSON());
    seen.state = 'asked';
    await route.fulfill({ status: 202, json: start() });
  });
  await page.route('**/api/prs/43', async (route) => {
    seen.prReads++;
    const res = await route.fetch();
    const pr = await res.json();
    await route.fulfill({
      response: res,
      json: {
        ...pr,
        claim: {
          claims: [],
          hold: null,
          mine: seen.state === 'started',
          refusal: null,
          posting: 'on',
          pending: seen.state === 'started' ? 'claim' : null,
        },
      },
    });
  });
  return seen;
}

test("a PR's review starts on your PC, and its claim shows once Claude started there", async ({ page }) => {
  const seen = await play(page);
  await page.goto('/auth/login?next=%2Fpr%2F43');
  const claim = page.locator('.review-claim');
  const review = claim.getByRole('button', { name: `Review #43 on ${PC}` });
  await expect(review).toHaveText('Review on my PC');
  await expect(claim.getByRole('button', { name: 'Claim the review' })).toBeVisible();
  await claim.screenshot({ path: test.info().outputPath('panel-review.png') });

  await review.click();
  await expect(claim).toContainText(`Asked ${PC}: confirm there`);
  expect(seen.asks).toEqual([{ machine: PC }]);
  await claim.screenshot({ path: test.info().outputPath('panel-asked.png') });

  // The PC said Claude started: the panel reads the PR again, its review now being claimed.
  const reads = seen.prReads;
  seen.state = 'started';
  await expect(claim).toContainText(`Claude reviews it on ${PC}`, { timeout: 10_000 });
  await expect(claim).toContainText('Claiming it on GitHub…');
  expect(seen.prReads).toBeGreaterThan(reads);
  await claim.screenshot({ path: test.info().outputPath('panel-started.png') });
});

test('no PC that takes reviews: no Review on my PC', async ({ page }) => {
  await page.route('**/api/work/starts', (route) => route.fulfill({ json: { pcs: [PC], reviewPcs: [], starts: [] } }));
  await page.goto('/auth/login?next=%2Fpr%2F43');
  await expect(page.locator('.bar h1')).toHaveText('#43 fix(chat): a PR with red CI');
  await expect(page.getByRole('button', { name: /^Review #43/ })).toHaveCount(0);
});
