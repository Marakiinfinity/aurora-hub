// Step 8: the theme switch, personal API tokens from the Settings dialog,
// and what makes the Hub installable.

import { expect, type Page, test } from '@playwright/test';

async function signIn(page: Page) {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
}
const theme = (page: Page) => page.locator('html').getAttribute('data-theme');
const settings = (page: Page) => page.getByRole('dialog', { name: 'Settings' });

test('the theme follows the system until one is chosen, and the choice survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await signIn(page);
  expect(await theme(page)).toBe('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => theme(page)).toBe('dark');

  await page.getByRole('button', { name: 'Settings' }).click();
  await settings(page).getByText('Light', { exact: true }).click();
  await expect.poll(() => theme(page)).toBe('light');
  // A surface of the home (the Control room's tiles, the tester being a planner): white in light.
  const bg = await page
    .locator('.tile')
    .first()
    .evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bg).toBe('rgb(255, 255, 255)');

  await page.reload();
  await expect.poll(() => theme(page)).toBe('light');
  await page.getByRole('button', { name: 'Settings' }).click();
  await settings(page).getByText('System', { exact: true }).click();
  await expect.poll(() => theme(page)).toBe('dark');
});

test('a token is created in Settings, shown once, reads the API, and is revoked', async ({ page, request }) => {
  await signIn(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = settings(page);
  // Other tests make tokens for the same user: look at this one only.
  const mine = dialog.locator('.tokens li', { hasText: 'e2e script' });
  await expect(mine).toHaveCount(0);
  await dialog.getByLabel('Token name').fill('e2e script');
  // A read token lasts 90 days unless its owner picks otherwise.
  await expect(dialog.getByLabel('Expires')).toHaveValue('90');
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  expect(token).toMatch(/^hub_[A-Za-z0-9_-]{43}$/);
  await expect(mine).toContainText('never used');
  await expect(mine).toContainText('expires in 90 d');

  // A script with the token and no cookie.
  const prs = await request.get('/api/prs', { headers: { authorization: `Bearer ${token}` } });
  expect(prs.status()).toBe(200);
  expect(JSON.stringify(await prs.json())).toContain('a PR to review');
  const queue = await request.get('/api/me/queue', { headers: { authorization: `Bearer ${token}` } });
  expect(queue.status()).toBe(200);

  // Reopened: the token itself is gone, its use is shown.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(dialog.getByTestId('new-token')).toHaveCount(0);
  await expect(mine).toContainText('used now');
  // The request it made then: the first one, as it is written at most once a minute.
  await expect(mine).toContainText('GET /api/prs');
  // Settings says how to give an agent the Hub, at this Hub's address.
  await expect(dialog.getByRole('heading', { name: 'Your agents' })).toBeVisible();
  // First the sign-in way (no token), then the token's.
  const origin = new URL(page.url()).origin;
  await expect(dialog.locator('pre.agent-command')).toHaveText([
    `claude mcp add --transport http aurora-hub ${origin}/mcp`,
    `claude mcp add --transport http aurora-hub ${origin}/mcp --header "Authorization: Bearer $HUB_TOKEN"`,
  ]);

  await dialog.getByRole('button', { name: 'Revoke e2e script' }).click();
  // It asks on a line under the token first.
  await dialog.getByRole('alert').getByRole('button', { name: 'Revoke' }).click();
  await expect(mine).toHaveCount(0);
  const after = await request.get('/api/prs', { headers: { authorization: `Bearer ${token}` } });
  expect(after.status()).toBe(401);
});

test('the Hub is installable: manifest, icons and a service worker', async ({ page, request }) => {
  await signIn(page);
  const href = await page.locator('link[rel="manifest"]').getAttribute('href');
  expect(href).toBe('/manifest.webmanifest');
  const res = await request.get(href as string);
  expect(res.headers()['content-type']).toContain('application/manifest+json');
  expect(res.headers()['cache-control']).toBe('no-cache');
  const manifest = await res.json();
  expect(manifest).toMatchObject({ name: 'Aurora Hub', start_url: '/', display: 'standalone' });
  for (const icon of manifest.icons as { src: string }[]) {
    expect((await request.get(icon.src)).status(), icon.src).toBe(200);
  }
  expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);

  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  expect(scope).toBe('http://localhost:18087/');
  const sw = await request.get('/sw.js');
  expect(sw.headers()['cache-control']).toBe('no-cache');

  // Offline, a navigation gets the offline page instead of the browser's error,
  // in the theme chosen (its theme script comes from the worker's cache).
  await page.evaluate(() => localStorage.setItem('hub-theme', 'light'));
  await page.reload();
  await page.context().setOffline(true);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
  expect(await theme(page)).toBe('light');
  await page.context().setOffline(false);
});

test('the sign-in page links the manifest and follows the theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/signin');
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest');
  expect(await theme(page)).toBe('light');
  const bg = await page.locator('main').evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(bg).toBe('rgb(255, 255, 255)');
});

