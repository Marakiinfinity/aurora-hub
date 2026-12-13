// UI smoke test: sign in, land on Pulse, and watch a review comment webhook
// move a PR while the page is open.

import { createHmac } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';

const SECRET = 'e2e-webhook-secret';

const tile = (page: Page, name: string) =>
  page.locator('.tile', { has: page.locator('.tile-name', { hasText: new RegExp(`^${name}$`) }) });
/** A lane of the Pull requests page, by its heading. */
const lane = (page: Page, name: string) =>
  page.locator('section.pulls-lane', { has: page.getByRole('heading', { name: new RegExp(`^${name}`) }) });

test('a member signs in, sees the widgets, and a review comment arrives live', async ({ page, request }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await page.getByRole('link', { name: 'Sign in with GitHub' }).click();

  await expect(page.locator('.live')).toHaveText('Live');
  await expect(page.locator('.side-user .avatar-login')).toHaveText('tester');
  // Home: the Control room, the tester being a planner. Then Pulse: your counts, a tile per page.
  await expect(page).toHaveURL(/\/plan$/);
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Pulse' }).click();
  await expect(page.locator('.tile.you')).toContainText('to act on');
  await expect(page.locator('.tiles .tile')).toHaveCount(9);
  await expect(tile(page, 'main and builds')).toContainText('CI green');
  await expect(tile(page, 'Pull requests')).toContainText('stuck');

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
      author_association: 'MEMBER',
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

test('on a phone the tiles are one column', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/auth/login?next=/pulse');
  await expect(page.locator('.tiles .tile')).toHaveCount(9);
  const xs = await page.locator('.tiles .tile').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().x));
  expect(new Set(xs.map(Math.round)).size).toBe(1);
});
