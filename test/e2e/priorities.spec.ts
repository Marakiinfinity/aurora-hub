// Priorities, on the Team page: a planner sets the Focus (a label and a
// milestone, Focus only tried in the preview), puts the reviews first and
// gives two people areas sharing a label and an epic in their side panels;
// Today says so, with each row's reason, and lists the epic in Your epics.
// Then devs are offered the open issues of their areas: one claimed from a dev's Today.
// Then a planner names reviewers: someone who isn't one gets no PR to review, a contributor's PR is their reviewer's.
// Then a planner gives a reviewer a weekly review duty: Today shows their PRs to review apart from their issues, in
// the duty's order, with the week's count; "up to" keeps that many, none once reached until a review is deleted;
// the roster and the Control room count the week.
// Last, a planner highlights an issue for one person and a PR for themselves: the issue joins the named person's Up
// next with Claim and moves there; the PR only gets its star, under the Urgent issue that pulses; both are listed on
// the Team page until removed.

import { createHmac } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';

/** test/e2e/serve.ts `E2E_SECRET`: what a GitHub webhook is signed with. */
const WEBHOOK_SECRET = 'e2e-webhook-secret';
/** Today's line on how it is ordered. */
const order = (page: Page) => page.locator('.today-order');

test('a planner sets the Focus, reviews first and the Areas, and Today follows them', async ({ page, browser }) => {
  await page.goto('/auth/login?next=/today');
  await expect(page.locator('.live')).toHaveText('Live');
  await expect(order(page)).toContainText('Priority, then time waiting');

  // Today's order line leads to the Team page, the Focus at its top.
  await order(page).getByRole('link', { name: 'Team' }).click();
  await expect(page).toHaveURL(/\/plan\/team$/);
  const pane = page.getByRole('region', { name: 'Team' });
  await expect(pane.locator('.focus-now')).toContainText('No Focus');
  await pane.getByRole('button', { name: 'Set a Focus' }).click();
  await pane.getByLabel('A label').fill('bug');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByLabel('Kind').selectOption({ label: 'Milestone' });
  await pane.getByLabel('A milestone').selectOption({ label: '1.0 Release' });
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  await pane.getByLabel('Kind').selectOption({ label: 'Label' });
  await pane.getByLabel('A label').fill('render');
  await pane.getByRole('button', { name: 'Add', exact: true }).click();
  // Three at most.
  await expect(pane.getByText('3 at most: remove one to add another.')).toBeVisible();
  await pane.getByRole('button', { name: 'Move render up' }).click();
  await pane.getByRole('button', { name: 'Remove bug' }).click();
  await expect(pane.locator('.label-edit li')).toHaveText([/^1Label\s*render/, /^2Milestone\s*1\.0 Release/]);
  await expect(pane.locator('.preview')).toContainText('board issues in Todo, epics left out');
  // Focus only: the rest is counted; Focus first again, it only orders.
  await pane.getByText('Focus only: only what it names shows').click();
  await expect(pane.locator('.preview')).toContainText('left out by Focus only');
  await pane.getByText('Focus first: it comes first').click();
  await expect(pane.locator('.preview')).not.toContainText('left out by Focus only');
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(pane.getByRole('list', { name: 'The Focus' }).locator('li')).toHaveText(['render', '1.0 Release']);
  await expect(pane.locator('.focus-now')).toContainText('Focus first');
  await pane.getByLabel(/^Reviews before new work/).click();
  await expect(pane.getByLabel(/^Reviews before new work/)).toBeChecked();

  // Areas, in each person's side panel: two people may share a label or an epic, it is marked.
  const open = async (login: string) => {
    await pane.getByRole('button', { name: `Open ${login}` }).click();
    return page.getByRole('dialog', { name: login });
  };
  let panel = await open('tester');
  await panel.getByRole('button', { name: 'Give tester areas' }).click();
  await panel.getByLabel('Add a label').fill('ui');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  // An epic, picked among the board's open epics by its title; once added, the picker no longer offers it.
  await expect(panel.getByLabel('Add an epic').locator('option')).toHaveText(['Add an epic', '#903 1.0 HUDs']);
  await panel.getByLabel('Add an epic').selectOption({ label: '#903 1.0 HUDs' });
  await panel.getByRole('button', { name: 'Add the epic' }).click();
  await expect(panel.getByRole('list', { name: 'Their epics' }).locator('li')).toHaveText([/^#903 1\.0 HUDs$/]);
  await expect(panel.getByLabel('Add an epic').locator('option')).toHaveText(['Add an epic']);
  await expect(panel.getByRole('button', { name: 'Add the epic' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('list', { name: "tester's areas" }).locator('li')).toHaveText(['ui', '#903 1.0 HUDs']);
  await panel.getByRole('button', { name: 'Close' }).click();
  panel = await open('someone');
  await panel.getByRole('button', { name: 'Give someone areas' }).click();
  await panel.getByLabel('Add a label').fill('UI');
  await panel.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(panel.locator('.label-edit li', { hasText: 'UI' })).toContainText("tester's too");
  await panel.getByLabel('Add an epic').selectOption({ label: '#903 1.0 HUDs' });
  await panel.getByRole('button', { name: 'Add the epic' }).click();
  await expect(panel.getByRole('list', { name: 'Their epics' }).locator('li')).toContainText(["tester's too"]);
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('list', { name: "someone's areas" }).locator('li')).toHaveText([
    "UI (tester's too)",
    "#903 1.0 HUDs (tester's too)",
  ]);
  await panel.getByRole('button', { name: 'Close' }).click();
  // The roster marks the shared label on both rows.
  await expect(
    pane
      .locator('.team-table tr', { has: page.getByRole('button', { name: 'Open someone' }) })
      .locator('.tag.tone-amber'),
  ).toHaveText([/^UI, someone else's too$/, /^#903, someone else's too$/]);
  await expect(
    pane
      .locator('.team-table tr', { has: page.getByRole('button', { name: 'Open tester' }) })
      .locator('.tag.tone-amber'),
  ).toHaveText([/^ui, someone else's too$/, /^#903, someone else's too$/]);

  // Every change in the history tab.
  await pane.getByRole('link', { name: 'History', exact: true }).click();
  await expect(pane.locator('.history')).toContainText(
    /tester set the Focus: render, 1\.0 Release until \d{4}-\d\d-\d\d \d\d:\d\d UTC \(Focus first\)/,
  );

  // Saved as it changes: ticked once the page holds it.
  await expect(pane.locator('.history')).toContainText('tester put the reviews before new work');
  await expect(pane.locator('.history')).toContainText('tester set their areas: ui, #903');
  await expect(pane.locator('.history')).toContainText("tester set someone's areas: UI, #903");

  // Today follows: the Focus, then their areas; the PRs to review up next first, the urgent issue by its Priority.
  await page.goto('/today');
  await expect(order(page)).toContainText('the Focus (render, 1.0 Release), your areas');
  const next = page.locator('section.stage', {
    has: page.getByRole('heading', { name: 'Up next', exact: true }),
  });
  await expect(next.locator('.row', { hasText: '#45' })).toContainText('PR review');
  await expect(next.locator('.row', { hasText: 'Fog in busy regions' })).toContainText('Urgent');

  // Their area epic in Your epics, beside: how far it is and what is left to take; a row opens on what moves, and leads to its page.
  const epics = page.getByRole('region', { name: 'Your epics' });
  const hud = epics.getByRole('button', { name: '1.0 HUDs: 0 to take' });
  await expect(hud).toContainText('20/27 closed');
  await hud.click();
  await expect(hud).toHaveAttribute('aria-expanded', 'true');
  await expect(epics.locator('.my-epic-chip')).toHaveText(['1 in progress']);
  await epics.getByRole('link', { name: 'Open the epic' }).click();
  await expect(page).toHaveURL(/\/epic\/903$/);

  // Offered to devs: the open issue of their area at the end of someone's Up next, claimed from its row
  // (someone, not the tester: the Board's Mine in browse.spec is the tester's).
  await page.goto('/plan/team');
  const offers = page.getByLabel(/^Offer issues in their areas to devs/);
  await expect(offers).not.toBeChecked();
  await offers.click();
  await expect(offers).toBeChecked();
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const theirs = await dev.newPage();
  await theirs.goto('/auth/login?next=/today');
  const theirNext = theirs.locator('section.stage', {
    has: theirs.getByRole('heading', { name: 'Up next', exact: true }),
  });
  const shortcuts = theirNext.locator('.row', { hasText: 'Keyboard shortcuts list' });
  await expect(shortcuts.locator('.row-sub')).toHaveText(/^Unassigned\s*UI$/);
  await expect(theirNext.locator('.row').last()).toContainText('Keyboard shortcuts list');
  await shortcuts.getByRole('button', { name: 'Claim #932' }).click();
  await expect(shortcuts).toContainText('Start it');
  await expect(shortcuts.getByRole('button', { name: 'Claim #932' })).toHaveCount(0);
  await dev.close();
  await offers.click();
  await expect(offers).not.toBeChecked();
});

test('a planner names reviewers and a reviewer of record, and Up next follows them', async ({ page }) => {
  const panel = async (login: string) => {
    await page.goto('/plan/team');
    await page.getByRole('button', { name: `Open ${login}` }).click();
    return page.getByLabel('Reviews PRs');
  };
  const next = page.locator('section.stage', { has: page.getByRole('heading', { name: 'Up next', exact: true }) });
  const outside = next.locator('.row', { hasText: 'an outside PR with half a description' });

  // Someone else is the reviewer: the tester, who isn't, is suggested no PR, and told why.
  await page.goto('/auth/login?next=/today');
  await expect(outside).toContainText('Review it');
  const someone = await panel('someone');
  await expect(someone).not.toBeChecked();
  await someone.click();
  await expect(someone).toBeChecked();
  await expect(page.locator('.team-table tr', { hasText: 'someone' }).locator('.team-reviewer')).toHaveText('Reviewer');
  await page.goto('/today');
  await expect(page.locator('.review-notes')).toHaveText(
    'No PRs suggested to review: the planners named the reviewers.',
  );
  await expect(outside).toHaveCount(0);

  // The tester, the visitor's reviewer of record: the visitor's PR is theirs alone, said so (opened today).
  const tester = await panel('tester');
  await tester.click();
  await expect(tester).toBeChecked();
  await page.getByLabel("A contributor's GitHub login").fill('Visitor');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByLabel("tester's contributors")).toHaveText('visitor');
  await page.goto('/today');
  await expect(outside).toContainText('Review it: your contributor');
  await expect(outside).toContainText('yours alone for 5 more days');
  await expect(page.locator('.review-notes')).toHaveCount(0);

  for (const login of ['tester', 'someone']) {
    const box = await panel(login);
    await box.click();
    await expect(box).not.toBeChecked();
  }
});

test('a planner gives a reviewer a weekly review duty, and Today, the roster and the Control room follow', async ({
  page,
}) => {
  const open = async () => {
    await page.goto('/plan/team');
    await page.getByRole('button', { name: 'Open tester' }).click();
  };
  const duty = page.getByRole('group', { name: "tester's weekly review duty" });
  const next = page.locator('section.stage', { has: page.getByRole('heading', { name: 'Up next', exact: true }) });
  const heads = next.locator('.duty-head h3');
  const reviews = next.locator('section', { has: page.getByRole('heading', { name: 'PRs to review' }) });

  await page.goto('/auth/login?next=/plan/team');
  // Whether the team puts reviews before new work (the first test may have): "up to" follows it.
  const teamFirst = await page.getByLabel(/^Reviews before new work/).isChecked();
  // An issue of the tester's that isn't Urgent: #902, highlighted for them, joins their Up next.
  const origin = new URL(page.url()).origin;
  const lit = await page.request.put('/api/highlights/902', { data: { for: ['tester'] }, headers: { origin } });
  expect(lit.status()).toBe(204);
  // A reviewer without a duty: Up next as before, one list.
  await open();
  await page.getByLabel('Reviews PRs').click();
  await expect(duty.getByLabel('None')).toBeChecked();
  await page.goto('/today');
  await expect(next.locator('.row', { hasText: 'Review it' }).first()).toBeVisible();
  await expect(heads).toHaveCount(0);

  // As many as they can: the PRs to review first, apart, with the week's count.
  await open();
  await duty.getByText('As many as they can').click();
  await expect(duty.getByLabel('As many as they can')).toBeChecked();
  await expect(page.locator('.duty-week')).toHaveText('0 this week');
  await page.goto('/today');
  await expect(heads).toHaveText(['PRs to review', 'Issues']);
  await expect(reviews.locator('.duty-pill')).toHaveText('0 this week');
  await expect(reviews.locator('.row', { hasText: 'a PR nobody reviews yet' })).toContainText('Review it');
  const all = await reviews.locator('.row').count();
  expect(all).toBeGreaterThan(1);

  // At least 20: first until 20 are reviewed this week.
  await open();
  await duty.getByText('At least').click();
  await page.getByLabel('PRs a week').fill('20');
  await page.getByLabel('PRs a week').press('Enter');
  await expect(page.locator('.duty-week')).toHaveText('0 of 20 this week');
  await page.goto('/today');
  await expect(heads).toHaveText(['PRs to review', 'Issues']);
  await expect(reviews.locator('.duty-pill')).toHaveText('0 of 20 this week');

  // Up to 1: one PR suggested, the team's order (reviews among new work: issues first).
  await open();
  await duty.getByText('Up to').click();
  await page.getByLabel('PRs a week').fill('1');
  await page.getByLabel('PRs a week').blur();
  await expect(page.locator('.duty-week')).toHaveText('0 of 1 this week');
  // A count out of range is refused before it is sent.
  await page.getByLabel('PRs a week').fill('0');
  await expect(page.getByLabel('PRs a week')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('PRs a week').fill('1');
  await expect(page.locator('.team-table tr', { hasText: 'tester' }).locator('.team-week')).toHaveText(
    'up to 1 · 0 this week',
  );
  await page.goto('/today');
  await expect(reviews.locator('.duty-pill')).toHaveText('0 of 1 this week');
  await expect(reviews.locator('.row')).toHaveCount(1);
  await expect(heads).toHaveText(teamFirst ? ['PRs to review', 'Issues'] : ['Issues', 'PRs to review']);
  // The Urgent issue stays above both lists.
  await expect(next.locator('.rows').first().locator('.row').first()).toContainText('Fog in busy regions');

  // The Control room's team load counts the week.
  await page.goto('/plan');
  const load = page.locator('.plan-load-table', {
    has: page.getByRole('columnheader', { name: 'Reviews', exact: true }),
  });
  await expect(load.locator('tr', { hasText: 'tester' }).locator('td').last()).toHaveText('0 of 1');

  // A review of theirs this week, on a PR since merged (#4990, none of the open fixtures, so the
  // other tests' PRs don't move): up to 1 is reached, no PR is suggested until Monday.
  const review = (action: 'created' | 'deleted', delivery: string) => {
    const body = JSON.stringify({
      action,
      issue: { number: 4990, pull_request: { url: 'x' } },
      comment: {
        id: 4990001,
        user: { login: 'tester' },
        created_at: new Date().toISOString(),
        body: '## Review\n\n**Verdict: ✅ ready to merge**',
      },
      repository: { id: 1000001, name: 'Aurora-Viewer', owner: { login: 'Aurora-Viewer' }, default_branch: 'main' },
    });
    return page.request.post('/api/github/webhook', {
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'issue_comment',
        'x-github-delivery': delivery,
        'x-hub-signature-256': `sha256=${createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex')}`,
      },
      data: body,
    });
  };
  expect((await review('created', 'e2e-duty-review')).status()).toBe(202);
  await page.goto('/today');
  await expect(reviews.locator('.duty-pill')).toHaveText('1 of 1 this week', { timeout: 10_000 });
  await expect(reviews.locator('.duty-note')).toHaveText(
    'Your weekly review duty is reached: more PRs are suggested on Monday',
  );
  await expect(reviews.locator('.row')).toHaveCount(0);
  await page.goto('/plan/team');
  await expect(page.locator('.team-table tr', { hasText: 'tester' }).locator('.team-week')).toHaveText(
    'up to 1 · 1 this week',
  );
  await page.goto('/plan');
  await expect(load.locator('tr', { hasText: 'tester' }).locator('td').last()).toHaveText('1 of 1');
  // The review deleted on GitHub: it no longer counts, a PR is suggested again.
  expect((await review('deleted', 'e2e-duty-unreview')).status()).toBe(202);
  await page.goto('/today');
  await expect(reviews.locator('.duty-pill')).toHaveText('0 of 1 this week', { timeout: 10_000 });
  await expect(reviews.locator('.row')).toHaveCount(1);

  // Taken off the reviewers, the duty goes with them.
  await open();
  await page.getByLabel('Reviews PRs').click();
  await expect(page.getByLabel('Reviews PRs')).not.toBeChecked();
  await expect(duty).toHaveCount(0);
  expect((await page.request.delete('/api/highlights/902', { headers: { origin } })).status()).toBe(204);
});

test('a planner highlights an issue for someone and a PR for themselves, and Today and the Team page follow', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login?next=/board');
  await expect(page.locator('.live')).toHaveText('Live');
  const board = page.locator('section.card', { has: page.locator('h2', { hasText: /^Board$/ }) });
  await board.getByRole('button', { name: /^Todo/ }).click();
  // On the Board every Urgent issue pulses; the others don't.
  await expect(board.locator('.row', { hasText: '#901' })).toHaveClass(/\burgent moving\b/);
  await expect(board.locator('.row', { hasText: '#930' })).not.toHaveClass(/\burgent\b/);

  // #930, nobody on it, for someone alone, with a note; the picker offers only people on the team.
  await board.getByRole('button', { name: 'Highlight #930' }).click();
  let popup = page.getByRole('dialog', { name: 'Highlight #930' });
  await expect(popup).toContainText('0 highlighted');
  await expect(popup.getByRole('button', { name: 'Everyone' })).toHaveAttribute('aria-pressed', 'true');
  await popup.getByLabel('Note').fill('Small one before the release');
  await popup.getByRole('button', { name: 'Some people' }).click();
  // Nobody named yet: nothing to save.
  await expect(popup.getByRole('button', { name: /^Save/ })).toBeDisabled();
  await popup.getByLabel('Add a person').fill('some');
  await page
    .getByRole('listbox', { name: 'People who can see #930' })
    .getByRole('option', { name: /someone/ })
    .click();
  await expect(popup.locator('.hp-person')).toHaveText([/someone\s*Dev/]);
  // The list closes once someone is picked, so it never covers Save.
  await expect(page.getByRole('listbox', { name: 'People who can see #930' })).toHaveCount(0);
  // Laid over the page: the Board's card never cuts it off.
  await expect(popup.getByRole('button', { name: /^Save/ })).toBeInViewport({ ratio: 1 });
  await popup.getByRole('button', { name: /^Save/ }).click();
  await expect(popup).toHaveCount(0);
  await expect(board.getByRole('button', { name: 'Edit the highlight of #930' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  // Someone's Up next: the issue joins it, unassigned with Claim, starred and moving (their only highlight).
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const theirs = await dev.newPage();
  await theirs.goto('/auth/login?next=/today');
  const theirNext = theirs.locator('section.stage', {
    has: theirs.getByRole('heading', { name: 'Up next', exact: true }),
  });
  const typo = theirNext.locator('.row', { hasText: 'Tooltip typo in the map' });
  await expect(typo.locator('.row-reason')).toHaveText('Unassigned');
  await expect(typo.getByRole('img', { name: 'highlighted' })).toHaveAttribute(
    'title',
    'Highlighted: Small one before the release',
  );
  await expect(typo.getByRole('button', { name: 'Claim #930' })).toBeVisible();
  await expect(typo).toHaveClass(/\bmoving\b/);
  // Not a planner: no star to change it.
  await expect(typo.getByRole('button', { name: /highlight of #930/ })).toHaveCount(0);
  await dev.close();

  // Not for the tester: not in their Up next.
  await page.goto('/today');
  const next = page.locator('section.stage', { has: page.getByRole('heading', { name: 'Up next', exact: true }) });
  await expect(next.locator('.row', { hasText: '#45' })).toBeVisible();
  await expect(next.locator('.row', { hasText: 'Tooltip typo in the map' })).toHaveCount(0);

  // Urgent #901 in their Up next: red, with the alert icon, and pulsing.
  const fog = next.locator('.row', { hasText: '#901' });
  await expect(fog).toHaveClass(/\burgent\b/);
  await expect(fog).toHaveClass(/\bmoving\b/);
  await expect(fog.locator('.tabler-icon-alert-circle-filled')).toBeVisible();

  // PR #45, from the tester's Today, for themselves alone: starred, but still, below the Urgent issue that moves.
  const review = next.locator('.row', { hasText: '#45' });
  await expect(review).not.toHaveClass(/\bmoving\b/);
  await review.getByRole('button', { name: 'Highlight #45' }).click();
  popup = page.getByRole('dialog', { name: 'Highlight #45' });
  await expect(popup).toContainText('1 highlighted');
  await popup.getByRole('button', { name: 'Some people' }).click();
  await popup.getByLabel('Add a person').fill('tester');
  // The people load with the popup: Enter picks only once they are listed.
  await expect(popup.getByRole('option', { name: /^tester/ })).toBeVisible();
  await popup.getByLabel('Add a person').press('Enter');
  await popup.getByLabel('Add a person').press('Control+Enter');
  await expect(popup).toHaveCount(0);
  await expect(review.getByRole('img', { name: 'highlighted' })).toHaveAttribute('title', 'Highlighted');
  await expect(review).not.toHaveClass(/\bmoving\b/);
  await expect(fog).toHaveClass(/\bmoving\b/);

  // The Team page lists both, newest first; #930 opened again and given to everyone; then both removed.
  await page.goto('/plan/team');
  const listed = page.getByRole('list', { name: 'Highlighted' }).locator('li');
  await expect(listed).toHaveText([
    /^PR #45 feat\(audio\): a PR nobody reviews yet · for tester · by tester/,
    /^#930 Tooltip typo in the map · Small one before the release · for someone · by tester/,
  ]);
  await page.goto('/board');
  await board.getByRole('button', { name: /^Todo/ }).click();
  await board.getByRole('button', { name: 'Edit the highlight of #930' }).click();
  popup = page.getByRole('dialog', { name: 'Highlight #930' });
  await expect(popup.getByLabel('Note')).toHaveValue('Small one before the release');
  await popup.getByRole('button', { name: 'Everyone' }).click();
  await popup.getByRole('button', { name: /^Save/ }).click();
  await page.goto('/plan/team');
  await expect(listed.filter({ hasText: '#930' })).toContainText('for everyone');
  await page.getByRole('button', { name: 'Remove the highlight of #930' }).click();
  await page.getByRole('button', { name: 'Remove the highlight of #45' }).click();
  await expect(page.locator('.team-highlighted')).toContainText('Nothing highlighted.');
});
