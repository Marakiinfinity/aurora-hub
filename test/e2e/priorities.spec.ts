// Priorities, on the Team page: a planner sets the Team Focus (a label and a
// milestone, Team Focus only tried in the preview), puts the reviews first and
// assigns two people labels and an epic, shared, in their sheets;
// Today says so, with each row's reason, and lists the epic in Your epics.
// Then devs are offered the open issues of their assigned labels: one claimed from a dev's Today.
// Then a planner names reviewers: someone who isn't one gets no PR to review, a contributor's PR is their reviewer's.
// Then a planner gives a reviewer a weekly review duty: Today shows their PRs to review apart from their issues, in
// the duty's order, with the week's count; a Limit keeps that many, none once reached until a review is deleted;
// the roster and the Control room count the week.
// Last, a planner highlights an issue for one person and a PR for themselves: the issue joins the named person's Up
// next with Claim and moves there; the PR only gets its star, under the Urgent issue that pulses; both are listed on
// the Team page's Highlighted card until removed.
// And the highlight bar of the PR page and the side panels: set, narrowed, widened only when asked, removed with
// Undo; nothing for anyone but a planner. Under it, Who sees it: a PR's author, who could come across an issue
// through their Areas, and, highlighted for them, where it stands in their queue.

import { createHmac } from 'node:crypto';
import { expect, type Page, type Request, test } from '@playwright/test';
import { cardOf } from './cards.js';

/** test/e2e/serve.ts `E2E_SECRET`: what a GitHub webhook is signed with. */
const WEBHOOK_SECRET = 'e2e-webhook-secret';
/** Today's line on how it is ordered. */
const order = (page: Page) => page.locator('.today-order');

