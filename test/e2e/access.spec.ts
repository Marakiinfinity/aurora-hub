// Access, on the Team page: a planner gives the QA role its rule in the
// access table, and a QA signing in sees only what it shows; a person's
// exceptions in their sheet; the ways in (Sign-in: teams and logins),
// each with one of the fixed roles.

import { expect, type Page, test } from '@playwright/test';

/** The Team page, from the sidebar's foot, at a tab. */
async function team(page: Page, tab?: 'Access' | 'Sign-in' | 'History' | 'People') {
  await page.getByRole('link', { name: 'Team: who signs in, the Team Focus, who sees what' }).click();
  const pane = page.getByRole('region', { name: 'Team' });
  if (tab) await pane.getByRole('link', { name: tab, exact: true }).click();
  return pane;
}

/** The Team page's history, its tab opened. */
async function history(page: Page) {
  const pane = page.getByRole('region', { name: 'Team' });
  await pane.getByRole('link', { name: 'History', exact: true }).click();
  return pane.locator('.history');
}

test.describe.configure({ mode: 'serial' });

test('a planner sets what the QAs see', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  const pane = await team(page, 'People');
  // Grouped by highest role: qa-ann with the QAs, not signed in yet.
  const qaGroup = pane.getByRole('list', { name: 'QA', exact: true });
  await expect(qaGroup.locator('.team-row', { hasText: 'qa-ann' })).toContainText('QA');
  await expect(qaGroup.locator('.team-row', { hasText: 'qa-ann' })).toContainText('Never signed in');
  await pane.getByRole('link', { name: 'Access', exact: true }).click();
  await expect(page).toHaveURL(/\/plan\/team\/access$/);
  // The fixed roles, in order, the planner's locked.
  const rows = pane.locator('.access-table tbody tr');
  await expect(rows.locator('b')).toHaveText(['Planner', 'Maintainer', 'Dev', 'QA', 'Community', 'Contributor']);
  await expect(rows.first()).toContainText('Everything, always');
  // Devs see their own work and their areas', maintainers everything.
  await expect(pane.getByLabel('Dev: PRs')).toHaveValue('focus');
  await expect(pane.getByLabel('Dev: issues')).toHaveValue('areas');
  await expect(pane.getByLabel('Dev: QA')).toHaveValue('none');
  await expect(pane.getByLabel('Maintainer: PRs')).toHaveValue('all');
  // Community managers read every PR and issue, with no QA work (#146).
  await expect(pane.getByLabel('Community: PRs')).toHaveValue('all');
  await expect(pane.getByLabel('Community: issues')).toHaveValue('all');
  await expect(pane.getByLabel('Community: QA')).toHaveValue('none');
  // QA work has no areas or Focus.
  await expect(pane.getByLabel('Dev: QA').locator('option')).toHaveText(['All', 'Their own', 'None']);
  // No rule yet: their own.
  await expect(pane.getByLabel('QA: PRs')).toHaveValue('mine');

  // Each level is saved as it changes; a second change right after keeps the first.
  await pane.getByLabel('QA: PRs').selectOption({ label: 'None' });
  await pane.getByLabel('QA: issues').selectOption({ label: 'None' });
  await expect(pane.getByLabel('QA: issues')).toHaveValue('none');
  await expect(pane.getByLabel('QA: PRs')).toHaveValue('none');
  await pane.getByRole('button', { name: "Edit the QA role's labels" }).click();
  await pane.getByRole('combobox', { name: 'Add a label to Issues' }).fill('crash-triaged');
  await pane.getByRole('combobox', { name: 'Add a label to Issues' }).press('Enter');
  await expect(pane.locator('.rule-editor')).toContainText('crash-triaged');
  await pane.getByRole('button', { name: 'Save' }).click();
  const qa = rows.filter({ has: page.locator('b', { hasText: /^QA$/ }) });
  await expect(qa).toContainText('Issues + crash-triaged');
  const log = await history(page);
  await expect(log).toContainText("tester set the qa role's rule: PRs none, issues their own");
  await expect(log).toContainText("tester set the qa role's rule: PRs none, issues none + crash-triaged, QA their own");
});

