// Answering Claude from the Hub (C2, src/work/asks.ts): the tray passes what a
// session waits on, its owner answers it from My machines or Today (an Allow
// asks again), and the tray's next pass takes the answer back.

import { type APIRequestContext, expect, test } from '@playwright/test';

const now = () => new Date().toISOString();
const COMMAND = {
  id: 'a'.repeat(32),
  session: 'eeee5555',
  place: 'ask-task',
  tool: 'Bash',
  detail: {
    kind: 'command',
    command: 'mkdir -p build && cp -r assets build/',
    description: 'Copy the assets',
    extra: '{"run_in_background":true}',
  },
  at: now(),
};
const QUESTION = {
  id: 'b'.repeat(32),
  session: 'ffff6666',
  place: 'ask-other',
  tool: 'AskUserQuestion',
  detail: {
    kind: 'questions',
    questions: [
      {
        question: 'Which shadow filter should the patch use?',
        header: 'Shadows',
        options: [
          { label: 'PCF', description: 'Softer, a little slower' },
          { label: 'Hard', description: 'As it is now' },
        ],
      },
    ],
  },
  at: now(),
};

async function tokenOf(page: import('@playwright/test').Page) {
  await page.goto('/auth/login');
  await page.getByRole('button', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Settings' });
  await dialog.getByRole('button', { name: 'Create a report token' }).click();
  const token = (await dialog.getByTestId('new-token').textContent()) ?? '';
  await page.keyboard.press('Escape');
  return token;
}

async function report(request: APIRequestContext, token: string) {
  const session = (id: string, waitingFor: string) => ({
    id,
    state: 'waiting',
    waitingFor,
    startedAt: now(),
    lastAt: now(),
  });
  const res = await request.put('/api/work/report', {
    headers: { authorization: `Bearer ${token}` },
    data: {
      machine: 'e2e-asks',
      version: 'app-0.4.0',
      tasks: [
        {
          name: 'ask-task',
          branch: 'feat/asks',
          lastCommitAt: now(),
          lastCommit: 'Try it',
          changedFiles: 1,
          sessions: [session('eeee5555', 'permission')],
        },
        // Not a main checkout session: Work in progress's test reads the only one there.
        {
          name: 'ask-other',
          branch: 'feat/asks-other',
          lastCommitAt: now(),
          lastCommit: 'Ask',
          changedFiles: 1,
          sessions: [session('ffff6666', 'question')],
        },
      ],
      sessions: [],
      hook: 'on',
    },
  });
  expect(res.status()).toBe(200);
}

/** The tray's pass: this PC's asks, and the answers given to them. */
async function pass(request: APIRequestContext, token: string, asks: object[]) {
  const res = await request.put('/api/work/asks', {
    headers: { authorization: `Bearer ${token}` },
    data: { machine: 'e2e-asks', asks },
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { answers: { id: string; behavior: string; answers?: object }[] }).answers;
}

test('a waiting permission and a question are answered from My machines and Today', async ({ page, request }) => {
  const token = await tokenOf(page);
  await report(request, token);
  await pass(request, token, [COMMAND, QUESTION]);

  await page.goto('/machines');
  const pc = page.locator('section.machine', { has: page.getByRole('heading', { name: 'e2e-asks' }) });
  const ask = pc.getByRole('region', { name: 'Claude asks to run a command: ask-task · e2e-asks' });
  await expect(ask).toContainText('mkdir -p build && cp -r assets build/');
  await expect(ask).toContainText('Copy the assets');
  // All an Allow would run: a field of the call besides the command too.
  await expect(ask).toContainText('{"run_in_background":true}');
  await expect(pc.getByRole('region', { name: 'Claude asks you: ask-other · e2e-asks' })).toContainText(
    'Which shadow filter should the patch use?',
  );
  await page.screenshot({ path: test.info().outputPath('machines-ask.png'), fullPage: true });
  // Allow asks again before anything is sent.
  await ask.getByRole('button', { name: 'Allow…' }).click();
  await expect(ask).toContainText('Allow it once on e2e-asks, as shown above?');
  await page.screenshot({ path: test.info().outputPath('machines-confirm.png'), fullPage: true });
  expect(await pass(request, token, [COMMAND, QUESTION])).toEqual([]);
  await ask.getByRole('button', { name: 'Allow once' }).click();
  await expect(ask).toContainText('Allowed once: on its way to the PC');
  expect(await pass(request, token, [COMMAND, QUESTION])).toEqual([{ id: COMMAND.id, behavior: 'allow' }]);
  // The hook took it: gone from the Hub at the next pass.
  await pass(request, token, [QUESTION]);

  // Today: the question, answered with one of its options.
  await page.goto('/today');
  const question = page.getByRole('region', { name: 'Claude asks you: ask-other · e2e-asks' });
  await expect(question).toContainText('Which shadow filter should the patch use?');
  await expect(page.getByRole('region', { name: /Claude asks to run a command/ })).toHaveCount(0);
  const send = question.getByRole('button', { name: 'Send answer' });
  await expect(send).toBeDisabled();
  await question.getByRole('radio', { name: /PCF/ }).check();
  await page.screenshot({ path: test.info().outputPath('today-question.png'), fullPage: true });
  await send.click();
  await expect(question).toContainText('Answer sent');
  expect(await pass(request, token, [QUESTION])).toEqual([
    { id: QUESTION.id, behavior: 'allow', answers: { 'Which shadow filter should the patch use?': 'PCF' } },
  ]);
  await pass(request, token, []);
});

test('a denial carries its note; a command cut short can only be denied', async ({ page, request }) => {
  const token = await tokenOf(page);
  await report(request, token);
  const long = { ...COMMAND, id: 'c'.repeat(32), detail: { kind: 'command', command: 'echo long', cut: true } };
  await pass(request, token, [long]);
  await page.goto('/machines');
  const ask = page.getByRole('region', { name: /Claude asks to run a command: ask-task/ });
  await expect(ask).toContainText('Cut short');
  await expect(ask.getByRole('button', { name: 'Allow…' })).toBeDisabled();
  await ask.getByRole('button', { name: 'Deny…' }).click();
  await ask.getByLabel('Why, for Claude (optional)').fill('Use the build script instead');
  await ask.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(ask).toContainText('Denied: on its way to the PC');
  expect(await pass(request, token, [long])).toEqual([
    { id: long.id, behavior: 'deny', message: 'Use the build script instead' },
  ]);
  await pass(request, token, []);
});

test("someone else sees none of a person's asks", async ({ browser, page, request }) => {
  const token = await tokenOf(page);
  await report(request, token);
  await pass(request, token, [COMMAND]);
  const context = await browser.newContext();
  await context.addCookies([{ name: 'e2e-as', value: 'visitor', url: 'http://localhost:18087' }]);
  const other = await context.newPage();
  await other.goto('/auth/login');
  const res = await other.request.get('/api/work/asks');
  expect(res.status()).toBe(200);
  expect(await res.json()).toEqual({ asks: [] });
  await context.close();
  await pass(request, token, []);
});
