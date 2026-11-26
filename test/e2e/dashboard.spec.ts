// UI smoke test: sign in, see the widgets, and watch a review comment
// webhook move a PR while the page is open.

import { createHmac } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';

const SECRET = 'e2e-webhook-secret';

const card = (page: Page, title: string) =>
  page.locator('section.card', { has: page.locator('h2', { hasText: title }) });

test('a member signs in, sees the widgets, and a review comment arrives live', async ({ page, request }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/signin$/);
  await page.getByRole('link', { name: 'Sign in with GitHub' }).click();

  await expect(page.locator('.live')).toHaveText('Live');
  await expect(page.locator('.user')).toHaveText('tester');
  await expect(card(page, 'To review')).toContainText('#42');
  await expect(card(page, 'Waiting on the author')).toContainText('CI FAIL');
  await expect(card(page, 'Needs a decision')).toContainText('For the human to decide: A or B');
  await expect(card(page, 'My queue')).toContainText('#42');
  await expect(page.locator('section.card')).toHaveCount(12);
  await expect(card(page, 'Build health')).toContainText('CI OK');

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
  await expect(card(page, 'Ready and in queue')).toContainText('#42', { timeout: 5000 });
  await expect(card(page, 'To review')).not.toContainText('#42');
  expect(Date.now() - started).toBeLessThan(5000);
});

test('the phone layout is one column', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/auth/login');
  await expect(page.locator('section.card')).toHaveCount(12);
  const boxes = await page.locator('section.card').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().x));
  expect(new Set(boxes.map(Math.round)).size).toBe(1);
});