test("a planner gives someone an exception to their roles' rule in their side panel, then removes it", async ({
  page,
}) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  const pane = await team(page);
  const row = pane.locator('.team-row[title="@someone"]');
  await expect(row).not.toContainText('Custom access');
  await row.click();
  const panel = page.getByRole('dialog', { name: 'someone' });
  await expect(panel).toContainText('Role default');
  await panel.getByRole('button', { name: "Customize someone's access" }).click();
  // Their roles' level first: the dev's.
  await expect(panel.getByLabel('PRs level').locator('option').first()).toHaveText(
    'As their roles (their own, labels and Team Focus)',
  );
  await panel.getByLabel('PRs level').selectOption({ label: 'None' });
  await panel.getByLabel('QA level').selectOption({ label: 'All' });
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.locator('.access .tag')).toHaveText(['PRs none', 'QA all']);
  await expect(panel).toContainText('Customized');
  // The roster's row says so too.
  await expect(row).toContainText('Custom access');

  await panel.getByRole('button', { name: "Remove someone's exceptions" }).click();
  await panel.getByRole('alert').getByRole('button', { name: 'Remove' }).click();
  await expect(panel).toContainText('Role default');
  await panel.getByRole('button', { name: 'Close' }).click();
  const log = await history(page);
  await expect(log).toContainText("tester set someone's exceptions: PRs none, QA all");
  await expect(log).toContainText("tester removed someone's exceptions: they follow their roles");
});

test('a QA sees their QA work and the issues their rule lists, and nothing else', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ann', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login?next=/qa');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  await expect(page.getByRole('navigation', { name: 'Pages' }).getByRole('link')).toHaveText([
    // A QA alone: their Test bench is home, and counts their tests that wait; no Today nor PRs; Releases and Ideas; the project.
    'Test bench, 2 to act on now',
    'Pulse',
    'Builds',
    'Releases',
    'Showcase',
    'Ideas',
    'Board',
    'Epics and milestones',
    'Crashes',
    'Tasks',
  ]);
  await expect(page.getByRole('link', { name: 'Team: who signs in, the Team Focus, who sees what' })).toHaveCount(0);
  // Her Test bench: her issues only, not the one with no QA named, nor qa-ben's.
  await expect(page.locator('main')).not.toContainText('Inventory search');
  await expect(page.locator('main')).not.toContainText('Minimap zoom');
  const stage = (name: string) =>
    page.locator('section.stage', { has: page.getByRole('heading', { name, exact: true }) });
  // Ready: its fix, merged before the nightly, which carries it; her PR level shows no PR, the fix comes along.
  const ready = stage('Ready to test').locator('.row', { hasText: 'Chat tabs keep their order' });
  await expect(ready).toContainText('PR #60');
  await expect(ready).toContainText('in nightly-2026.11.28');
  // Its fix's How to test steps, folded until opened, each with what to expect.
  await ready.getByText('How to test: 2 steps, from PR #60').click();
  await expect(ready.locator('.bench-steps li').first()).toContainText('Open three chat tabs');
  await expect(ready.locator('.bench-steps li').first()).toContainText(
    'Expect: they show in the order you opened them.',
  );
  // No steps from its author; the Hub's, once qa-steps.spec has drafted them.
  await expect(stage('Not in a build yet')).toContainText(/PR #61 gives no test steps|drafted by the Hub from PR #61/);
  await expect(stage('Not in a build yet')).toContainText('Cloud shadows render');
  await expect(stage('Coming your way')).toContainText('Teleport to a landmark');
  await expect(
    page.getByRole('region', { name: 'Latest builds' }).getByRole('link', { name: /windows\.zip/ }),
  ).toBeVisible();
  // The team's lists, a tab away.
  await page.getByRole('group', { name: 'Whose tests' }).getByText('Team', { exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Team' })).toBeChecked();
  await expect(page.locator('.qa-people')).toContainText('qa-ann');

  // Pulse: what her rule leaves something in (her crash label: the board), Releases (everyone's), and no PR tile.
  await page.getByRole('link', { name: 'Pulse', exact: true }).click();
  const tiles = page.locator('.tiles .tile .tile-head span:first-child');
  await expect(tiles).toHaveText(['main and builds', 'Releases', 'Board', 'Milestones', 'Crashes this week', 'Latest']);
  // Her You tile opens her home, the QA page.
  await expect(page.locator('.tile.you')).toContainText('Open Test bench');
});

test('a planner adds a sign-in team, changes its role and removes it', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  const pane = await team(page, 'Sign-in');
  const teams = pane.locator('.rules').first();
  await expect(teams.locator('li')).toHaveCount(2);
  // The config's teams, added at start, are changed here like any other.
  await expect(teams.locator('li').first()).toContainText('Devs · added by hub.config.yaml');
  await expect(pane.getByRole('button', { name: 'Remove the Devs team' })).toBeVisible();

  await pane.getByRole('button', { name: 'Add a team' }).click();
  // The teams already listed are not offered again.
  await expect(pane.getByLabel('Team', { exact: true }).locator('option')).toHaveText([
    'Pick a team',
    'Docs',
    'QA Mac',
  ]);
  await pane.getByLabel('Team', { exact: true }).selectOption({ label: 'QA Mac' });
  // The Hub's roles only.
  await expect(pane.getByLabel('Role', { exact: true }).locator('option')).toHaveText([
    'Planner',
    'Maintainer',
    'Dev',
    'QA',
    'Community',
    'Contributor',
  ]);
  await pane.getByLabel('Role', { exact: true }).selectOption({ label: 'QA' });
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  const mac = teams.locator('li', { hasText: 'QA Mac' });
  await expect(mac).toContainText('added by tester');
  await expect(mac.locator('.tag')).toHaveText('QA');
  const roles = pane.locator('.access-table tbody tr');
  await pane.getByRole('link', { name: 'Access', exact: true }).click();
  await expect(roles.filter({ has: page.locator('b', { hasText: /^QA$/ }) })).toContainText('team QA, team QA Mac');
  await pane.getByRole('link', { name: 'Sign-in', exact: true }).click();

  await pane.getByRole('button', { name: "Change the QA Mac team's role" }).click();
  await pane.getByLabel('Role', { exact: true }).selectOption({ label: 'Contributor' });
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(mac.locator('.tag')).toHaveText('Contributor');

  await pane.getByRole('button', { name: 'Remove the QA Mac team' }).click();
  await pane.getByRole('alert').getByRole('button', { name: 'Remove' }).click();
  await expect(teams.locator('li')).toHaveCount(2);
  const log = await history(page);
  await expect(log).toContainText('tester removed the sign-in team QA Mac (contributor)');
  await expect(log).toContainText('tester added the sign-in team QA Mac, as qa');
});

