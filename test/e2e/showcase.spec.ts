// The Showcase (#146, docs/showcase.md): every merged PR starts as an auto
// entry, from its title and its "What it is for"; a community manager edits
// one, folds two into one, hides one and shows it again, and copies the
// changelog, its author credited; a dev reads it, with nothing to change.

import { expect, test } from '@playwright/test';

test('a community manager edits the auto entries, folds two into one, and a dev reads it', async ({
  page,
  context,
  browser,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/showcase$/);
  const next = page.locator('#showcase-next');
  const fixes = next.getByRole('region', { name: '🐛 Fixes' });
  const entry = (title: string) => fixes.locator('.showcase-entry', { hasText: title });

  // Both PRs merged since v0.9.0 have their auto entry, the fix type under Fixes.
  await expect(fixes.locator('.showcase-entry.auto')).toHaveCount(2);
  await expect(entry('Cloud shadows')).toContainText('Auto');
  await expect(entry('Tabs keep their order')).toContainText(
    'Chat tabs you reorder stay in that order when the chat window opens again.',
  );

  // #61's, edited: written now.
  await entry('Cloud shadows').getByRole('button', { name: 'Edit' }).click();
  const edit = next.getByRole('form', { name: 'Write the entry' });
  await expect(edit.getByLabel('Section')).toHaveValue('fixed');
  await edit.getByLabel('Title').fill('Clouds cast their shadows again');
  await edit.getByLabel('Blurb').fill('Shadows under clouds are back on every graphics setting.');
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(entry('Clouds cast their shadows again')).not.toContainText('Auto');

  // Both folded into one: its words from the written one, both PRs in it.
  await entry('Clouds cast their shadows again').getByRole('checkbox').check();
  await entry('Tabs keep their order').getByRole('checkbox').check();
  await next.getByRole('button', { name: 'Fold together' }).click();
  const fold = next.getByRole('form', { name: 'Fold into one entry' });
  await expect(fold.getByLabel('Title')).toHaveValue('Clouds cast their shadows again');
  await expect(fold.locator('.chip')).toHaveText(['#61', '#60']);
  await fold.getByLabel('Title').fill('Sharper skies and steadier chat');
  await fold.getByRole('button', { name: 'Save' }).click();
  await expect(fixes.locator('.showcase-entry')).toHaveCount(1);
  await expect(entry('Sharper skies and steadier chat').getByRole('link')).toHaveText(['#61', '#60']);

  // The changelog, ready to post, its author credited.
  await next.getByRole('button', { name: 'Copy as Markdown' }).click();
  await expect(next.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    '## Coming in the next release\n\n### 🐛 Fixes\n\n- **Sharper skies and steadier chat**: Shadows under clouds are back on every graphics setting. by @dana\n',
  );

  // v0.9.0's auto entry hidden, then shown again.
  const v090 = page.locator('#showcase-v0\\.9\\.0');
  await v090.getByRole('button', { name: 'v0.9.0' }).click();
  await v090.locator('.showcase-entry', { hasText: 'Screen layout' }).getByRole('button', { name: 'Hide' }).click();
  await expect(v090.getByText('Nothing merged to tell of yet.')).toBeVisible();
  await v090.locator('details.showcase-leftout summary').click();
  await v090.locator('details.showcase-leftout li', { hasText: '#59' }).getByRole('button', { name: 'Show' }).click();
  await expect(v090.locator('.showcase-entry', { hasText: 'Screen layout' })).toBeVisible();

  // A dev reads it, with nothing to pick, edit or hide.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const devPage = await dev.newPage();
  await devPage.goto('/auth/login');
  await devPage.goto('/showcase');
  const devNext = devPage.locator('#showcase-next');
  await expect(devNext.locator('.showcase-entry')).toContainText('Sharper skies and steadier chat');
  await expect(devNext.getByRole('checkbox')).toHaveCount(0);
  await expect(devNext.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(devNext.getByRole('button', { name: 'Fold together' })).toHaveCount(0);
  await dev.close();
});

test('a community manager puts an issue on the roadmap in their words, a dev reads it, and it comes off', async ({
  page,
  context,
  browser,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/showcase$/);
  const roadmap = page.locator('#showcase-roadmap');
  await expect(roadmap).toContainText('planned, not promised');

  // #930 added: its own title to start from, changed to a user's words.
  await roadmap.getByRole('button', { name: 'Add an issue' }).click();
  const add = roadmap.getByRole('form', { name: 'Add an issue to the roadmap' });
  await add.getByLabel('Issue').fill('930');
  await add.getByLabel('Section').selectOption('fixed');
  await add.getByLabel('Title').click();
  await expect(add.getByLabel('Title')).toHaveValue('Tooltip typo in the map');
  await add.getByLabel('Title').fill('A clearer map tooltip');
  await add.getByLabel('Blurb').fill('The map says what it means.');
  await add.getByRole('button', { name: 'Save' }).click();
  const item = roadmap.getByRole('region', { name: '🐛 Fixes' }).locator('.showcase-entry');
  await expect(item).toContainText('A clearer map tooltip');
  await expect(item.getByRole('link', { name: '#930' })).toBeVisible();

  // A dev reads it, with nothing to change.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const devPage = await dev.newPage();
  await devPage.goto('/auth/login');
  await devPage.goto('/showcase');
  const devRoadmap = devPage.locator('#showcase-roadmap');
  await expect(devRoadmap.locator('.showcase-entry')).toContainText('A clearer map tooltip');
  await expect(devRoadmap.getByRole('button', { name: 'Add an issue' })).toHaveCount(0);
  await dev.close();

  // Taken off.
  page.once('dialog', (d) => void d.accept());
  await item.getByRole('button', { name: 'Take it off' }).click();
  await expect(roadmap.getByText('Nothing on it yet.')).toBeVisible();
});
