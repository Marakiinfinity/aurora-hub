// The Board and Tasks cards: pick a list, search it; and the signed-in
// person first in Work in progress.

import { expect, type Page, test } from '@playwright/test';
import { cardOf } from './cards.js';

const card = (page: Page, title: string) => cardOf(page, title);

test.beforeEach(async ({ page }) => {
  await page.goto('/auth/login');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
});

test('the board switches lists, searches, narrows to mine, and shows epics', async ({ page }) => {
  await page.goto('/board');
  const board = card(page, 'Board');
  await expect(board.locator('.board-items .row')).toHaveText([/A crash to sort/]);
  await board.getByRole('button', { name: /^Todo/ }).click();
  // Urgent first.
  await expect(board.locator('.board-items .row').first()).toContainText('Fog in busy regions');
  await expect(board.locator('.board-items .row').first()).toContainText('Urgent');
  // #937, river's, back in Todo after a failed test (qa-verdict.spec), among them.
  await expect(board.locator('.board-items .row')).toHaveCount(5);

  await board.getByRole('searchbox').fill('weather');
  await expect(board.locator('.board-items .row')).toHaveText([/Weather menu/]);
  await board.getByRole('searchbox').fill('');
  await board.getByText('Mine', { exact: true }).click();
  await expect(board.locator('.board-items .row')).toHaveText([/Fog in busy regions/]);

  await board.getByText('Everyone', { exact: true }).click();
  await board.getByRole('button', { name: /^Epics/ }).click();
  await expect(board.locator('.board-items .row')).toHaveText([/1.0 HUDs.*20 of 27 closed/]);

  // The choice is in the address, and kept.
  await expect(page).toHaveURL(/\/board\?list=epics$/);
  await page.reload();
  await expect(card(page, 'Board').getByRole('button', { name: /^Epics/ })).toHaveAttribute('aria-pressed', 'true');
  await page.goto('/board');
  await expect(card(page, 'Board').getByRole('button', { name: /^Epics/ })).toHaveAttribute('aria-pressed', 'true');
});

test('tasks filter by state and section, and search', async ({ page }) => {
  await page.goto('/tasks');
  const tasks = card(page, 'Tasks');
  // Priority, open, by default.
  await expect(tasks.locator('.task-line')).toHaveText([/Volumetric fog/, /Wind debris/]);
  await tasks.getByRole('button', { name: /^In progress/ }).click();
  await expect(tasks.locator('.task-line')).toHaveText([/Wind debris/]);
  await tasks.getByRole('button', { name: /^All/ }).click();
  await tasks.getByLabel('Section').selectOption('all');
  await tasks.getByRole('searchbox').fill('fog');
  await expect(tasks.locator('.task-line')).toHaveText([/Volumetric fog/, /Fog colour/]);
  await expect(tasks.locator('.task-line').last()).toContainText('Rendering');
});

test('the signed-in person comes first in Work in progress', async ({ page }) => {
  await page.goto('/people');
  const work = card(page, 'Work in progress');
  await expect(work.locator('.person').first()).toContainText('tester');
  await expect(work.locator('.person.me .person-head .tag')).toHaveText('you');
});

test("on a phone the board's lists are a menu, not a wall of chips", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/board');
  const board = card(page, 'Board');
  const menu = board.getByRole('combobox', { name: 'Board list' });
  await expect(menu).toBeVisible();
  await expect(board.getByRole('button', { name: /^Todo/ })).toBeHidden();
  await menu.selectOption('Todo');
  await expect(page).toHaveURL(/list=Todo/);
});
