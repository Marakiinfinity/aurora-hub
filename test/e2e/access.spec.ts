// Access: a planner gives the QA role its rule in the Access window, and a
// QA signing in sees only what it shows.

import { expect, test } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

test('a planner sets what the QAs see', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
  await page.getByRole('button', { name: 'Access: who sees what' }).click();
  const dialog = page.getByRole('dialog', { name: 'Access' });
  const dev = dialog.locator('.rules li', { has: page.locator('b', { hasText: /^dev$/ }) });
  await expect(dev).toContainText('PRs all');
  await expect(dev).toContainText('QA none');
  const qa = dialog.locator('.rules li', { has: page.locator('b', { hasText: /^qa$/ }) });
  await expect(qa).toContainText('No rule: only their own');
  await expect(dialog.locator('.rules li', { hasText: 'qa-ann' })).toContainText('qa · not signed in yet');

  await dialog.getByRole('button', { name: "Edit the qa role's rule" }).click();
  await dialog.getByLabel('PRs level').selectOption({ label: 'None' });
  await dialog.getByLabel('Issues level').selectOption({ label: 'None' });
  await dialog.getByLabel('Add a label to Issues').fill('crash-triaged');
  await dialog
    .locator('.rule-kind', { hasText: 'only those labelled' })
    .nth(1)
    .getByRole('button', { name: 'Add' })
    .click();
  await expect(dialog.locator('.rule-editor')).toContainText('crash-triaged');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(qa).toContainText('Issues none + crash-triaged');
  await expect(dialog.locator('.history')).toContainText(
    "tester set the qa role's rule: PRs none, issues none + crash-triaged, QA their own",
  );
});

test('a QA sees their QA work and the issues their rule lists, and nothing else', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ann', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/qa');
  await expect(page.locator('.live')).toHaveText('Live');
  await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link')).toHaveText([
    // A QA alone: their Test bench is home, and counts their tests that wait; no Today, no PRs nor board.
    'Test bench, 2 to act on now',
    'Pulse',
    'Builds',
    'Epics and milestones',
    'Crashes',
  ]);
  await expect(page.getByRole('button', { name: 'Access: who sees what' })).toHaveCount(0);
  // Her Test bench: her issues only, not the one with no QA named, nor qa-ben's.
  await expect(page.locator('main')).not.toContainText('Inventory search');
  await expect(page.locator('main')).not.toContainText('Minimap zoom');
  const stage = (name: string) =>
    page.locator('section.stage', { has: page.getByRole('heading', { name, exact: true }) });
  // Ready: its fix, merged before the nightly, which carries it; her PR level shows no PR, the fix comes along.
  const ready = stage('Ready to test').locator('.row', { hasText: 'Chat tabs keep their order' });
  await expect(ready).toContainText('PR #60');
  await expect(ready).toContainText('in nightly-2026.11.28');
  await expect(stage('Not in a build yet')).toContainText('Cloud shadows render');
  await expect(stage('Coming your way')).toContainText('Teleport to a landmark');
  await expect(
    page.getByRole('region', { name: 'Latest builds' }).getByRole('link', { name: /windows\.zip/ }),
  ).toBeVisible();
  // The team's lists, a tab away.
  await page.getByRole('group', { name: 'Whose tests' }).getByText('Team', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Team' })).toBeChecked();
  await expect(page.locator('.qa-people')).toContainText('qa-ann');

  // Pulse: what her rule leaves something in, and no team tile (PRs, the merge queue, the board).
  await page.getByRole('link', { name: 'Pulse', exact: true }).click();
  const tiles = page.locator('.tiles .tile .tile-head span:first-child');
  await expect(tiles).toHaveText(['main and builds', 'Milestones', 'Crashes this week', 'Latest']);
  // Her You tile opens her home, the QA page.
  await expect(page.locator('.tile.you')).toContainText('Open Test bench');
});