test('a planner lets someone outside the teams sign in by their login, offers them an issue, then takes them off', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  const pane = await team(page, 'Sign-in');
  await expect(pane.getByText('Nobody yet.')).toBeVisible();
  await pane.getByRole('button', { name: 'Add a login' }).click();
  await expect(pane.getByLabel('Role', { exact: true })).toHaveValue('contributor');
  await pane.getByLabel('GitHub login').fill('nobody-here');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(pane.getByText('GitHub has no user nobody-here')).toBeVisible();
  await pane.getByLabel('GitHub login').fill('@cleo');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  // As GitHub spells it.
  const cleo = pane.locator('.rules li', { has: page.locator('b', { hasText: /^Cleo$/ }) });
  await expect(cleo).toContainText('added by tester');
  await expect(cleo.locator('.tag')).toHaveText('Contributor');
  await pane.getByRole('link', { name: 'Access', exact: true }).click();
  const role = pane.locator('.access-table tbody tr', { has: page.locator('b', { hasText: /^Contributor$/ }) });
  await expect(role).toContainText('· Cleo');
  await expect(pane.getByLabel('Contributor: PRs')).toHaveValue('mine');
  await expect(pane.getByLabel('Contributor: QA')).toHaveValue('none');

  // They sign in, and see only their own.
  const theirs = await browser.newContext();
  await theirs.addCookies([{ name: 'e2e-as', value: 'Cleo', url: 'http://localhost:18087' }]);
  const them = await theirs.newPage();
  await them.goto('/auth/login');
  await expect(them.locator('.live')).toHaveAttribute('data-socket', 'live');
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
  // Folded with nothing offered, before any offer: a new offer opens it again. Folded once
  // the offer has reached this page over the websocket, it would stay folded, as it should.
  await them.getByRole('button', { name: 'Fold Offered to you', expanded: true }).click();
  await expect(them.getByText('Nothing offered to you yet.')).toBeHidden();

  // A planner offers them an issue, they claim it: theirs, in their Today, until the planner releases it.
  // A planner's Contribute is their Offers, under the Control room.
  await page.goto('/contribute');
  await expect(page).toHaveURL(/\/plan\/offers$/);
  // Each contributor's section is named by their avatar and name.
  const theirSection = page.locator('section', { has: page.getByRole('heading', { name: 'Cleo', exact: true }) });
  await theirSection.getByLabel('An issue to offer Cleo').selectOption({ label: '#902 Weather menu (Todo)' });
  await theirSection.getByRole('button', { name: 'Offer', exact: true }).click();
  await expect(theirSection).toContainText('offered by tester');
  const fold = (expanded: boolean) => them.getByRole('button', { name: 'Fold Offered to you', expanded });
  // Live, over the websocket: the offer opens it with no reload, and it stays open after one.
  await expect(them.locator('li', { hasText: 'Weather menu' })).toBeVisible();
  await expect(fold(true)).toBeVisible();
  await them.reload();
  await expect(fold(true)).toBeVisible();
  // Folded with the offer in it, it stays folded.
  await fold(true).click();
  await them.reload();
  await expect(them.getByRole('heading', { name: 'Claimed by you' })).toBeVisible();
  await expect(fold(false)).toBeVisible();
  await fold(false).click();
  await them.locator('li', { hasText: 'Weather menu' }).getByRole('button', { name: 'Claim #902' }).click();
  await expect(them.getByText('Nothing offered to you yet.')).toBeVisible();
  const claimedByThem = them.locator('section', { has: them.locator('h2', { hasText: 'Claimed by you' }) });
  await expect(claimedByThem.locator('li', { hasText: 'Weather menu' })).toContainText('claimed');
  await them.goto('/today');
  await expect(them.locator('li', { hasText: 'Weather menu' })).toContainText('Start it');
  await page.reload();
  await expect(theirSection).toContainText('Nothing offered to Cleo yet.');
  // A planner's Release asks first: it can't be undone as theirs.
  await theirSection.getByRole('button', { name: 'Release #902' }).click();
  await theirSection.getByRole('alert').getByRole('button', { name: 'Release' }).click();
  await expect(theirSection).toContainText('offered by tester');
  // A withdrawal says so, with Undo for a few seconds.
  await theirSection.getByRole('button', { name: 'Withdraw #902' }).click();
  await expect(theirSection).toContainText('Nothing offered to Cleo yet.');
  await expect(theirSection.getByRole('status')).toContainText('Withdrawn: #902');
  await theirSection.getByRole('status').getByRole('button', { name: 'Undo' }).click();
  await expect(theirSection).toContainText('offered by tester');
  await theirSection.getByRole('button', { name: 'Withdraw #902' }).click();
  await expect(theirSection).toContainText('Nothing offered to Cleo yet.');
  await them.goto('/contribute');
  await expect(them.getByText('Nothing offered to you yet.')).toBeVisible();
  await expect(them.getByText('No open pull request.')).toBeVisible();

  // Their assigned labels, set in their sheet, offer them the Todo issues carrying one.
  const roster = await team(page, 'People');
  await roster.locator('.team-row[title="@Cleo"]').click();
  const panel = page.getByRole('dialog', { name: 'Cleo' });
  await panel.getByRole('button', { name: 'Assign labels and epics to Cleo' }).click();
  await panel.getByRole('combobox', { name: 'Add a label' }).fill('good first issue');
  await panel.getByRole('combobox', { name: 'Add a label' }).press('Enter');
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('list', { name: "Cleo's assigned labels and epics" })).toContainText('good first issue');
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(roster.locator('.team-row', { hasText: 'Cleo' })).toContainText('good first issue');
  await expect(async () => {
    await them.reload();
    await expect(them.locator('li', { hasText: 'Tooltip typo in the map' })).toContainText('matches good first issue', {
      timeout: 1000,
    });
  }).toPass({ timeout: 10_000 });
  await pane.getByRole('link', { name: 'Sign-in', exact: true }).click();

  await pane.getByRole('button', { name: 'Take Cleo off the list' }).click();
  await pane.getByRole('alert').getByRole('button', { name: 'Take them off' }).click();
  await expect(pane.getByText('Nobody yet.')).toBeVisible();
  const log = await history(page);
  await expect(log).toContainText('tester no longer lets Cleo sign in (contributor)');
  await expect(log).toContainText('tester let Cleo sign in, as contributor');
  await expect(log).toContainText("tester set cleo's assigned labels and epics: good first issue");
  // Signed out at once.
  expect((await them.request.get('/api/me')).status()).toBe(401);
  await theirs.close();
});

test("the Access tab fits a phone: its table scrolls in its box, the page doesn't pan", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/auth/login?next=/plan/team/access');
  await expect(page.locator('.plan-table')).toBeVisible();
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wide).toBe(0);
});

test('an Access change says Saved, with Undo for a few seconds', async ({ page }) => {
  await page.goto('/auth/login?next=/plan/team/access');
  const pane = page.getByRole('region', { name: 'Team' });
  const level = pane.getByLabel('Maintainer: QA');
  const was = await level.inputValue();
  await level.selectOption(was === 'none' ? 'mine' : 'none');
  const saved = pane.getByRole('status').filter({ hasText: 'Saved: what the Maintainer role sees.' });
  await expect(saved).toBeVisible();
  await saved.getByRole('button', { name: 'Undo' }).click();
  await expect(level).toHaveValue(was);
  await expect(saved).toBeHidden();
});