test('a planner sets the Team Focus, reviews first and the assigned labels, and Today follows them', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login?next=/today');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  await expect(order(page)).toContainText('Priority, then time waiting');

  // Today's order line leads to the Team page, the Team Focus in its Priorities.
  await order(page).getByRole('link', { name: 'Team' }).click();
  await expect(page).toHaveURL(/\/plan\/team$/);
  const pane = page.getByRole('region', { name: 'Team' });
  const focus = pane.locator('.group-row', { hasText: 'Team Focus' }).first();
  await expect(focus).toContainText('Not set');
  await pane.getByRole('button', { name: 'Set the Team Focus' }).click();
  // Each kind is picked from a list that filters as you type; Enter or a click adds it at once.
  await pane.getByRole('combobox', { name: 'A label' }).fill('bug');
  await pane.getByRole('combobox', { name: 'A label' }).press('Enter');
  await pane.getByLabel('Kind').selectOption({ label: 'Milestone' });
  await pane.getByRole('combobox', { name: 'A milestone' }).click();
  await pane.getByRole('listbox', { name: 'A milestone' }).getByRole('option', { name: '1.0 Release' }).click();
  await pane.getByLabel('Kind').selectOption({ label: 'Label' });
  // A label no issue or PR carries yet can be typed and added too.
  await pane.getByRole('combobox', { name: 'A label' }).fill('render');
  await pane.getByRole('combobox', { name: 'A label' }).press('Enter');
  // Three at most.
  await expect(pane.getByText('3 at most: remove one to add another.')).toBeVisible();
  await pane.getByRole('button', { name: 'Move render up' }).click();
  await pane.getByRole('button', { name: 'Remove bug' }).click();
  await expect(pane.locator('.label-edit li')).toHaveText([/^1Label\s*render/, /^2Milestone\s*1\.0 Release/]);
  await expect(pane.locator('.preview')).toContainText('board issues in Todo, epics left out');
  // Team Focus only: the rest is counted; Team Focus first again, it only orders.
  await pane.getByText('Team Focus only: shows only what it names').click();
  await expect(pane.locator('.preview')).toContainText('left out by Team Focus only');
  await pane.getByText('Team Focus first: ranks first').click();
  await expect(pane.locator('.preview')).not.toContainText('left out by Team Focus only');
  await pane.getByRole('button', { name: 'Save' }).click();
  await expect(pane.getByRole('list', { name: 'The Team Focus' }).locator('li')).toHaveText(['render', '1.0 Release']);
  await expect(focus).toContainText('Ranks first, hides nothing');
  await pane.getByRole('switch', { name: /^Reviews first/ }).click();
  await expect(pane.getByRole('switch', { name: /^Reviews first/ })).toBeChecked();

  // Assigned labels and epics, in each person's sheet: two people may share a label or an epic, it is marked.
  const open = async (login: string) => {
    await pane.locator(`.team-row[title="@${login}"]`).click();
    return page.getByRole('dialog', { name: login });
  };
  let panel = await open('tester');
  await panel.getByRole('button', { name: 'Assign labels and epics to tester' }).click();
  // Every known label shows as soon as the box has the focus; typing filters them.
  const labelBox = panel.getByRole('combobox', { name: 'Add a label' });
  await labelBox.click();
  await expect(panel.getByRole('option', { name: 'ui', exact: true })).toBeVisible();
  await labelBox.fill('u');
  await expect(panel.getByRole('option').first()).toHaveText('ui');
  await panel.getByRole('option', { name: 'ui', exact: true }).click();
  await expect(labelBox).toHaveValue('');
  // Typed again, a label they have is said to be added already, not offered as a new one.
  await labelBox.fill('UI');
  await expect(panel.getByRole('listbox', { name: 'Add a label' })).toContainText('“ui” is already added');
  await expect(panel.getByRole('option', { name: /Add “/ })).toHaveCount(0);
  await labelBox.press('Enter');
  await expect(labelBox).toHaveValue('UI');
  await labelBox.fill('');
  // A second one, dragged above the first by its grip, without removing and adding them again.
  await labelBox.fill('good first');
  await labelBox.press('Enter');
  const labelRows = panel.locator('.label-edit').first().locator('li');
  await expect(labelRows).toHaveText([/^1ui/, /^2good first issue/]);
  const grip = await labelRows.nth(1).locator('.drag-grip').boundingBox();
  const first = await labelRows.nth(0).boundingBox();
  if (!grip || !first) throw new Error('no grip');
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, first.y + 2, { steps: 8 });
  await page.mouse.up();
  await expect(labelRows).toHaveText([/^1good first issue/, /^2ui/]);
  await panel.getByRole('button', { name: 'Move good first issue down' }).click();
  await expect(labelRows).toHaveText([/^1ui/, /^2good first issue/]);
  await panel.getByRole('button', { name: 'Remove good first issue' }).click();
  // An epic, found by its number (or its title); once added, the picker no longer offers it.
  const epicBox = panel.getByRole('combobox', { name: 'Add an epic' });
  await epicBox.fill('903');
  await expect(panel.getByRole('option')).toHaveText(['#903 1.0 HUDs']);
  await epicBox.press('Enter');
  // Numbered after the labels, as Up next ranks them.
  await expect(panel.getByRole('list', { name: 'Their epics' }).locator('li')).toHaveText([/^2#903 1\.0 HUDs$/]);
  await epicBox.click();
  await expect(panel.getByRole('option')).toHaveCount(0);
  await expect(panel.getByRole('listbox', { name: 'Add an epic' })).toHaveText('No other open epic on the board');
  // Escape closes the list, not the sheet.
  await epicBox.press('Escape');
  await expect(panel.getByRole('listbox', { name: 'Add an epic' })).toBeHidden();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('list', { name: "tester's assigned labels and epics" }).locator('li')).toHaveText([
    'ui',
    '#903 1.0 HUDs',
  ]);
  await panel.getByRole('button', { name: 'Close' }).click();
  panel = await open('someone');
  await panel.getByRole('button', { name: 'Assign labels and epics to someone' }).click();
  // Typed in another case, Enter takes the label as GitHub spells it.
  await panel.getByRole('combobox', { name: 'Add a label' }).fill('UI');
  await panel.getByRole('combobox', { name: 'Add a label' }).press('Enter');
  await expect(panel.locator('.label-edit li', { hasText: 'ui' })).toContainText("tester's too");
  await panel.getByRole('combobox', { name: 'Add an epic' }).fill('huds');
  await panel.getByRole('option', { name: '#903 1.0 HUDs' }).click();
  await expect(panel.getByRole('list', { name: 'Their epics' }).locator('li')).toContainText(["tester's too"]);
  await panel.getByRole('button', { name: 'Save' }).click();
  await expect(panel.getByRole('list', { name: "someone's assigned labels and epics" }).locator('li')).toHaveText([
    "ui (tester's too)",
    "#903 1.0 HUDs (tester's too)",
  ]);
  await panel.getByRole('button', { name: 'Close' }).click();
  // The roster marks the shared label on both rows.
  await expect(pane.locator('.team-row[title="@someone"]').locator('.tag.tone-amber')).toHaveText([
    /^ui, someone else's too$/,
    /^#903, someone else's too$/,
  ]);
  await expect(pane.locator('.team-row[title="@tester"]').locator('.tag.tone-amber')).toHaveText([
    /^ui, someone else's too$/,
    /^#903, someone else's too$/,
  ]);

  // Every change in the history tab.
  await pane.getByRole('link', { name: 'History', exact: true }).click();
  await expect(pane.locator('.history')).toContainText(
    /tester set the Team Focus: render, 1\.0 Release until \d{4}-\d\d-\d\d \d\d:\d\d UTC \(Team Focus first\)/,
  );

  // Saved as it changes: ticked once the page holds it.
  await expect(pane.locator('.history')).toContainText('tester put the reviews before new work');
  await expect(pane.locator('.history')).toContainText('tester set their assigned labels and epics: ui, #903');
  await expect(pane.locator('.history')).toContainText("tester set someone's assigned labels and epics: ui, #903");

  // Today follows: the Team Focus, then their assigned labels and epics; the PRs to review up next first, the urgent issue by its Priority.
  await page.goto('/today');
  await expect(order(page)).toContainText('the Team Focus (render, 1.0 Release), your assigned labels and epics');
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

  // Suggested to devs: the open issue of their assigned label at the end of someone's Up next, claimed from its row
  // (someone, not the tester: the Board's Mine in browse.spec is the tester's).
  await page.goto('/plan/team');
  const offers = page.getByRole('switch', { name: /^Suggest open issues/ });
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
  await expect(shortcuts.locator('.row-sub')).toHaveText(/^Unassigned\s*ui$/);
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
    await page.locator(`.team-row[title="@${login}"]`).click();
    return page.getByRole('switch', { name: `${login} reviews PRs` });
  };
  const next = page.locator('section.stage', { has: page.getByRole('heading', { name: 'Up next', exact: true }) });
  const outside = next.locator('.row', { hasText: 'an outside PR with half a description' });

  // Someone else is the reviewer: the tester, who isn't, is suggested no PR, and told why.
  await page.goto('/auth/login?next=/today');
  await expect(outside).toContainText('Review it');
  const someone = await panel('someone');
  await expect(someone).not.toBeChecked();
  // The first reviewer changes everyone's Up next: the Hub asks first.
  await someone.click();
  await expect(page.getByRole('alert')).toContainText('Only reviewers will get PRs to review');
  await page.getByRole('alert').getByRole('button', { name: 'Name them' }).click();
  await expect(someone).toBeChecked();
  await expect(page.locator('.team-row[title="@someone"]').locator('.team-reviewer')).toHaveText('Reviewer');
  await page.goto('/today');
  await expect(page.locator('.review-notes')).toHaveText(
    'No PRs suggested to review: the planners named the reviewers.',
  );
  await expect(outside).toHaveCount(0);

  // The tester, the visitor's reviewer of record: the visitor's PR is theirs alone, said so (opened today).
  const tester = await panel('tester');
  await tester.click();
  await expect(tester).toBeChecked();
  await page.getByLabel("A contributor's GitHub username").fill('Visitor');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('button', { name: "tester is no longer visitor's reviewer of record" })).toBeVisible();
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
    await page.locator('.team-row[title="@tester"]').click();
  };
  const duty = page.getByRole('group', { name: "tester's weekly review duty" });
  const next = page.locator('section.stage', { has: page.getByRole('heading', { name: 'Up next', exact: true }) });
  const heads = next.locator('.duty-head h3');
  const reviews = next.locator('section', { has: page.getByRole('heading', { name: 'PRs to review' }) });

  await page.goto('/auth/login?next=/plan/team');
  // Whether the team puts reviews first (the first test may have): a Limit follows it.
  const teamFirst = await page.getByRole('switch', { name: /^Reviews first/ }).isChecked();
  // An issue of the tester's that isn't Urgent: #902, highlighted for them, joins their Up next.
  const origin = new URL(page.url()).origin;
  const lit = await page.request.put('/api/highlights/902', { data: { for: ['tester'] }, headers: { origin } });
  expect(lit.status()).toBe(204);
  // A reviewer without a duty: Up next as before, one list.
  await open();
  const reviewer = page.getByRole('switch', { name: 'tester reviews PRs' });
  // When tester is the first reviewer, the Hub asks first.
  await reviewer.click();
  await page.getByRole('alert').getByRole('button', { name: 'Name them' }).click();
  await expect(duty.getByLabel('Off')).toBeChecked();
  await page.goto('/today');
  await expect(next.locator('.row', { hasText: 'Review it' }).first()).toBeVisible();
  await expect(heads).toHaveCount(0);

  // Always first: the PRs to review first, apart, with the week's count.
  await open();
  await duty.getByText('Always first').click();
  await expect(duty.getByLabel('Always first')).toBeChecked();
  await expect(page.locator('.week-count')).toHaveText('0 reviewed');
  await page.goto('/today');
  await expect(heads).toHaveText(['PRs to review', 'Issues']);
  await expect(reviews.locator('.duty-pill')).toHaveText('0 this week');
  await expect(reviews.locator('.row', { hasText: 'a PR nobody reviews yet' })).toContainText('Review it');
  const all = await reviews.locator('.row').count();
  expect(all).toBeGreaterThan(1);

  // A Goal of 20: first until 20 are reviewed this week.
  await open();
  await duty.getByText('Goal').click();
  await page.getByLabel('PRs a week').fill('20');
  await page.getByLabel('PRs a week').press('Enter');
  await expect(page.locator('.week-count')).toHaveText('0 of 20');
  await expect(page.getByText('20 to go')).toBeVisible();
  // The stepper saves once its clicks pause: three clicks up are one save, three down another. The page's clock is
  // held while clicking, so a slow click can't outlast the pause.
  const saves: string[] = [];
  const count = (r: Request) => {
    if (r.method() === 'PUT' && r.url().includes('/api/priorities/reviewers/')) saves.push(r.url());
  };
  page.on('request', count);
  await page.clock.install();
  await open();
  const hold = async () => page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  await hold();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'One more' }).click();
  await expect(page.getByLabel('PRs a week')).toHaveValue('23');
  expect(saves).toHaveLength(0);
  await page.clock.resume();
  await expect(page.locator('.week-count')).toHaveText('0 of 23');
  expect(saves).toHaveLength(1);
  await hold();
  for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'One less' }).click();
  await expect(page.getByLabel('PRs a week')).toHaveValue('20');
  expect(saves).toHaveLength(1);
  await page.clock.resume();
  await expect(page.locator('.week-count')).toHaveText('0 of 20');
  expect(saves).toHaveLength(2);
  // Closed before the pause ends, the sheet still saves the count stepped to.
  await page.getByRole('button', { name: 'One more' }).click();
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.team-row[title="@tester"]').locator('.team-week')).toHaveText('Goal 0 of 21');
  await page.locator('.team-row[title="@tester"]').click();
  await page.getByRole('button', { name: 'One less' }).click();
  await expect(page.locator('.week-count')).toHaveText('0 of 20');
  expect(saves).toHaveLength(4);
  page.off('request', count);
  await page.goto('/today');
  await expect(heads).toHaveText(['PRs to review', 'Issues']);
  await expect(reviews.locator('.duty-pill')).toHaveText('0 of 20 this week');

  // A Limit of 1: one PR suggested, the team's order (reviews among new work: issues first).
  await open();
  await duty.getByText('Limit').click();
  await page.getByLabel('PRs a week').fill('1');
  await page.getByLabel('PRs a week').blur();
  await expect(page.locator('.week-count')).toHaveText('0 of 1');
  // A count out of range is refused before it is sent.
  await page.getByLabel('PRs a week').fill('0');
  await expect(page.getByLabel('PRs a week')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('PRs a week').fill('1');
  await page.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('.team-row[title="@tester"]').locator('.team-week')).toHaveText('Limit 0 of 1');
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
  // other tests' PRs don't move): the Limit of 1 is reached, no PR is suggested until Monday.
  const review = (action: 'created' | 'deleted', delivery: string) => {
    const body = JSON.stringify({
      action,
      issue: { number: 4990, pull_request: { url: 'x' } },
      comment: {
        id: 4990001,
        user: { login: 'tester' },
        author_association: 'MEMBER',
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
  await expect(page.locator('.team-row[title="@tester"]').locator('.team-week')).toHaveText('Limit 1 of 1');
  await page.goto('/plan');
  await expect(load.locator('tr', { hasText: 'tester' }).locator('td').last()).toHaveText('1 of 1');
  // The review deleted on GitHub: it no longer counts, a PR is suggested again.
  expect((await review('deleted', 'e2e-duty-unreview')).status()).toBe(202);
  await page.goto('/today');
  await expect(reviews.locator('.duty-pill')).toHaveText('0 of 1 this week', { timeout: 10_000 });
  await expect(reviews.locator('.row')).toHaveCount(1);

  // Taken off the reviewers, the duty goes with them; a step still waiting to be saved goes too, rather than make
  // them a reviewer again.
  await open();
  await hold();
  await page.getByRole('button', { name: 'One more' }).click();
  // Its save done while the clock is held: the step goes even when the page never rendered the save as pending.
  const off = page.waitForResponse(
    (r) => r.request().method() === 'PUT' && r.url().includes('/api/priorities/reviewers/'),
  );
  await reviewer.click();
  expect((await off).status()).toBe(204);
  await page.clock.resume();
  await expect(reviewer).not.toBeChecked();
  await expect(duty).toHaveCount(0);
  await page.clock.runFor(2_000);
  await open();
  await expect(reviewer).not.toBeChecked();
  expect((await page.request.delete('/api/highlights/902', { headers: { origin } })).status()).toBe(204);
});

test('a planner highlights an issue for someone and a PR for themselves, and Today and the Team page follow', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login?next=/board');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  const board = cardOf(page, 'Board');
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
  // Its name says it is highlighted, and it is drawn filled.
  await expect(board.getByRole('button', { name: 'Edit the highlight of #930' })).toHaveClass(/\bon\b/);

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

  // The Team page's Highlighted card counts both and lists them, today's, newest first; #930 opened again and
  // given to everyone; then both removed.
  await page.goto('/plan/team');
  const card = page.getByRole('button', { name: /^Highlighted/ });
  await expect(card).toContainText('1 for you · 0 for everyone');
  await card.click();
  const listing = page.getByRole('dialog', { name: /^Highlighted/ });
  const listed = listing.locator('.highlighted-item');
  await expect(listing.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(listed).toHaveText([
    /a PR nobody reviews yet\s*PR #45\s*For you.*For tester/,
    /Tooltip typo in the map\s*#930\s*Small one before the release\s*For someone/,
  ]);
  // Its tabs: for the reader, for others.
  await listing.getByRole('button', { name: /^For you/ }).click();
  await expect(listed).toHaveCount(1);
  await listing.getByRole('button', { name: /^For others/ }).click();
  await expect(listed).toHaveText([/#930/]);
  await listing.getByRole('button', { name: 'Done' }).click();
  await expect(listing).toBeHidden();
  await page.goto('/board');
  await board.getByRole('button', { name: /^Todo/ }).click();
  await board.getByRole('button', { name: 'Edit the highlight of #930' }).click();
  popup = page.getByRole('dialog', { name: 'Highlight #930' });
  await expect(popup.getByLabel('Note')).toHaveValue('Small one before the release');
  await popup.getByRole('button', { name: 'Everyone' }).click();
  await popup.getByRole('button', { name: /^Save/ }).click();
  await page.goto('/plan/team');
  await card.click();
  await expect(listed.filter({ hasText: '#930' })).toContainText('For everyone');
  // The bin takes it off with Undo for a few seconds, as the star's bar does.
  await listing.getByRole('button', { name: 'Remove the highlight of #930' }).click();
  const undo = listing.getByRole('status').filter({ hasText: 'Highlight of #930 removed.' });
  await undo.getByRole('button', { name: 'Undo' }).click();
  await expect(listed.filter({ hasText: '#930' })).toContainText('For everyone');
  await listing.getByRole('button', { name: 'Remove the highlight of #930' }).click();
  await listing.getByRole('button', { name: 'Remove the highlight of #45' }).click();
  await expect(listing).toContainText('Nothing highlighted.');
  await listing.getByRole('button', { name: 'Done' }).click();
  await expect(card).toContainText('Nothing highlighted');
});

test('the highlight bar on the PR page and the side panels: set, edited in place, removed with Undo', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login?next=/pr/45');
  const bar = page.locator('.hlb-wrap');
  // Not highlighted: a quiet dashed bar; a click opens the editor in place, the people listed as you type.
  await page.getByRole('button', { name: 'Highlight #45' }).click();
  const people = page.getByRole('listbox', { name: 'People who can see #45' });
  await expect(people.getByRole('option', { name: /^tester/ })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Save for everyone' })).toBeVisible();
  await bar.getByLabel('Add a person').fill('test');
  await bar.getByLabel('Add a person').press('Enter');
  await bar.getByLabel('Note').fill('Needs a review this week');
  await bar.getByLabel('Note').press('Control+Enter');
  const on = page.getByRole('region', { name: 'Highlight of #45' });
  await expect(on).toContainText('Highlighted');
  await expect(on.locator('.hlb-chip:not(.hlb-add)')).toHaveText(['tester']);
  await expect(on).toContainText('“Needs a review this week”');
  await expect(on).toContainText('by you');

  // + Add opens the editor on the same people; Escape leaves it as it was.
  await on.getByRole('button', { name: 'Add' }).click();
  await expect(bar.getByLabel('Add a person')).toBeFocused();
  await bar.getByLabel('Add a person').press('Escape');
  await expect(on.locator('.hlb-chip:not(.hlb-add)')).toHaveText(['tester']);

  // Taking off the last person never makes it everyone's on its own: the editor asks.
  await on.getByRole('button', { name: 'Take tester off the highlight' }).click();
  await expect(bar.getByLabel('Note')).toHaveValue('Needs a review this week');
  await bar.getByRole('button', { name: 'Save for everyone' }).click();
  await expect(on.locator('.hlb-everyone')).toHaveText('everyone');
  const listed = await (await page.request.get('/api/highlights')).json();
  expect(listed.highlights).toMatchObject([{ number: 45, for: [], note: 'Needs a review this week' }]);

  // The star removes it at once, with Undo instead of a confirm.
  await on.getByRole('button', { name: 'Remove the highlight of #45' }).click();
  await expect(bar.getByRole('status')).toContainText('Highlight removed.');
  await bar.getByRole('button', { name: 'Undo' }).click();
  await expect(on).toContainText('“Needs a review this week”');

  // The side panel has the same bar; Escape in its editor leaves the panel open.
  await page.goto('/pulls');
  await page.locator('.pulls').getByRole('link', { name: 'a PR nobody reviews yet' }).first().click();
  const panel = page.getByRole('dialog', { name: 'PR #45' });
  await panel.getByRole('button', { name: 'Edit the note' }).click();
  await expect(panel.getByLabel('Note')).toBeFocused();
  await panel.getByLabel('Note').press('Escape');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('region', { name: 'Highlight of #45' })).toBeVisible();

  // Nobody but a planner gets it.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const them = await dev.newPage();
  await them.goto('/auth/login?next=/pr/45');
  await expect(them.locator('.page-head-lead')).toHaveText('PR #45');
  await expect(them.locator('.hlb-wrap')).toHaveCount(0);
  await dev.close();

  // Left as it was found: other tests count the highlights.
  await panel.getByRole('button', { name: 'Remove the highlight of #45' }).click();
  await expect(panel.getByRole('status')).toContainText('Highlight removed.');
  expect((await (await page.request.get('/api/highlights')).json()).highlights).toEqual([]);
});

test('Who sees it under the highlight bar: the author, who could come across it, and where it stands in their queue', async ({
  page,
  browser,
}) => {
  await page.goto('/auth/login?next=/pr/45');
  const origin = new URL(page.url()).origin;
  // A PR's page: its author, and where it stands for them, in a line of their own; it has no Priority. (Who has it
  // in their queue depends on what the tests above left: the reviewers named.)
  const pr = page.getByRole('region', { name: 'Who sees #45' });
  const line = (region: typeof pr, label: string) =>
    region.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
  await expect(line(pr, 'Author')).toHaveText(/someone\s*Waiting for a review$/);
  await expect(pr.locator('dd', { hasText: 'someone' })).toHaveCount(1);
  await expect(pr).toContainText('No Priority: it comes after their prioritized work.');

  // #930 carries a label of river's Areas: river could come across it, without it in their queue.
  expect(
    (
      await page.request.put('/api/priorities/areas/river', {
        data: { labels: ['good first issue'] },
        headers: { origin },
      })
    ).status(),
  ).toBe(200);
  await page.goto('/board');
  const board = cardOf(page, 'Board');
  await board.getByRole('button', { name: /^Todo/ }).click();
  await board.locator('.row', { hasText: '#930' }).getByRole('link').first().click();
  const panel = page.getByRole('dialog', { name: 'Issue #930' });
  const who = panel.getByRole('region', { name: 'Who sees #930' });
  await expect(line(who, 'Can see it').locator('.ws-who', { hasText: 'river' })).toHaveText(
    /river\s*good first issue$/,
  );

  // The editor's suggestion says the same; highlighted for river, it joins their queue near the top, starred.
  await panel.getByRole('button', { name: 'Highlight #930' }).click();
  await expect(panel.getByRole('option', { name: /^river/ })).toContainText('Can see it · not in their queue');
  await panel.getByLabel('Add a person').fill('river');
  await panel.getByLabel('Add a person').press('Enter');
  await panel.getByLabel('Add a person').press('Control+Enter');
  const river = line(who, 'Near the top').locator('.ws-who', { hasText: 'river' });
  await expect(river).toHaveText(/river\s*\d+(st|nd|rd|th)$/);
  await expect(river.getByRole('img', { name: 'highlighted for them' })).toBeVisible();
  await expect(line(who, 'Can see it').locator('.ws-who', { hasText: 'river' })).toHaveCount(0);
  await expect(who).toContainText('No Priority: even highlighted, it stays below their prioritized work.');
  // The planner reading it is never listed: their own Today says where it stands.
  await expect(who.locator('[title^="@tester"]')).toHaveCount(0);

  // Nobody but a planner gets it.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const them = await dev.newPage();
  await them.goto('/auth/login?next=/pr/45');
  await expect(them.locator('.page-head-lead')).toHaveText('PR #45');
  await expect(them.locator('.who-sees')).toHaveCount(0);
  await dev.close();

  // Left as it was found.
  expect((await page.request.delete('/api/highlights/930', { headers: { origin } })).status()).toBe(204);
  expect(
    (await page.request.put('/api/priorities/areas/river', { data: { labels: [] }, headers: { origin } })).status(),
  ).toBe(200);
});