test('a planner adds a sign-in team, changes its role and removes it', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
  await page.getByRole('button', { name: 'Access: who sees what' }).click();
  const dialog = page.getByRole('dialog', { name: 'Access' });
  const teams = dialog.locator('.rules').first();
  await expect(teams.locator('li')).toHaveCount(2);
  await expect(teams.locator('li').first()).toContainText('Devs · hub.config.yaml');
  await expect(dialog.getByLabel('Devs is set in hub.config.yaml')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Remove the Devs team' })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Add a team' }).click();
  // The config's teams are not offered again.
  await expect(dialog.getByLabel('Team', { exact: true }).locator('option')).toHaveText([
    'Pick a team',
    'Docs',
    'QA Mac',
  ]);
  await dialog.getByLabel('Team', { exact: true }).selectOption({ label: 'QA Mac' });
  await dialog.getByLabel('Role', { exact: true }).fill('qa');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  const mac = teams.locator('li', { hasText: 'QA Mac' });
  await expect(mac).toContainText('added by tester');
  await expect(mac.locator('.tag')).toHaveText('qa');
  const qa = dialog.locator('.rules li', { has: page.locator('b', { hasText: /^qa$/ }) });
  await expect(qa).toContainText('team QA, QA Mac');

  await dialog.getByRole('button', { name: "Change the QA Mac team's role" }).click();
  await dialog.getByLabel('Role', { exact: true }).fill('mac-testers');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(mac.locator('.tag')).toHaveText('mac-testers');
  await expect(dialog.locator('.rules li', { has: page.locator('b', { hasText: /^mac-testers$/ }) })).toContainText(
    'No rule: only their own',
  );

  page.once('dialog', (d) => d.accept());
  await dialog.getByRole('button', { name: 'Remove the QA Mac team' }).click();
  await expect(teams.locator('li')).toHaveCount(2);
  await expect(dialog.locator('.history')).toContainText('tester removed the sign-in team QA Mac (mac-testers)');
  await expect(dialog.locator('.history')).toContainText('tester added the sign-in team QA Mac, as qa');
});

