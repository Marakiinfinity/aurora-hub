// A QA's test run through its routes (#101, PR 8): only the QA the board
// gives the issue to runs it, from the Hub's page; it starts from the fix
// PR's steps and the build that brings the fix, saves each change, follows
// new steps when asked, and stays as history once dropped. Others whose QA
// access shows the issue read it; the rest get nothing.

import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { ownersOf } from '../../src/auth/roster.js';
import { SESSION_COOKIE } from '../../src/auth/routes.js';
import { createSession } from '../../src/auth/sessions.js';
import type { Db } from '../../src/db/client.js';
import { buildServer } from '../../src/http/server.js';
import { type DraftStepsWith, StepsDrafter } from '../../src/qa/steps-drafter.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeIssueNode, storeReleaseNode } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const ORIGIN = 'https://hub.example.test';
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const NOW = '2026-12-10T12:00:00Z';
const ANN = { id: 201, login: 'qa-ann', name: null, avatarUrl: null };
const BEN = { id: 202, login: 'qa-ben', name: null, avatarUrl: null };
const PM = { id: 203, login: 'pm', name: null, avatarUrl: null };
const DEV = { id: 204, login: 'dev', name: null, avatarUrl: null };

const STEPS = `Closes #35

## How to test

1. Open three chat tabs.
   Expect: they show in the order you opened them.
2. Close and reopen the chat window.
   Expect: the order is kept.
`;

function issue(n: number, qa: string | null, status = 'Waiting Review', answeredBy?: string) {
  return {
    id: `I_${n}`,
    number: n,
    title: `Issue ${n}`,
    url: `https://github.com/x/issues/${n}`,
    state: 'OPEN' as const,
    stateReason: null,
    createdAt: '2026-11-01T00:00:00Z',
    updatedAt: '2026-11-20T00:00:00Z',
    closedAt: null,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: [{ login: 'dev' }] },
    labels: { nodes: [{ name: 'qa-assigned' }] },
    milestone: null,
    issueType: null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    // In Waiting Review since Dec 5; a comment by `answeredBy` since: answered, as Today has it.
    statusChanges: { nodes: [{ createdAt: '2026-12-05T00:00:00Z', project: { title: 'Aurora Team Planning' } }] },
    comments: { nodes: answeredBy ? [{ author: { login: answeredBy }, createdAt: '2026-12-10T08:00:00Z' }] : [] },
    projectItems: {
      nodes: [
        {
          createdAt: '2026-11-01T00:00:00Z',
          project: { title: 'Aurora Team Planning' },
          status: { name: status },
          qa: qa ? { name: qa } : null,
        },
      ],
    },
  };
}

async function fix(db: Db, body: string, n = 52, mergedAt = '2026-12-09T10:00:00Z') {
  await db.transaction((tx) =>
    storePrNode(
      tx,
      REPO.id,
      {
        ...pr(n),
        body,
        state: 'MERGED' as const,
        author: { login: 'dev' },
        mergedAt,
        closingIssuesReferences: { nodes: [{ number: 35 }] },
      },
      NOW,
    ),
  );
}

let db: Db;
let close: () => Promise<void>;
let app: FastifyInstance;
let widgets: WidgetService;
const cookies: Record<string, string> = {};
let token: string;
/** What the stand-in for the Claude API answers a draft of test steps, and what it was asked. */
let stepsAnswer: Awaited<ReturnType<DraftStepsWith>>;
let stepsAsked: { issue: number; fix: number | null; hint: string | null }[];
let stepsDrafter: StepsDrafter;

beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
  await fix(db, STEPS);
  await recomputePrStates(db, REPO.id, []);
  for (const [id, tag, at, prerelease] of [
    [1, 'v0.9.0', '2026-12-01T00:00:00Z', false],
    [2, 'nightly-2026.12.08', '2026-12-08T00:00:00Z', true],
    [3, 'nightly-2026.12.10', '2026-12-10T00:00:00Z', true],
    [4, 'ffmpeg-2', '2026-12-10T01:00:00Z', false],
  ] as const)
    await storeReleaseNode(db, REPO.id, {
      databaseId: id,
      tagName: tag,
      name: null,
      isPrerelease: prerelease,
      isDraft: false,
      url: `https://github.com/x/releases/tag/${tag}`,
      publishedAt: at,
      updatedAt: at,
      releaseAssets: { nodes: [] },
    });
  for (const i of [issue(35, 'qa-ann'), issue(36, 'qa-ben')])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  const bus = localBus();
  widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
  const roles = (login: string) => (login.startsWith('qa-') ? ['qa'] : ['dev']);
  stepsAnswer = { steps: [{ number: 1, step: 'Open three chat tabs.', expect: 'They keep their order.' }] };
  stepsAsked = [];
  stepsDrafter = new StepsDrafter({
    db,
    read: async (n, f) => ({
      issue: { number: n, title: `Issue ${n}`, body: null, comments: [] },
      fix: f == null ? null : { number: f, title: `PR ${f}`, body: null, files: [], changedFiles: 0 },
    }),
    draftWith: async (s, hint) => {
      stepsAsked.push({ issue: s.issue.number, fix: s.fix?.number ?? null, hint });
      return stepsAnswer;
    },
  });
  app = await buildServer({
    db,
    bus,
    widgets,
    // Steps drafted with stand-ins for GitHub and the Claude API (src/qa/steps-drafter.ts).
    stepsDrafter,
    webhookSecret: 'x',
    owners: ['pm'],
    teamMembers: async () => ['qa-ann', 'qa-ben', 'pm', 'dev'].map((login) => ({ login, roles: roles(login) })),
    auth: {
      publicUrl: ORIGIN,
      org: 'Aurora-Viewer',
      teams: ['Devs'],
      sessionSecret: 'a-session-secret-of-at-least-32-characters',
      oauth: { authorizeUrl: () => '', userFromCode: async () => ANN },
      isMember: async (login) => ({ state: 'active', roles: roles(login) }),
      now: () => new Date(NOW),
    },
  });
  cookies.ann = await createSession(db, ANN, new Date(NOW), ['qa']);
  cookies.ben = await createSession(db, BEN, new Date(NOW), ['qa']);
  cookies.pm = await createSession(db, PM, new Date(NOW), ['dev']);
  await ownersOf(db, ['pm']).pin(PM.login, PM.id);
  cookies.dev = await createSession(db, DEV, new Date(NOW), ['dev']);
  token = (await createApiToken(db, ANN.id, 'read', new Date(NOW)))?.token as string;
  await widgets.refresh();
});
afterEach(async () => {
  widgets.stop();
  await app.close();
  await close();
});

const read = (who: string, url = '/api/qa/test/35') =>
  app.inject({ url, cookies: { [SESSION_COOKIE]: cookies[who] as string } });
const send = (who: string, method: 'POST' | 'PATCH', url: string, payload?: object, origin = ORIGIN) =>
  app.inject({
    method,
    url,
    headers: { origin },
    cookies: { [SESSION_COOKIE]: cookies[who] as string },
    ...(payload === undefined ? {} : { payload }),
  });
const start = (who = 'ann') => send(who, 'POST', '/api/qa/test/35/run');
const change = (payload: object, who = 'ann') => send(who, 'PATCH', '/api/qa/test/35/run', payload);

