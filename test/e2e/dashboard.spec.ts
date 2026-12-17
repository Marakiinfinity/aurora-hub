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

  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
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

  // A comment on #42, as GitHub delivers it.
  const comment = (id: number, login: string, association: string, createdAt: string, text: string) => {
    const body = JSON.stringify({
      action: 'created',
      issue: { number: 42, pull_request: { url: 'x' } },
      comment: { id, user: { login }, author_association: association, created_at: createdAt, body: text },
      repository: { id: 1000001, name: 'Aurora-Viewer', owner: { login: 'Aurora-Viewer' }, default_branch: 'main' },
    });
    return request.post('/api/github/webhook', {
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-github-delivery': `e2e-${id}`,
        'x-hub-signature-256': `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`,
      },
      data: body,
    });
  };

  // Anyone can comment on a public repository: an outsider's later ✅ leaves the team's ⚠️ standing.
  const earlier = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  expect(
    (await comment(4200002, 'passer-by', 'NONE', earlier(60), '## Review\n\n**Verdict: ✅ ready to merge**')).status(),
  ).toBe(202);
  expect(
    (
      await comment(
        4200003,
        'reviewer',
        'MEMBER',
        earlier(120),
        '## Review\n\n**Verdict: ⚠️ needs a decision**: which one.',
      )
    ).status(),
  ).toBe(202);
  // Counted, the outsider's ✅ would be the last review and put #42 in Ready to merge instead.
  await expect(lane(page, 'Needs a decision')).toContainText('#42', { timeout: 5000 });

  // The team's ✅, newer: ready to merge, live.
  const started = Date.now();
  const res = await comment(
    4200001,
    'reviewer',
    'MEMBER',
    new Date().toISOString(),
    '## Review\n\n**Verdict: ✅ ready to merge**',
  );
  expect(res.status()).toBe(202);
  await expect(lane(page, 'Ready to merge')).toContainText('#42', { timeout: 5000 });
  await expect(lane(page, 'To review')).not.toContainText('#42');
  await expect(lane(page, 'Needs a decision')).not.toContainText('#42');
  expect(Date.now() - started).toBeLessThan(5000);
});

test('on a phone the tiles are one column', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/auth/login?next=/pulse');
  await expect(page.locator('.tiles .tile')).toHaveCount(9);
  const xs = await page.locator('.tiles .tile').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().x));
  expect(new Set(xs.map(Math.round)).size).toBe(1);
});