test('a planner lets someone outside the teams sign in by their login, offers them an issue, then takes them off', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveText('Live');
  await page.getByRole('button', { name: 'Access: who sees what' }).click();
  const dialog = page.getByRole('dialog', { name: 'Access' });
  await expect(dialog.getByText('Nobody yet.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Add a login' }).click();
  await expect(dialog.getByLabel('Role', { exact: true })).toHaveValue('contributor');
  await dialog.getByLabel('GitHub login').fill('nobody-here');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(dialog.getByText('GitHub has no user nobody-here')).toBeVisible();
  await dialog.getByLabel('GitHub login').fill('@cleo');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  // As GitHub spells it.
  const cleo = dialog.locator('.rules li', { has: page.locator('b', { hasText: /^Cleo$/ }) });
  await expect(cleo).toContainText('added by tester');
  await expect(cleo.locator('.tag')).toHaveText('contributor');
  const role = dialog.locator('.rules li', { has: page.locator('b', { hasText: /^contributor$/ }) });
  await expect(role).toContainText('· Cleo');
  await expect(role).toContainText('PRs their own');
  await expect(role).toContainText('QA none');

  // They sign in, and see only their own.
  const theirs = await browser.newContext();
  await theirs.addCookies([{ name: 'e2e-as', value: 'Cleo', url: 'http://localhost:18087' }]);
  const them = await theirs.newPage();
  await them.goto('/auth/login');
  await expect(them.locator('.live')).toHaveText('Live');
  expect(await (await them.request.get('/api/me')).json()).toMatchObject({
    login: 'Cleo',
    roles: ['contributor'],
    access: { prs: { level: 'mine' }, issues: { level: 'mine' }, qa: 'none' },
  });
  // Only a contributor: they start on their view, nothing offered yet.
  await expect(them).toHaveURL(/\/contribute$/);
  await expect(them.getByText('Nothing offered to you yet.')).toBeVisible();
  // The offers fold to their title, and stay folded in this browser.
  await them.getByRole('button', { name: 'Fold Offered to you', expanded: true }).click();
  await expect(them.getByText('Nothing offered to you yet.')).toBeHidden();
  await them.reload();
  await expect(them.getByRole('heading', { name: 'Claimed by you' })).toBeVisible();
  await expect(them.getByText('Nothing offered to you yet.')).toBeHidden();
  await them.getByRole('button', { name: 'Fold Offered to you', expanded: false }).click();
  await expect(them.getByText('Nothing offered to you yet.')).toBeVisible();

  // A planner offers them an issue, they claim it: theirs, in their Today, until the planner releases it.
  await dialog.getByRole('button', { name: 'Close' }).click();
  await page.goto('/contribute');
  const theirSection = page.locator('section', { has: page.locator('h2', { hasText: /^Cleo$/ }) });
  await theirSection.getByLabel('An issue to offer Cleo').selectOption({ label: '#902 Weather menu (Todo)' });
  await theirSection.getByRole('button', { name: 'Offer', exact: true }).click();
  await expect(theirSection).toContainText('offered by tester');
  // Folded with nothing offered: a new offer opens it again.
  await them.getByRole('button', { name: 'Fold Offered to you', expanded: true }).click();
  await them.reload();
  await expect(them.getByRole('button', { name: 'Fold Offered to you', expanded: true })).toBeVisible();
  await them.locator('li', { hasText: 'Weather menu' }).getByRole('button', { name: 'Claim #902' }).click();
  await expect(them.getByText('Nothing offered to you yet.')).toBeVisible();
  const claimedByThem = them.locator('section', { has: them.locator('h2', { hasText: 'Claimed by you' }) });
  await expect(claimedByThem.locator('li', { hasText: 'Weather menu' })).toContainText('claimed');
  await them.goto('/today');
  await expect(them.locator('li', { hasText: 'Weather menu' })).toContainText('Start it');
  await page.reload();
  await expect(theirSection).toContainText('Nothing offered to Cleo yet.');
  await theirSection.getByRole('button', { name: 'Release #902' }).click();
  await expect(theirSection).toContainText('offered by tester');
  await theirSection.getByRole('button', { name: 'Withdraw #902' }).click();
  await expect(theirSection).toContainText('Nothing offered to Cleo yet.');
  await them.goto('/contribute');
  await expect(them.getByText('Nothing offered to you yet.')).toBeVisible();
  await expect(them.getByText('No open pull request.')).toBeVisible();

  // Their profile, its label a plain priority, offers them the Todo issues carrying it.
  await page.getByRole('button', { name: 'Priorities: how Today is ordered' }).click();
  const priorities = page.getByRole('dialog', { name: 'Priorities' });
  await priorities.getByRole('button', { name: "Set Cleo's own labels" }).click();
  await priorities.getByLabel('Add a label').fill('good first issue');
  await priorities.getByRole('button', { name: 'Add', exact: true }).click();
  await priorities.getByRole('button', { name: 'Save' }).click();
  await expect(priorities.locator('.people li', { hasText: 'Cleo' }).locator('.own-labels')).toContainText(
    'good first issue',
  );
  await page.keyboard.press('Escape');
  await expect(async () => {
    await them.reload();
    await expect(them.locator('li', { hasText: 'Tooltip typo in the map' })).toContainText('matches good first issue', {
      timeout: 1000,
    });
  }).toPass({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Access: who sees what' }).click();

  page.once('dialog', (d) => d.accept());
  await dialog.getByRole('button', { name: 'Take Cleo off the list' }).click();
  await expect(dialog.getByText('Nobody yet.')).toBeVisible();
  await expect(dialog.locator('.history')).toContainText('tester no longer lets Cleo sign in (contributor)');
  await expect(dialog.locator('.history')).toContainText('tester let Cleo sign in, as contributor');
  // Signed out at once.
  expect((await them.request.get('/api/me')).status()).toBe(401);
  await theirs.close();
});