describe('a test run', () => {
  it('starts from the fix PR’s steps and the build that brings the fix, with the builds to pick from', async () => {
    const page = (await read('ann')).json();
    expect(page).toMatchObject({
      issue: { number: 35, status: 'Waiting Review', qa: 'qa-ann' },
      mayTest: true,
      fix: { number: 52, steps: [{ number: 1 }, { number: 2 }] },
      run: null,
      newSteps: null,
      history: [],
    });
    // Published after the merge, nightlies and versions, newest first; not a pack of files.
    expect(page.builds.map((b: { tag: string; kind: string }) => [b.tag, b.kind])).toEqual([
      ['nightly-2026.12.10', 'nightly'],
    ]);
    const res = await start();
    expect(res.statusCode).toBe(201);
    expect(res.json().run).toMatchObject({
      login: 'qa-ann',
      state: 'open',
      prNumber: 52,
      build: 'nightly-2026.12.10',
      environment: '',
      outcomes: [
        { result: null, note: '' },
        { result: null, note: '' },
      ],
      progress: { done: 0, total: 2 },
    });
    expect(res.json().run.steps[0]).toEqual({
      number: 1,
      step: 'Open three chat tabs.',
      expect: 'they show in the order you opened them.',
    });
    // One at a time: starting again gives the open run.
    const again = await start();
    expect(again.statusCode).toBe(200);
    expect(again.json().run.id).toBe(res.json().run.id);
  });

  it('saves each change, and the bench says how far it is', async () => {
    await start();
    expect(
      (
        await change({
          step: {
            index: 0,
            words: 'Open three chat tabs.',
            expect: 'they show in the order you opened them.',
            result: 'passed',
          },
        })
      ).statusCode,
    ).toBe(200);
    await change({
      step: {
        index: 1,
        words: 'Close and reopen the chat window.',
        expect: 'the order is kept.',
        note: 'the second tab moved',
      },
    });
    await change({
      step: { index: 1, words: 'Close and reopen the chat window.', expect: 'the order is kept.', result: 'failed' },
      environment: 'Windows 11, main grid',
    });
    const run = (await change({ build: 'nightly-2026.12.08', notes: 'seen twice' })).json();
    expect(run).toMatchObject({
      outcomes: [
        { result: 'passed', note: '' },
        { result: 'failed', note: 'the second tab moved' },
      ],
      build: 'nightly-2026.12.08',
      environment: 'Windows 11, main grid',
      notes: 'seen twice',
      progress: { done: 2, total: 2 },
    });
    // Cleared again.
    expect(
      (
        await change({
          step: {
            index: 0,
            words: 'Open three chat tabs.',
            expect: 'they show in the order you opened them.',
            result: null,
          },
        })
      ).json().progress,
    ).toEqual({ done: 1, total: 2 });
    // Read back on another device: the same run.
    expect((await read('ann')).json().run.outcomes[1]).toEqual({ result: 'failed', note: 'the second tab moved' });
    const bench = (await read('ann', '/api/qa')).json().bench;
    expect(bench.ready).toMatchObject([{ number: 35, run: { done: 1, total: 2 } }]);
  });

  it('refuses a change it can’t take', async () => {
    await start();
    for (const bad of [
      {},
      { step: { index: 2, words: 'x', expect: '', result: 'passed' } },
      {
        step: {
          index: 0,
          words: 'Open three chat tabs.',
          expect: 'they show in the order you opened them.',
          result: 'fine',
        },
      },
      { step: { index: 0, words: 'Open three chat tabs.', expect: 'they show in the order you opened them.' } },
      { build: 3 },
      { notes: 'x'.repeat(10_001) },
      { state: 'dropped' },
    ])
      expect((await change(bad)).statusCode, JSON.stringify(bad).slice(0, 60)).toBe(400);
  });

  it('offers the new steps when the PR changes, keeping what still applies', async () => {
    await start();
    await change({
      step: {
        index: 0,
        words: 'Open three chat tabs.',
        expect: 'they show in the order you opened them.',
        result: 'passed',
        note: 'fine',
      },
    });
    await change({
      step: { index: 1, words: 'Close and reopen the chat window.', expect: 'the order is kept.', result: 'failed' },
    });
    // The author rewrote step 2 and added a third.
    await fix(
      db,
      STEPS.replace('Close and reopen the chat window.', 'Close the chat window, then reopen it.').concat(
        '3. Log out and back in.\n   Expect: the order is kept.\n',
      ),
    );
    await widgets.refresh();
    const page = (await read('ann')).json();
    expect(page.newSteps).toMatchObject({ pr: 52, steps: [{ number: 1 }, { number: 2 }, { number: 3 }] });
    // The run keeps its copy until asked.
    expect(page.run.steps).toHaveLength(2);
    const moved = (await send('ann', 'POST', '/api/qa/test/35/run/steps')).json();
    expect(moved).toMatchObject({ kept: 1, cleared: 1 });
    expect(moved.run.outcomes).toEqual([
      { result: 'passed', note: 'fine' },
      { result: null, note: '' },
      { result: null, note: '' },
    ]);
    expect((await read('ann')).json().newSteps).toBeNull();
  });

  it('is dropped as history; a retest starts anew, from the last environment', async () => {
    await start();
    await change({
      environment: 'Linux, beta grid',
      step: {
        index: 0,
        words: 'Open three chat tabs.',
        expect: 'they show in the order you opened them.',
        result: 'blocked',
      },
    });
    expect((await send('ann', 'POST', '/api/qa/test/35/run/drop')).statusCode).toBe(204);
    const page = (await read('ann')).json();
    expect(page.run).toBeNull();
    expect(page.lastEnvironment).toBe('Linux, beta grid');
    expect(page.history).toMatchObject([{ state: 'dropped', progress: { done: 1, total: 2 } }]);
    const next = (await start()).json();
    expect(next.run).toMatchObject({ environment: 'Linux, beta grid', progress: { done: 0, total: 2 } });
    expect(next.history).toHaveLength(1);
    expect((await send('ann', 'POST', '/api/qa/test/35/run/drop')).statusCode).toBe(204);
    expect((await send('ann', 'POST', '/api/qa/test/35/run/drop')).statusCode).toBe(409);
  });
});

