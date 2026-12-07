// Priorities, on the Team page: a planner sets the Focus (a label and a
// milestone, Focus only tried in the preview), puts the reviews first and
// gives two people areas sharing a label and an epic in their side panels;
// Today says so, with each row's reason, and lists the epic in Your epics.
// Then devs are offered the open issues of their areas: one claimed from a dev's Today.
// Last, a planner names reviewers: someone who isn't one gets no PR to review, a contributor's PR is their reviewer's.

import { expect, type Page, test } from '@playwright/test';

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

  // The tester, the visitor's reviewer of record: the visitor's PR is theirs, said so (in review for longer
  // than the days alone: open to every reviewer now).
  const tester = await panel('tester');
  await tester.click();
  await expect(tester).toBeChecked();
  await page.getByLabel("A contributor's GitHub login").fill('Visitor');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByLabel("tester's contributors")).toHaveText('visitor');
  await page.goto('/today');
  await expect(outside).toContainText('Review it: your contributor');
  await expect(outside).toContainText(/open to every reviewer since \d+ \w+/);
  await expect(page.locator('.review-notes')).toHaveCount(0);

  for (const login of ['tester', 'someone']) {
    const box = await panel(login);
    await box.click();
    await expect(box).not.toBeChecked();
  }
});
