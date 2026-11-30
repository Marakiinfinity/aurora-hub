// A contributor's Contribute (web/src/YourPrs.tsx): their PRs by whose move
// it is, in plain words, with a track; their slots; the first-time guide.

import { expect, test } from '@playwright/test';

test('a contributor sees where each PR of theirs stands, in plain words', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'visitor', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/contribute$/);
  await expect(page.getByRole('heading', { name: 'Hi visitor' })).toBeVisible();
  await expect(page.locator('.contribute-hello')).toContainText('2 pull requests open');

  const group = (name: string) => page.locator('.your-group', { has: page.getByRole('heading', { name }) });
  // Half a description: a chip, which opens the parts missing.
  const half = group('With the team').locator('.row', { hasText: 'half a description' });
  await expect(half).toContainText('Waiting for a review');
  await half.getByRole('button', { name: /^Description: \d parts? missing$/ }).click();
  await expect(half.locator('.your-desc-list')).toContainText('Legacy Viewer origin');
  await expect(half.getByRole('img', { name: 'Opened, Checks done; Review next' })).toBeVisible();
  // Waiting for a slot: how many come before it.
  await expect(group('In line').locator('.row', { hasText: 'waiting for a review slot' })).toContainText(
    'Waiting for a review slot: next in line. It comes back on its own',
  );

  const side = page.getByRole('complementary', { name: 'Around your work' });
  await expect(side.locator('section', { hasText: 'Your review slots' })).toContainText('1 of 10');
  // No reporter: one line about the desktop app, no machine.
  await expect(side.locator('section', { hasText: 'My machines' })).toContainText('Optional: the desktop app');
  // No merge yet: the guide.
  await expect(side.getByRole('heading', { name: 'First time here?' })).toBeVisible();
  // No team-only term.
  await expect(page.locator('main')).not.toContainText(/lane|Priorities profile|Today/);
});