describe('a test that outlives what it started from', () => {
  it('refuses a save for a step that moved, and puts it on no other step', async () => {
    await start();
    // Another device took new steps: step 2 is now another one.
    await fix(db, STEPS.replace('Close and reopen the chat window.', 'Log out and back in.'));
    await widgets.refresh();
    await send('ann', 'POST', '/api/qa/test/35/run/steps');
    const stale = await change({
      step: { index: 1, words: 'Close and reopen the chat window.', expect: 'the order is kept.', result: 'failed' },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toContain('the steps changed meanwhile');
    expect((await read('ann')).json().run.outcomes[1]).toEqual({ result: null, note: '' });
    // Taking the steps again, unchanged: nothing to move to.
    expect((await send('ann', 'POST', '/api/qa/test/35/run/steps')).statusCode).toBe(409);
  });

  it('keeps the fix and its steps once the QA has commented, and the bench keeps the test under way', async () => {
    await storeIssueNode(db, REPO.id, issue(35, 'qa-ann', 'Waiting Review', 'qa-ann'), 'Aurora Team Planning');
    await widgets.refresh();
    const page = (await start()).json();
    expect(page).toMatchObject({ fix: { number: 52 }, run: { prNumber: 52, progress: { total: 2 } } });
    const bench = (await read('ann', '/api/qa')).json().bench;
    expect(bench.ready).toEqual([]);
    expect(bench.coming).toMatchObject([{ number: 35, run: { done: 0, total: 2 } }]);
  });

  it('offers a new fix PR that gives no steps, and moves to it', async () => {
    await start();
    // A later PR closes it, saying there is nothing to test.
    await fix(db, 'Closes #35\n\n## How to test\n\nNot applicable.\n', 54, '2026-12-10T09:00:00Z');
    await widgets.refresh();
    expect((await read('ann')).json().newSteps).toEqual({ pr: 54, steps: [], drafted: false });
    const moved = (await send('ann', 'POST', '/api/qa/test/35/run/steps')).json();
    expect(moved).toMatchObject({
      kept: 0,
      cleared: 0,
      run: { prNumber: 54, steps: [], progress: { done: 0, total: 0 } },
    });
  });

  it('is its owner’s to see and drop once the issue is given to someone else, and no longer theirs to change', async () => {
    await start();
    await storeIssueNode(db, REPO.id, issue(35, 'qa-ben'), 'Aurora Team Planning');
    await widgets.refresh();
    // Her QA work is her own issues: #35 is no longer, but her test of it is still hers to see.
    expect((await read('ann')).json()).toMatchObject({ mayTest: false, fix: null, run: { state: 'open' } });
    expect((await read('ann', '/api/qa')).json().bench.elsewhere).toEqual([{ number: 35, done: 0, total: 2 }]);
    expect((await change({ notes: 'x' })).statusCode).toBe(403);
    expect((await send('ann', 'POST', '/api/qa/test/35/run/drop')).statusCode).toBe(204);
    expect((await send('ann', 'POST', '/api/qa/test/35/run/drop')).json()).toMatchObject({ code: 'none' });
    // Dropped: nothing of hers there any more.
    expect((await read('ann')).statusCode).toBe(404);
    expect((await read('ann', '/api/qa')).json().bench.elsewhere).toEqual([]);
  });

  it('refuses a save made for a step whose Expect alone changed since', async () => {
    await start();
    await fix(db, STEPS.replace('Expect: the order is kept.\n', 'Expect: the order is kept, the IM tab first.\n'));
    await widgets.refresh();
    await send('ann', 'POST', '/api/qa/test/35/run/steps');
    const stale = await change({
      step: { index: 1, words: 'Close and reopen the chat window.', expect: 'the order is kept.', result: 'passed' },
    });
    expect(stale.json()).toMatchObject({ code: 'moved' });
  });

  it('offers a new fix PR whose steps are the same, keeping every result', async () => {
    await start();
    await change({
      step: {
        index: 0,
        words: 'Open three chat tabs.',
        expect: 'they show in the order you opened them.',
        result: 'passed',
      },
    });
    await fix(db, STEPS, 55, '2026-12-10T09:00:00Z');
    await widgets.refresh();
    expect((await read('ann')).json().newSteps).toMatchObject({ pr: 55 });
    expect((await send('ann', 'POST', '/api/qa/test/35/run/steps')).json()).toMatchObject({
      kept: 1,
      cleared: 0,
      run: { prNumber: 55, progress: { done: 1, total: 2 } },
    });
  });
});

describe('who tests', () => {
  it('only the QA the board gives it to; a planner reads it, the fix aside', async () => {
    await start();
    // Not given to qa-ben, and his QA access is his own issues: nothing at all.
    expect((await read('ben')).statusCode).toBe(404);
    expect((await start('ben')).statusCode).toBe(404);
    // The planner sees every QA issue, and the run, but runs nothing and gets no fix.
    const page = (await read('pm')).json();
    expect(page).toMatchObject({ mayTest: false, fix: null, run: null, builds: [] });
    expect(page.history).toMatchObject([{ login: 'qa-ann', state: 'open' }]);
    expect((await start('pm')).statusCode).toBe(403);
    expect((await change({ notes: 'x' }, 'pm')).statusCode).toBe(403);
  });

  it('from the Hub’s page only: no other site, no token', async () => {
    expect((await send('ann', 'POST', '/api/qa/test/35/run', undefined, 'https://elsewhere.example')).statusCode).toBe(
      403,
    );
    const viaToken = await app.inject({
      method: 'POST',
      url: '/api/qa/test/35/run',
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
    });
    expect(viaToken.statusCode).toBe(403);
    // A token reads it.
    expect(
      (await app.inject({ url: '/api/qa/test/35', headers: { authorization: `Bearer ${token}` } })).json(),
    ).toMatchObject({ mayTest: true });
  });

  it('a dev with no QA work is refused; a change with no run under way is a conflict', async () => {
    // A dev's role shows no QA work.
    expect((await read('dev')).statusCode).toBe(403);
    expect((await change({ notes: 'x' })).statusCode).toBe(409);
    expect((await read('ann', '/api/qa/test/0')).statusCode).toBe(400);
  });
});

describe('test steps the Hub drafts', () => {
  /** Asks for a draft, and waits for it to end in the background. */
  const draft = async (payload: object = {}, who = 'ann', origin = ORIGIN) => {
    const res = await send(who, 'POST', '/api/qa/test/35/steps', payload, origin);
    await stepsDrafter.idle();
    return res;
  };
  /** A later fix PR with no How to test: the one the test follows. */
  const noSteps = async (body = 'Closes #35\n\nKeeps the order.\n') => {
    await fix(db, body, 54, '2026-12-10T09:00:00Z');
    await widgets.refresh();
  };

  it('are refused while the fix PR gives its own, and drafted in the background for one that gives none', async () => {
    expect((await read('ann')).json()).toMatchObject({ drafting: false, drafted: null, draftRun: null });
    expect((await draft()).json()).toMatchObject({ code: 'own', error: 'PR #52 gives its own steps' });
    await noSteps();
    expect((await read('ann')).json()).toMatchObject({ fix: { number: 54, steps: [] }, drafting: true, drafted: null });
    // Answered at once: the proxy in front of the Hub waits a minute at most.
    const res = await send('ann', 'POST', '/api/qa/test/35/steps', { hint: 'the chat window' });
    // (The stand-in answers at once: test/qa/steps-drafter.test.ts has the state while it runs.)
    expect(res.statusCode).toBe(202);
    await stepsDrafter.idle();
    expect(stepsAsked).toEqual([{ issue: 35, fix: 54, hint: 'the chat window' }]);
    expect((await read('ann')).json()).toMatchObject({
      drafting: true,
      draftRun: null,
      drafted: { prNumber: 54, by: 'qa-ann', hint: 'the chat window', steps: [{ step: 'Open three chat tabs.' }] },
    });
    // A test follows them, as it follows a PR's, and knows they are drafted.
    expect((await start()).json().run).toMatchObject({
      prNumber: 54,
      drafted: true,
      steps: [{ number: 1, step: 'Open three chat tabs.', expect: 'They keep their order.' }],
      progress: { done: 0, total: 1 },
    });
    // The bench shows them, said to be the Hub's.
    const bench = (await read('ann', '/api/qa')).json().bench;
    expect(bench.drafting).toBe(true);
    const item = [...bench.ready, ...bench.notInBuild, ...bench.coming].find(
      (i: { number: number }) => i.number === 35,
    );
    expect(item.drafted).toMatchObject({ prNumber: 54, steps: [{ step: 'Open three chat tabs.' }] });
  });

  it('redrafted during a test, are offered as its new steps', async () => {
    await noSteps();
    await draft();
    await start();
    stepsAnswer = {
      steps: [
        { number: 1, step: 'Open three chat tabs.', expect: 'They keep their order.' },
        { number: 2, step: 'Restart the viewer.', expect: 'The order is kept.' },
      ],
    };
    await draft();
    expect((await read('ann')).json().newSteps).toMatchObject({ pr: 54, drafted: true, steps: [{}, {}] });
    const moved = (await send('ann', 'POST', '/api/qa/test/35/run/steps')).json();
    expect(moved).toMatchObject({ run: { prNumber: 54, drafted: true, progress: { total: 2 } } });
    // Once its author writes a How to test, the PR's steps come first again, even the same words.
    await fix(db, STEPS, 54, '2026-12-10T09:00:00Z');
    await widgets.refresh();
    expect((await read('ann')).json()).toMatchObject({ drafted: null, newSteps: { pr: 54, drafted: false } });
    const own = (await send('ann', 'POST', '/api/qa/test/35/run/steps')).json();
    expect(own.run).toMatchObject({ drafted: false, progress: { total: 2 } });
  });

  it('a failed draft says why on the page and keeps nothing; a hint too long is refused', async () => {
    await noSteps();
    stepsAnswer = { error: 'the model declined' };
    expect((await draft()).statusCode).toBe(202);
    expect((await read('ann')).json()).toMatchObject({
      drafted: null,
      draftRun: { state: 'failed', error: 'No steps drafted: the model declined.' },
    });
    expect((await draft({ hint: 'x'.repeat(301) })).statusCode).toBe(400);
  });

  it('not when the fix PR says there is nothing to test', async () => {
    await noSteps('Closes #35\n\n## How to test\n\nNot applicable.\n');
    expect((await read('ann')).json()).toMatchObject({ drafting: false });
    expect((await draft()).json()).toMatchObject({ code: 'own', error: 'PR #54 says there is nothing to test' });
    expect(stepsAsked).toEqual([]);
  });

  it('only for the QA it is given to, from the Hub’s page', async () => {
    await noSteps();
    expect((await draft({}, 'ben')).statusCode).toBe(404);
    expect((await draft({}, 'pm')).statusCode).toBe(403);
    expect((await draft({}, 'ann', 'https://elsewhere.example')).statusCode).toBe(403);
    expect((await read('pm')).json()).toMatchObject({ drafting: false, drafted: null, draftRun: null });
    expect(stepsAsked).toEqual([]);
  });
});
