// The Showcase (#146, docs/showcase.md): every merged PR starts as an auto
// entry, from its title and its "What it is for"; a community manager edits
// one, folds two into one, hides one and shows it again, and copies the
// changelog, its author credited, and accepts a drafted entry; a dev reads
// it, with nothing to change, and no draft until it is accepted.

import { expect, test } from '@playwright/test';

// First in the file: the next release as the fixture has it, before the test below writes it.
test("a community manager's to-do leads to what waits on them, counted in the sidebar; a dev has none", async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await page.goto('/showcase');
  const todo = page.getByRole('region', { name: /To do/ });
  // #61 has no What it is for: nothing a user reads but its title (drafted meanwhile, its draft to accept).
  const line = todo.getByRole('link', { name: /\(#61\)$/ });
  await expect(line).toBeVisible();
  // #60 reads its What it is for: nothing to do.
  await expect(todo.getByRole('link', { name: /\(#60\)$/ })).toHaveCount(0);
  await expect(
    page
      .getByRole('navigation', { name: 'Pages' })
      .getByRole('link', { name: /^Showcase\s*, \d+ to do on the Showcase$/ }),
  ).toBeVisible();
  await line.click();
  const entry = page.locator('#showcase-pr-61');
  await expect(entry).toBeFocused();
  await expect(entry).toBeInViewport();

  await context.clearCookies();
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await page.goto('/showcase');
  await expect(page.locator('#showcase-next')).toBeVisible();
  await expect(page.getByRole('region', { name: /To do/ })).toHaveCount(0);
});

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
  const fixes = next.getByRole('region', { name: 'Fixes' });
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
  // It says what it folds, by their titles.
  await expect(fold).toContainText('Fold 2 entries into one: Clouds cast their shadows again, Tabs keep their order');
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

  // The next release planned: its headline edited, the plan used, its entry a highlight.
  await next.getByRole('button', { name: 'Plan this release' }).click();
  const plan = next.getByRole('region', { name: 'Release plan' });
  await expect(plan.getByLabel('Headline')).toHaveValue('Steadier chat and sharper skies');
  await plan.getByLabel('Headline').fill('Sharper skies, steadier chat');
  await plan.getByRole('button', { name: 'Use this plan' }).click();
  await expect(next.locator('.showcase-headline')).toHaveText('Sharper skies, steadier chat');
  await expect(entry('Sharper skies and steadier chat')).toContainText('Highlight');
  await expect(plan).toContainText('Plan in use, by sky');

  // v0.9.0's auto entry hidden, then shown again.
  const v090 = page.locator('#showcase-v0\\.9\\.0');
  await v090.getByRole('button', { name: 'v0.9.0' }).click();
  await v090.locator('.showcase-entry', { hasText: 'Screen layout' }).getByRole('button', { name: 'Hide' }).click();
  await expect(v090.getByText('Nothing merged to tell of yet.')).toBeVisible();
  // Undone in a click for a few seconds, no question before.
  await expect(v090.getByRole('status').filter({ hasText: 'now under Left out' })).toBeVisible();
  await v090.getByRole('button', { name: 'Undo' }).click();
  await expect(v090.locator('.showcase-entry', { hasText: 'Screen layout' })).toBeVisible();
  // Hidden again, then shown from Left out.
  await v090.locator('.showcase-entry', { hasText: 'Screen layout' }).getByRole('button', { name: 'Hide' }).click();
  await expect(v090.getByText('Nothing merged to tell of yet.')).toBeVisible();
  await v090.locator('details.showcase-leftout summary').click();
  await v090.locator('details.showcase-leftout li', { hasText: '#59' }).getByRole('button', { name: 'Show' }).click();
  // By its PR: a redraft and an accept change its words.
  const drafted = v090.locator('.showcase-entry', { has: page.getByRole('link', { name: '#59', exact: true }) });
  await expect(drafted).toBeVisible();

  // Its drafted words, the editors' to accept: readers see them then.
  await expect(drafted).toContainText('Drafted');
  await expect(drafted.locator('.showcase-entry-title')).toHaveText('The sign-in screen layout fits small windows');
  await expect(drafted).toContainText('Its buttons no longer fall off the edge of a small window.');

  // Redrafted with a hint: the new words, and who asked with what.
  await drafted.getByRole('button', { name: 'Redraft with a hint' }).click();
  const hint = drafted.getByRole('form', { name: 'Redraft with a hint' });
  await hint.getByLabel('Hint').fill('shorter');
  await hint.getByRole('button', { name: 'Redraft' }).click();
  await expect(hint).toHaveCount(0);
  await expect(drafted.locator('.showcase-entry-title')).toHaveText('The sign-in screen fits small windows');
  await expect(drafted).toContainText('Redrafted: shorter.');
  await expect(drafted).toContainText('Redrafted by sky: “shorter”.');
  await drafted.getByRole('button', { name: 'Accept' }).click();
  await expect(drafted).not.toContainText('Drafted');
  await expect(drafted).not.toContainText('Auto');

  // A dev reads it, with nothing to pick, edit or hide.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const devPage = await dev.newPage();
  await devPage.goto('/auth/login');
  await devPage.goto('/showcase');
  const devNext = devPage.locator('#showcase-next');
  await expect(devNext.locator('.showcase-headline')).toHaveText('Sharper skies, steadier chat');
  await expect(devNext.getByRole('region', { name: 'Release plan' })).toHaveCount(0);
  await expect(devNext.locator('.showcase-entry')).toContainText('Sharper skies and steadier chat');
  await expect(devNext.getByRole('checkbox')).toHaveCount(0);
  await expect(devNext.getByRole('button', { name: 'Edit' })).toHaveCount(0);
  await expect(devNext.getByRole('button', { name: 'Fold together' })).toHaveCount(0);
  const devV090 = devPage.locator('#showcase-v0\\.9\\.0');
  await devV090.getByRole('button', { name: 'v0.9.0' }).click();
  await expect(devV090.locator('.showcase-entry-title')).toHaveText(['The sign-in screen fits small windows']);
  await expect(devV090.getByRole('button', { name: 'Redraft with a hint' })).toHaveCount(0);
  await expect(devV090).not.toContainText('Drafted');
  await dev.close();
});

test('a reader switches to titles only, kept in this browser, and copies titles only', async ({ page, context }) => {
  await context.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/auth/login');
  await page.goto('/showcase');
  const view = page.getByRole('group', { name: 'What each entry shows' });
  const next = page.locator('#showcase-next');
  // The other test folds this release's entries meanwhile: what holds either way.
  await expect(next.locator('.showcase-blurb').first()).toBeVisible();

  await view.getByText('Titles only').click();
  await expect(next.locator('.showcase-entry').first()).toBeVisible();
  await expect(page.locator('.showcase-blurb')).toHaveCount(0);
  await next.getByRole('button', { name: 'Copy as Markdown' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/^## Coming in the next release\n/);
  expect(copied).toMatch(/^- \*\*.+\*\* by @dana$/m);
  expect(copied).not.toContain('**:');

  // Kept across visits, until switched back.
  await page.reload();
  await expect(view.getByLabel('Titles only')).toBeChecked();
  await expect(page.locator('.showcase-entry').first()).toBeVisible();
  await expect(page.locator('.showcase-blurb')).toHaveCount(0);
  await view.getByText('With blurbs').click();
  await expect(next.locator('.showcase-blurb').first()).toBeVisible();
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
  const item = roadmap.getByRole('region', { name: 'Fixes' }).locator('.showcase-entry');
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

  // Taken off, once asked in place.
  await item.getByRole('button', { name: 'Take it off' }).click();
  await item.getByRole('alert').getByRole('button', { name: 'Take it off' }).click();
  await expect(roadmap.getByText('Nothing on it yet.')).toBeVisible();
});

test('a community manager puts an open PR In the works in their words, a dev reads it with its idea, and it comes out', async ({
  page,
  context,
  browser,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await expect(page).toHaveURL(/\/showcase$/);
  const works = page.locator('#showcase-works');
  await expect(works).toContainText('being built now');

  // #42 added: its own title without its type to start from, changed to a user's words.
  await works.getByRole('button', { name: 'Add a PR' }).click();
  const add = works.getByRole('form', { name: 'Add a PR to In the works' });
  await add.getByLabel('PR').fill('42');
  await add.getByLabel('Title').click();
  await expect(add.getByLabel('Title')).toHaveValue('A PR to review');
  await add.getByLabel('Title').fill('A tidier inventory');
  await add.getByRole('button', { name: 'Save' }).click();
  const item = works.locator('.showcase-entry', { hasText: 'A tidier inventory' });
  await expect(item.getByRole('link', { name: '#42' })).toBeVisible();

  // A dev reads it, and #45's Feature idea, with nothing to change.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const devPage = await dev.newPage();
  await devPage.goto('/auth/login');
  await devPage.goto('/showcase');
  const devWorks = devPage.locator('#showcase-works');
  await expect(devWorks).toContainText('A tidier inventory');
  await expect(devWorks.getByRole('button', { name: 'Add a PR' })).toHaveCount(0);
  const idea = devWorks
    .locator('.showcase-entry', { hasText: 'Voices from where avatars stand' })
    .locator('.showcase-idea');
  await expect(idea).toContainText('Feature idea · +3');
  await idea.click();
  await expect(devPage).toHaveURL(/\/ideas#idea-\d+$/);
  await expect(devPage.getByText('Spatial audio for voice chat').first()).toBeVisible();
  await dev.close();

  // Taken out, once asked in place.
  await item.getByRole('button', { name: 'Take it off' }).click();
  await item.getByRole('alert').getByRole('button', { name: 'Take it off' }).click();
  await expect(works.locator('.showcase-entry', { hasText: 'A tidier inventory' })).toHaveCount(0);
});

test('an editor reads what the drafts cost in Settings, a dev nothing', async ({ page, browser }) => {
  await page.context().addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const drafts = settings.locator('#showcase-drafts');
  await expect(drafts.getByRole('heading', { name: 'Drafts by the Hub' })).toBeVisible();
  // This month's drafts, redrafts and plans, and last month's backfill at half price.
  const months = drafts.getByRole('table');
  await expect(months).toHaveCount(2);
  // By name, not by count: qa-steps.spec's draft adds a QA test steps line to this month when it runs first.
  for (const kind of ['Drafts', 'Redrafts', 'Release plans'])
    await expect(months.first().getByRole('cell', { name: kind, exact: true })).toBeVisible();
  await expect(months.nth(1).getByRole('cell', { name: 'Older releases (batch)' })).toBeVisible();
  await expect(drafts.getByText('Every auto entry of the older releases has a draft.')).toBeVisible();
  await expect(drafts.getByText(/drafted 412 of 415; 3 had no usable draft/)).toBeVisible();
  // An editor, not an owner: no batch to start.
  await expect(drafts.getByRole('button', { name: /Draft .* older/ })).toHaveCount(0);

  const theirs = await browser.newContext();
  await theirs.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const dev = await theirs.newPage();
  await dev.goto('/auth/login');
  await dev.getByRole('button', { name: 'Settings' }).click();
  await expect(
    dev.getByRole('dialog', { name: 'Settings' }).getByRole('heading', { name: 'API tokens' }),
  ).toBeVisible();
  await expect(dev.getByRole('heading', { name: 'Drafts by the Hub' })).toHaveCount(0);
  await theirs.close();
});

// Last in the file: it reads the next release as the tests above left it, and takes its highlight off again.
test('a planner highlights an entry manually, first in the community managers’ to-do till one marks it written; a dev reads it with the star, a QA sees nothing of it', async ({
  page,
  browser,
}) => {
  // The stand-in user: a planner.
  await page.goto('/auth/login');
  await page.goto('/showcase');
  const next = page.locator('#showcase-next');
  const first = next.locator('.showcase-entry').first();
  const title = (await first.locator('.showcase-entry-title').textContent()) as string;
  const entry = next.locator('.showcase-entry', { hasText: title });
  await entry.getByRole('button', { name: 'Highlight manually', exact: true }).click();
  const form = entry.getByRole('form', { name: 'Highlight manually' });
  await form.getByLabel('Note').fill('Worth a post before the release');
  await form.getByLabel('Note').press('Enter');
  await expect(entry.locator('.tag.tone-hl')).toHaveText('Manually highlighted');
  const note = entry.locator('.showcase-hl-line');
  await expect(note).toContainText('“Worth a post before the release”');
  await expect(note).toContainText('you ·');
  await expect(entry).toHaveClass(/lit-community/);
  await expect(entry.getByRole('button', { name: 'Highlight manually', exact: true })).toHaveCount(0);

  // A community manager: first in their to-do, the note to read, nothing to change.
  const cm = await browser.newContext();
  await cm.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  const cmPage = await cm.newPage();
  await cmPage.goto('/auth/login');
  await cmPage.goto('/showcase');
  const todo = cmPage.getByRole('region', { name: /To do/ });
  const line = todo.locator('.showcase-todo-item').first();
  await expect(line).toContainText(title);
  await expect(line).toContainText(/Manually highlighted by .+: “Worth a post before the release”/);
  const cmEntry = cmPage.locator('#showcase-next .showcase-entry', { hasText: title });
  await expect(cmEntry.locator('.tag.tone-hl')).toHaveText('Manually highlighted');
  const cmNote = cmEntry.locator('.showcase-hl-line');
  await expect(cmNote).toContainText('“Worth a post before the release”');
  // Nothing to change but whether it is written.
  await expect(cmNote.getByRole('button')).toHaveText(['Mark written']);
  await expect(cmEntry.getByRole('button', { name: 'Remove the manual highlight' })).toHaveCount(0);
  // Written about: out of the to-do, said on the card, and taken back.
  await line.getByRole('button', { name: 'Written' }).click();
  await expect(todo.locator('.showcase-todo-highlight')).toHaveCount(0);
  await expect(cmNote).toContainText(/Written by you · /);
  await cmNote.getByRole('button', { name: 'Not written' }).click();
  await expect(todo.locator('.showcase-todo-highlight')).toContainText(title);
  await cmNote.getByRole('button', { name: 'Mark written' }).click();
  await expect(cmNote).toContainText(/Written by you · /);
  await expect(todo.locator('.showcase-todo-highlight')).toHaveCount(0);
  await cm.close();

  // A dev reads it, read-only but for the star: the highlight theirs to change too.
  const dev = await browser.newContext();
  await dev.addCookies([{ name: 'e2e-as', value: 'someone', url: 'http://localhost:18087' }]);
  const devPage = await dev.newPage();
  await devPage.goto('/auth/login');
  await devPage.goto('/showcase');
  const devEntry = devPage.locator('#showcase-next .showcase-entry', { hasText: title });
  await expect(devEntry.locator('.tag.tone-hl')).toHaveText('Manually highlighted');
  await expect(devEntry.getByRole('button', { name: 'Remove the manual highlight' })).toBeVisible();
  // Written, it reads; only an editor marks it.
  await expect(devEntry.locator('.showcase-hl-written')).toContainText(/Written by .+ · /);
  await expect(devEntry.getByRole('button', { name: /written/i })).toHaveCount(0);
  await expect(devPage.getByRole('region', { name: /To do/ })).toHaveCount(0);
  await expect(devPage.locator('.showcase-entry').getByRole('checkbox')).toHaveCount(0);
  await expect(devPage.locator('.showcase-entry').getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(devPage.getByRole('button', { name: 'Plan this release' })).toHaveCount(0);
  await dev.close();

  // A QA reads the Showcase without it.
  const qa = await browser.newContext();
  await qa.addCookies([{ name: 'e2e-as', value: 'qa-ben', url: 'http://localhost:18087' }]);
  const qaPage = await qa.newPage();
  await qaPage.goto('/auth/login');
  await qaPage.goto('/showcase');
  await expect(qaPage.locator('#showcase-next .showcase-entry').first()).toBeVisible();
  await expect(qaPage.getByText('Manually highlighted')).toHaveCount(0);
  await expect(qaPage.getByRole('button', { name: 'Highlight manually', exact: true })).toHaveCount(0);
  await qa.close();

  // Removed, undone, removed again: the page as it was.
  const remove = entry.getByRole('button', { name: 'Remove the manual highlight' });
  await remove.click();
  await expect(entry).toContainText('Manual highlight removed.');
  await entry.getByRole('button', { name: 'Undo' }).click();
  await expect(note).toContainText('“Worth a post before the release”');
  await remove.click();
  await expect(entry).toContainText('Manual highlight removed.');
  await expect(entry).not.toHaveClass(/lit-community/);
});

// Last in the file: it takes the next release's folded entry apart, and writes its PRs' entries again.
test('a community manager accepts the drafts ticked, then all the release’s left, in one go each', async ({
  page,
  context,
}) => {
  await context.addCookies([{ name: 'e2e-as', value: 'sky', url: 'http://localhost:18087' }]);
  await page.goto('/auth/login');
  await page.goto('/showcase');
  const next = page.locator('#showcase-next');
  const byPr = (n: number) =>
    next.locator('.showcase-entry', { has: page.getByRole('link', { name: `#${n}`, exact: true }) });

  // The entry the test before folded, deleted: #60 and #61 auto again, then drafted with a hint.
  await byPr(61).getByRole('button', { name: 'Delete' }).click();
  await byPr(61).getByRole('alert').getByRole('button', { name: 'Delete' }).click();
  await expect(next.locator('.showcase-entry.auto')).toHaveCount(2);
  for (const n of [60, 61]) {
    await byPr(n).getByRole('button', { name: 'Redraft with a hint' }).click();
    const hint = byPr(n).getByRole('form', { name: 'Redraft with a hint' });
    await hint.getByLabel('Hint').fill(`take ${n}`);
    await hint.getByRole('button', { name: 'Redraft' }).click();
    await expect(byPr(n)).toContainText(`Redrafted: take ${n}.`);
  }
  const accept = next.locator('.showcase-fold-bar').getByRole('button', { name: /^Accept/ });
  await expect(accept).toHaveText('Accept all 2 drafts…');
  // An entry's form open: what is typed in it would be lost, so not while it is.
  await byPr(61).getByRole('button', { name: 'Edit' }).click();
  await expect(accept).toBeDisabled();
  await next.getByRole('form', { name: 'Write the entry' }).getByRole('button', { name: 'Cancel' }).click();
  await expect(accept).toBeEnabled();

  // One ticked: its draft alone accepted, with no question asked.
  await byPr(60).getByRole('checkbox').check();
  await expect(accept).toHaveText('Accept 1 draft');
  await accept.click();
  await expect(byPr(60)).not.toContainText('Drafted');
  await expect(byPr(60)).toContainText('Redrafted: take 60.');
  await expect(byPr(61)).toContainText('Drafted');

  // None ticked: all the release's left, once confirmed; turned down, nothing changes.
  await expect(accept).toHaveText('Accept all 1 draft…');
  await accept.click();
  const asked = next.getByRole('alert');
  await expect(asked).toContainText('Accept all 1 draft of this release? Readers see their words.');
  await asked.getByRole('button', { name: 'Cancel' }).click();
  await expect(byPr(61)).toContainText('Drafted');
  await accept.click();
  await next.getByRole('alert').getByRole('button', { name: 'Accept all' }).click();
  await expect(byPr(61)).not.toContainText('Drafted');
  await expect(byPr(61)).toContainText('Redrafted: take 61.');
  await expect(next.locator('.showcase-entry.auto')).toHaveCount(0);
  // Nothing left to accept: the button goes.
  await expect(accept).toHaveCount(0);
});
