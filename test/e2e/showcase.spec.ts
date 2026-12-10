// The Showcase (#146, docs/showcase.md): a community manager writes an entry
// of the PRs merged since the last release, hides one and shows it again,
// and copies the changelog; a dev reads the entry, with no list to write.

import { expect, test } from '@playwright/test';

test('a community manager writes the next release in words a user reads, and a dev reads it', async ({
  page,
  context,
  browser,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/showcase$/);
  const next = page.locator('#showcase-next');
  await expect(next.getByText('Nothing written yet.')).toBeVisible();
  const toWrite = next.getByRole('region', { name: 'To write' });
  await expect(toWrite.locator('li')).toHaveCount(2);

  // #61 picked, written as one entry: its fix type suggests Fixed.
  await toWrite.getByLabel('Pick #61').check();
  await toWrite.getByRole('button', { name: 'Write an entry (1 PR)' }).click();
  const form = next.getByRole('form', { name: 'New entry' });
  await expect(form.getByLabel('Kind')).toHaveValue('fixed');
  await form.getByLabel('Title').fill('Clouds cast their shadows again');
  await form.getByLabel('Blurb').fill('Shadows under clouds are back on every graphics setting.');
  await form.getByRole('button', { name: 'Save' }).click();
  const fixed = next.getByRole('region', { name: 'Fixed' });
  await expect(fixed.locator('.showcase-entry')).toContainText('Clouds cast their shadows again');
  await expect(fixed.getByRole('link', { name: '#61' })).toBeVisible();
  await expect(toWrite.locator('li')).toHaveCount(1);

  // #60 hidden, then shown again.
  await toWrite.locator('li', { hasText: '#60' }).getByRole('button', { name: 'Hide' }).click();
  await expect(toWrite.getByText('Every PR is told of or left out.')).toBeVisible();
  await next.locator('details.showcase-leftout summary').click();
  await next.locator('details.showcase-leftout li', { hasText: '#60' }).getByRole('button', { name: 'Show' }).click();
  await expect(toWrite.locator('li', { hasText: '#60' })).toBeVisible();

  // The changelog, ready to post.
  await next.getByRole('button', { name: 'Copy as Markdown' }).click();
  await expect(next.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '## Coming in the next release\n\n### Fixed\n\n- **Clouds cast their shadows again**: Shadows under clouds are back on every graphics setting.\n',
  );

  // A dev reads it: the entry, how much is left to tell, and nothing to write.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const devPage = await dev.newPage();
  await devPage.goto('/auth/login');
  await devPage.goto('/showcase');
  const devNext = devPage.locator('#showcase-next');
  await expect(devNext.locator('.showcase-entry')).toContainText('Clouds cast their shadows again');
  await expect(devNext.getByText('1 more change not written up yet.')).toBeVisible();
  await expect(devNext.getByRole('region', { name: 'To write' })).toHaveCount(0);
  await expect(devNext.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await dev.close();
});