test('an open page offers to reload once the Hub is updated', async ({ page }) => {
  await page.goto('/auth/login');
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  const mine = await page.locator('meta[name="hub-build"]').getAttribute('content');
  expect(mine).toMatch(/^[0-9a-f]{12}$/);
  await expect(page.getByText('The Hub was updated.')).toHaveCount(0);

  // The Hub now runs another build; the page checks when it gets the focus back.
  await page.route('/api/version', (r) => r.fulfill({ json: { build: 'newer-build' } }));
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(page.getByText('The Hub was updated.')).toBeVisible();
  await page.unroute('/api/version');
  await page.getByRole('button', { name: 'Reload' }).click();
  await expect(page.locator('.live')).toHaveAttribute('data-socket', 'live');
  await expect(page.getByText('The Hub was updated.')).toHaveCount(0);
});

test('Settings offers notifications on this device', async ({ page }) => {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(dialog.getByRole('heading', { name: 'Notifications' })).toBeVisible();
  // Headless Chromium always reports notifications blocked: either answer is the section working.
  await expect(
    dialog.getByRole('button', { name: 'Notify me on this device' }).or(dialog.getByText(/blocked for the Hub/)),
  ).toBeVisible();
  const key = await page.evaluate(async () => (await (await fetch('/api/push/key')).json()).publicKey);
  // A P-256 point: 65 bytes.
  expect(Buffer.from(key, 'base64url')).toHaveLength(65);
});

test('in a browser another account turned notifications on in, they show off, and turning on makes a fresh subscription', async ({
  page,
}) => {
  // Headless Chromium can't subscribe for real: the browser's push API is a
  // stand-in that behaves like one (subscribe gives the current subscription
  // until it is dropped), holding another account's subscription to start.
  await page.addInitScript(() => {
    const calls = { made: 0, unsubscribed: [] as string[] };
    (window as unknown as { pushCalls: typeof calls }).pushCalls = calls;
    Object.defineProperty(Notification, 'permission', { get: () => 'default', configurable: true });
    Notification.requestPermission = async () => 'granted';
    let current: { endpoint: string; unsubscribe: () => Promise<boolean> } | null = null;
    const make = (n: number) => {
      const sub = {
        endpoint: `https://fcm.googleapis.com/fcm/send/e2e-${n}`,
        unsubscribe: async () => {
          calls.unsubscribed.push(sub.endpoint);
          current = null;
          return true;
        },
      };
      return sub;
    };
    current = make(0); // someone else's, from before
    const registration = {
      pushManager: {
        subscribe: async () => {
          if (!current) current = make(++calls.made);
          return current;
        },
        getSubscription: async () => current,
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
        register: async () => registration,
        addEventListener: () => {},
      },
    });
  });
  const sent: string[] = [];
  await page.route('**/api/push/subscribe', async (route) => {
    const { endpoint } = route.request().postDataJSON() as { endpoint: string };
    sent.push(endpoint);
    if (endpoint.endsWith('e2e-0'))
      return route.fulfill({ status: 409, json: { code: 'taken', error: "another account's" } });
    return route.fulfill({ status: 204 });
  });
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  // Not on for this person: the subscription in this browser is someone else's.
  await dialog.getByRole('button', { name: 'Notify me on this device' }).click();
  await expect(dialog.getByRole('button', { name: 'Turn off' })).toBeVisible();
  expect(sent).toEqual(['https://fcm.googleapis.com/fcm/send/e2e-0', 'https://fcm.googleapis.com/fcm/send/e2e-1']);
  const calls = await page.evaluate(() => (window as unknown as { pushCalls: unknown }).pushCalls);
  expect(calls).toEqual({ made: 1, unsubscribed: ['https://fcm.googleapis.com/fcm/send/e2e-0'] });
});

test('Settings lets the Hub comment as you on GitHub, and stops it', async ({ page, context }) => {
  // Someone no other spec lets the Hub comment as (test/e2e/issue-writes.spec.ts does the tester's).
  await context.addCookies([{ name: 'e2e-as', value: 'qa-ann', url: 'http://localhost:18087' }]);
  await signIn(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  const section = settings(page).locator('#github');
  await expect(section.getByRole('heading', { name: 'Comment on GitHub as you' })).toBeVisible();
  await expect(section.getByText('Not allowed.')).toBeVisible();
  // GitHub's authorize page (a stand-in) and back: Settings opens again at the section.
  await section.getByRole('button', { name: 'Allow on GitHub' }).click();
  await expect(page).toHaveURL((u) => !u.searchParams.has('settings'));
  const back = settings(page).locator('#github');
  await expect(back.getByText(/^Allowed/)).toBeVisible();
  await expect(back).toBeInViewport();
  await back.getByRole('button', { name: 'Stop commenting as me' }).click();
  await expect(back.getByText('Not allowed.')).toBeVisible();
});

test('a closed box or inline form gives focus back to what opened it', async ({ page }) => {
  await signIn(page);
  // Search, closed with Escape: back to its button, not the page's top.
  const search = page.locator('header.bar').getByRole('button', { name: /^Search/ });
  await search.click();
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(search).toBeFocused();
  // Ideas' Propose: into its title, then back to Propose once cancelled.
  await page.goto('/ideas');
  await page.getByRole('button', { name: 'Propose an idea' }).click();
  await expect(page.locator('form.idea-form input').first()).toBeFocused();
  await page.locator('form.idea-form').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Propose an idea' })).toBeFocused();
});
