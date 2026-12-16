// Getting around: a PR page at its own address (through sign-in), the search
// box (Ctrl+K), and the side panel's way to the page.

import { expect, test } from '@playwright/test';
import { cardOf } from './cards.js';

test('a link to a PR page survives the sign-in', async ({ page }) => {
  await page.goto('/pr/42');
  await expect(page).toHaveURL(/\/signin\?next=%2Fpr%2F42$/);
  await page.getByRole('link', { name: 'Sign in with GitHub' }).click();
  await expect(page).toHaveURL(/\/pr\/42$/);
  // The bar names it; the page opens on its lead (docs/design.md, "Pages").
  await expect(page.locator('.page-head-lead')).toHaveText('PR #42');
  await expect(page.locator('.bar h1')).toHaveText('#42 feat(ui): a PR to review');
  await expect(page).toHaveTitle(/^(\(\d+\) )?#42 feat\(ui\): a PR to review · Aurora Hub$/);
});

test('Ctrl+K finds a PR by number and opens its page; Back returns', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('main .row').first()).toBeVisible();
  await page.keyboard.press('Control+k');
  const box = page.getByRole('dialog', { name: 'Search' }).getByRole('combobox');
  await expect(box).toBeFocused();
  await box.fill('#43');
  await expect(page.getByRole('option').first()).toContainText('fix(chat): a PR with red CI');
  await box.press('Enter');
  await expect(page).toHaveURL(/\/pr\/43$/);
  await expect(page.locator('.page-card')).toContainText('Red CI');
  await page.goBack();
  await expect(page).toHaveURL(/\/plan$/);
  await expect(page.locator('main .row').first()).toBeVisible();

  // Enter right after typing waits for this query's answer, not the last one's.
  await page.keyboard.press('Control+k');
  await box.fill('#43');
  await expect(page.getByRole('option').first()).toContainText('#43');
  await box.fill('#46');
  await box.press('Enter');
  await expect(page).toHaveURL(/\/pr\/46$/);
});

test('search opens a page, by its name or an old one, words narrow the results, Escape closes', async ({ page }) => {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: /Search/ }).click();
  const search = page.getByRole('dialog', { name: 'Search' });
  const box = search.getByRole('combobox');
  // A card with a page of its own: its page.
  await box.fill('activity');
  await expect(search.getByRole('option')).toHaveCount(1);
  await box.press('Enter');
  await expect(page).toHaveURL(/\/activity$/);
  // Alone on its page, the card is a region named Activity: the bar names the page.
  await expect(page.getByRole('region', { name: 'Activity', exact: true })).toBeVisible();

  // A page by its old name: the dashboard is Pulse now.
  await page.keyboard.press('Control+k');
  await box.fill('dashboard');
  await search.getByRole('option', { name: /Pulse/ }).click();
  await expect(page).toHaveURL(/\/pulse$/);

  await page.keyboard.press('Control+k');
  await box.fill('fix conflicts');
  await expect(search.getByRole('option')).toHaveText([/#46/]);
  await box.press('Escape');
  await expect(search).toHaveCount(0);
});

test('the side panel opens the PR page', async ({ page }) => {
  await page.goto('/auth/login?next=/pulls');
  // #43: the other tests leave it where it is (the dashboard test moves #42).
  await page.locator('.pulls').getByRole('link', { name: 'fix(chat): a PR with red CI' }).click();
  const panel = page.getByRole('dialog', { name: 'PR #43' });
  await panel.getByRole('link', { name: 'Page' }).click();
  await expect(page).toHaveURL(/\/pr\/43$/);
  await expect(panel).toBeHidden();
});

test('the issue panel opens the issue page, which shows what the panel does', async ({ page }) => {
  await page.goto('/auth/login?next=/board');
  const board = cardOf(page, 'Board');
  await board.getByRole('button', { name: /^Todo/ }).click();
  await board.locator('.row', { hasText: '#902' }).getByRole('link').first().click();
  const panel = page.getByRole('dialog', { name: 'Issue #902' });
  await panel.getByRole('link', { name: 'Page' }).click();
  await expect(page).toHaveURL(/\/issue\/902$/);
  await expect(panel).toBeHidden();
  const card = page.locator('section.page-card');
  await expect(page.locator('.page-head-lead')).toHaveText('Issue #902');
  await expect(page.locator('.bar h1')).toHaveText('#902 Weather menu');
  await expect(page.locator('.page-head').getByRole('link', { name: 'GitHub' })).toHaveAttribute(
    'href',
    /\/issues\/902$/,
  );
  // The planner's tools come with it: the highlight bar and Who sees it.
  // Its bar, highlighted or not (another spec may highlight #902 meanwhile).
  await expect(card.locator('.hlb-wrap')).toBeVisible();
  await expect(card.getByRole('region', { name: 'Who sees #902' })).toBeVisible();
  await expect(page).toHaveTitle(/#902 Weather menu/);

  // At its address straight away, and one the Hub doesn't have.
  await page.goto('/issue/901');
  await expect(page.locator('.bar h1')).toHaveText('#901 Fog in busy regions');
  // As a PR's link does: a PR's Closes link opens the issue's panel, and its page on a modified click.
  await page.goto('/pr/45');
  await expect(card.getByRole('link', { name: '#940' })).toHaveAttribute('href', '/issue/940');
  await page.goto('/issue/99999');
  await expect(card).toContainText("The Hub doesn't have issue #99999, or it isn't yours to see.");
});

test('filters stack, show as chips, and the box suggests them and their values', async ({ page }) => {
  await page.goto('/auth/login');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Search' });
  const box = search.getByRole('combobox');

  await box.fill('author:someone -is:draft fix');
  await expect(search.getByRole('option')).toHaveText([/#43/, /#46/]);
  const chips = search.locator('.search-chips .chip');
  await expect(chips).toHaveText([/author:someone/, /-is:draft/]);
  await chips.first().click();
  await expect(box).toHaveValue('-is:draft fix ');
  await expect(box).toBeFocused();

  // A word that starts like a qualifier offers it; its values follow.
  await box.fill('stat');
  await search.getByRole('option', { name: /^status:/ }).click();
  await expect(box).toHaveValue('status:');
  await box.pressSequentially('in');
  await search.getByRole('option', { name: /status:"In progress"/ }).click();
  await expect(box).toHaveValue('status:"In progress" ');
  await expect(search.getByRole('option', { name: /#904 HUD scaling/ })).toBeVisible();
  await expect(search.getByRole('option', { name: /#901/ })).toHaveCount(0);
});

test('a chip takes out its own filter, and Enter on a value typed in full opens a result', async ({ page }) => {
  await page.goto('/auth/login');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('dialog', { name: 'Search' });
  const box = search.getByRole('combobox');

  // The same text twice: the chip clicked is the one removed.
  await box.fill('label:bugfix label:bug x');
  const chips = search.locator('.search-chips .chip');
  await expect(chips).toHaveText([/label:bugfix/, /label:bug\s*$/]);
  await chips.nth(1).click();
  await expect(box).toHaveValue('label:bugfix x ');

  await box.fill('fix author:someone');
  await expect(search.getByRole('option').first()).toContainText(/#4[36]/);
  await box.press('Enter');
  await expect(page).toHaveURL(/\/pr\/4[36]$/);
});
