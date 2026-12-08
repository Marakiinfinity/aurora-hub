// Nicknames and custom roles: river names themselves in Settings, and the Hub
// shows it in place of their login; a planner can't give them someone else's
// name, gives them a custom role with an icon found by search, finds them on
// the Team page by either name, and clears both. river is theirs alone: no
// other spec names them.

import { expect, test } from '@playwright/test';

test('someone names themselves; a planner gives them a custom role; both show in place of the login', async ({
  page,
  browser,
}) => {
  // river, a dev: their nickname in Settings.
  const theirs = await browser.newContext();
  await theirs.addCookies([{ name: 'e2e-as', value: 'river', url: 'http://localhost:18087' }]);
  const river = await theirs.newPage();
  await river.goto('/auth/login');
  await expect(river).toHaveURL(/\/today$/);
  await river.getByRole('button', { name: 'Settings' }).click();
  const settings = river.getByRole('dialog', { name: 'Settings' });
  await expect(settings.getByText('GitHub keeps @river')).toBeVisible();
  // Not someone else's login.
  await settings.getByLabel('Your nickname').fill('Someone');
  await settings.getByLabel('Your nickname').press('Enter');
  await expect(settings.getByText('someone goes by that name already')).toBeVisible();
  await settings.getByLabel('Your nickname').fill('River Song');
  await settings.getByLabel('Your nickname').press('Enter');
  await expect(settings.getByRole('button', { name: 'Clear' })).toBeVisible();
  await theirs.close();

  // A planner: the roster names them, their login kept beside it; the search finds either.
  await page.goto('/auth/login?next=/plan/team');
  const pane = page.getByRole('region', { name: 'Team' });
  const row = pane.getByRole('button', { name: 'Open river' });
  await expect(row).toContainText('River Song');
  await expect(row).toContainText('@river');
  await pane.getByRole('searchbox').fill('song');
  await expect(row).toBeVisible();
  await expect(pane.getByRole('button', { name: 'Open someone' })).toHaveCount(0);
  await pane.getByRole('searchbox').fill('rive');
  await expect(row).toBeVisible();

  // Their sheet: the nickname at the top, the custom role at the bottom, its icon searched for.
  await row.click();
  const sheet = page.getByRole('dialog', { name: /River Song/ });
  await expect(sheet.getByLabel("river's nickname")).toHaveValue('River Song');
  await sheet.getByRole('button', { name: 'Role Icon' }).click();
  await sheet.getByLabel('Search Icons').fill('release');
  await expect(sheet.getByRole('listbox', { name: 'Role Icon' }).getByRole('option')).not.toHaveCount(0);
  await sheet.getByRole('option', { name: 'rocket' }).click();
  await sheet.getByLabel("river's custom role").fill('Release Captain');
  await sheet.getByLabel("river's custom role").press('Enter');
  await expect(sheet.locator('.sheet-who .custom-role')).toHaveText('Release Captain');
  await page.keyboard.press('Escape');
  await expect(row.locator('.custom-role')).toHaveText('Release Captain');

  // History says who did what, by login.
  await pane.getByRole('link', { name: 'History', exact: true }).click();
  const history = pane.locator('.history');
  await expect(history).toContainText('tester gave river the custom role Release Captain');
  await expect(history).toContainText('river set their nickname: River Song');

  // Both cleared: the login again.
  await pane.getByRole('link', { name: 'People', exact: true }).click();
  await pane.getByRole('searchbox').fill('');
  await row.click();
  await sheet.getByRole('button', { name: 'Clear' }).first().click();
  await expect(page.getByRole('dialog', { name: /river/ }).getByLabel("river's nickname")).toHaveValue('');
  await page.getByRole('dialog', { name: /river/ }).getByRole('button', { name: 'Clear' }).click();
  await page.keyboard.press('Escape');
  await expect(row.locator('.team-name')).toHaveText('river');
  await expect(row.locator('.custom-role')).toHaveCount(0);
});
