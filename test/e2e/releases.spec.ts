// The Releases page and its Pulse tile: what each stable release brought,
// who made and who merged each PR, and what is not released yet.

import { expect, type Page, test } from '@playwright/test';

const section = (page: Page, title: string) =>
  page.locator('section.release', { has: page.locator('h2', { hasText: new RegExp(`^${title}$`) }) });

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
});

test("Pulse's Releases tile opens the releases, each with its PRs", async ({ page }) => {
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Pulse' }).click();
  const tile = page.locator('.tile', { has: page.locator('.tile-name', { hasText: /^Releases$/ }) });
  await expect(tile).toContainText('v0.9.0');
  await expect(tile).toContainText('2 PRs merged since, not released yet');
  await tile.click();
  await expect(page).toHaveURL(/\/releases$/);

  const unreleased = section(page, 'Not released yet');
  await expect(unreleased.locator('.count')).toHaveText('2 PRs');
  // The newest merge first, in the one row: what, who made it (the avatar), who merged it.
  const rows = unreleased.locator('li.row');
  await expect(rows.first()).toContainText('#61');
  await expect(rows.first()).toContainText('fix(render): cloud shadows');
  await expect(rows.first().locator('.avatar')).toHaveAttribute('title', '@dana');
  await expect(rows.first()).toContainText('merged by tester');
  await expect(rows.nth(1)).toContainText('merged by erin');

  // Each release folded to its line, its count on it; opened, v0.9.0 holds what merged since
  // v0.8.0, and the pack of files in between splits nothing.
  const v090 = section(page, 'v0.9.0');
  await expect(v090.locator('.count')).toHaveText('1 PR');
  await expect(v090.locator('li.row')).toHaveCount(0);
  await expect(v090.getByRole('button', { name: 'v0.9.0' })).toHaveAttribute('aria-expanded', 'false');
  await v090.getByRole('button', { name: 'v0.9.0' }).click();
  await expect(v090.getByRole('button', { name: 'v0.9.0' })).toHaveAttribute('aria-expanded', 'true');
  await expect(v090.locator('li.row')).toHaveText([/fix\(login\): screen layout.*#59/]);
  await section(page, 'v0.8.0').getByRole('button', { name: 'v0.8.0' }).click();
  await expect(section(page, 'v0.8.0')).toContainText('No PR merged in it.');
  await expect(page.locator('main')).not.toContainText('ffmpeg-1');

  // A PR opens its side panel; a merger's name, their page.
  await rows.first().getByRole('link', { name: 'fix(render): cloud shadows' }).click();
  await expect(page.getByRole('dialog', { name: 'PR #61' })).toBeVisible();
  await page.keyboard.press('Escape');
  await rows.first().getByRole('link', { name: 'tester' }).click();
  await expect(page).toHaveURL(/\/person\/tester$/);
});

test('a QA alone, who sees no PR, reads every release, its PRs opening on GitHub', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ben', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/qa$/);
  const nav = page.getByRole('navigation', { name: 'Pages' });
  await nav.getByRole('link', { name: 'Pulse', exact: true }).click();
  const tile = page.locator('.tile', { has: page.locator('.tile-name', { hasText: /^Releases$/ }) });
  await expect(tile).toContainText('2 PRs merged since, not released yet');
  await nav.getByRole('link', { name: 'Releases' }).click();
  const first = section(page, 'Not released yet').locator('li.row').first();
  await expect(first).toContainText('fix(render): cloud shadows');
  // Their access hides it from the Hub's panel: GitHub's page instead.
  const link = first.getByRole('link', { name: 'fix(render): cloud shadows' });
  await expect(link).toHaveAttribute('href', /^https:\/\/github\.com\/.*\/pull\/61$/);
  await expect(link).toHaveAttribute('target', '_blank');
});
