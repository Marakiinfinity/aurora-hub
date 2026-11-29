// UI smoke test: sign in, see the widgets, and watch a review comment
// webhook move a PR while the page is open.

import { createHmac } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';

const SECRET = 'e2e-webhook-secret';

const card = (page: Page, title: string) =>
  page.locator('section.card', { has: page.locator('h2', { hasText: title }) });
/** A lane of the Pull requests page, by its heading. */
const lane = (page: Page, name: string) =>
  page.locator('section.pulls-lane', { has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });

test('a member signs in, sees the widgets, and a review comment arrives live', async ({ page, request }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await page.getByRole('link', { name: 'Sign in with GitHub' }).click();

  await expect(page.locator('.live')).toHaveText('Live');
  await expect(page.locator('.side-user .avatar-login')).toHaveText('tester');
  await expect(card(page, 'My queue')).toContainText('waiting on others');
  // The PR cards moved to Pull requests: ten cards left.
  await expect(page.locator('section.card')).toHaveCount(10);
  await expect(card(page, 'Build health')).toContainText('CI OK');

  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Pull requests' }).click();
  await expect(lane(page, 'To review')).toContainText('#42');
  await expect(lane(page, 'Waiting on the author')).toContainText('Red CI');
  await expect(lane(page, 'Needs a decision')).toContainText('For the human to decide: A or B');

  const body = JSON.stringify({
    action: 'created',
    issue: { number: 42, pull_request: { url: 'x' } },
    comment: {
      id: 4200001,
      user: { login: 'reviewer' },
      created_at: new Date().toISOString(),
      body: '## Review\n\n**Verdict: ✅ ready to merge**',
    },
    repository: { id: 1000001, name: 'Aurora-Viewer', owner: { login: 'Aurora-Viewer' }, default_branch: 'main' },
  });
  const started = Date.now();
  const res = await request.post('/api/github/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': 'issue_comment',
      'x-github-delivery': 'e2e-1',
      'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
    },
    data: body,
  });
  expect(res.status()).toBe(202);
  await expect(lane(page, 'Ready to merge')).toContainText('#42', { timeout: 5000 });
  await expect(lane(page, 'To review')).not.toContainText('#42');
  expect(Date.now() - started).toBeLessThan(5000);
});

test('the phone layout is one column', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/auth/login');
  await expect(page.locator('section.card')).toHaveCount(10);
  const boxes = await page.locator('section.card').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().x));
  expect(new Set(boxes.map(Math.round)).size).toBe(1);
});

test('a card goes under a shorter card, not below the tallest of its row', async ({ page }) => {
  // Three columns of cards beside the sidebar.
  await page.setViewportSize({ width: 1800, height: 1100 });
  await page.goto('/auth/login');
  await expect(page.locator('section.card')).toHaveCount(10);
  // The fixture data, not the Loading… placeholders, sets the heights.
  await expect(card(page, 'Build health')).toContainText('CI OK');
  await expect(card(page, 'Work in progress')).toContainText('#42');
  await expect(page.locator('main.grid')).toHaveClass(/masonry/);
  // Work in progress (two columns) is taller than Build health beside it, so
  // Merge queue, next in order, fits under Build health.
  await expect(async () => {
    const work = await card(page, 'Work in progress').boundingBox();
    const builds = await card(page, 'Build health').boundingBox();
    const queue = await card(page, 'Merge queue').boundingBox();
    if (!work || !builds || !queue) throw new Error('a card is not on the page');
    expect(queue.x).toBe(builds.x);
    expect(queue.y).toBeGreaterThan(builds.y + builds.height);
    expect(queue.y).toBeLessThan(work.y + work.height);
    const boxes = await page.locator('section.card').evaluateAll((els) =>
      els.map((e) => {
        const { x, y, right, bottom } = e.getBoundingClientRect();
        return { x, y, right, bottom };
      }),
    );
    for (const [i, a] of boxes.entries())
      for (const b of boxes.slice(i + 1))
        expect(a.x < b.right && b.x < a.right && a.y < b.bottom && b.y < a.bottom, 'cards overlap').toBe(false);
  }).toPass();
});
