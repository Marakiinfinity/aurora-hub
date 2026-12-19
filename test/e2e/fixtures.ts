// The fixture data of the UI smoke test (./serve.ts), for the tests that
// build widgets from it too (a person's work on every fixture user). Its
// own times are relative to `now`; the PRs' commits are at the PR fixtures'
// fixed time (test/fixtures/prs/cases.ts), so their ages grow with the date:
// a test pins `now`.

import type { Db } from '../../src/db/client.js';
import {
  agentReporters,
  agentSpans,
  featureIdeas,
  githubWrites,
  ideaVotes,
  qaRuns,
  type SpanPlace,
  showcaseBackfills,
  showcaseDrafts,
  showcaseInTheWorks,
  users,
} from '../../src/db/schema.js';
import { TEST_STEPS_SINCE } from '../../src/domain/pr-description.js';
import { storePlanTasks } from '../../src/plan/sync.js';
import { recordUsage } from '../../src/showcase/usage.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import {
  storeCrashRest,
  storeHead,
  storeIssueNode,
  storeIssueRest,
  storeMilestoneNode,
  storeReleaseNode,
} from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { report, triaged } from '../fixtures/crash-reports/cases.js';
import { pr } from '../fixtures/prs/cases.js';
import { planTasksOf } from '../helpers/plan.js';

export const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
export const HIDDEN = ['on-hold', 'waiting-for-slot'];
/** The stand-in user: a dev, and a planner. */
export const PLANNERS = ['tester'];
/** QAs who can sign in (e2e-as), on the QA team. */
// qa-cy runs a test (qa-runs.spec): qa-ann stays signed out for access.spec, qa-ben's home is counted elsewhere.
export const QAS = ['qa-ann', 'qa-ben', 'qa-cy'];
/** Someone outside the organisation, whom a planner lets sign in by login. */
export const CONTRIBUTOR = { id: 50, login: 'Cleo' };
/** An outside contributor on a sign-in team as contributor, with PRs of their own (#47, #48). */
export const VISITOR = 'visitor';
/** Everyone who can sign in, with the roles they sign in with. */
export const FIXTURE_USERS: { login: string; roles: string[] }[] = [
  { login: 'tester', roles: ['dev', 'planner'] },
  { login: 'someone', roles: ['dev'] },
  ...QAS.map((login) => ({ login, roles: ['qa'] })),
  { login: CONTRIBUTOR.login, roles: ['contributor'] },
  { login: VISITOR, roles: ['contributor'] },
];
const WARN = '## Review\n**Verdict: ⚠️ needs a decision**: pick one.\n### Findings\n- For the human to decide: A or B';
const OK = '## Review\n**Verdict: ✅ ready to merge**';
/** The team some PRs need the review of (the Viewer's code owners): `someone` is in it (serve.ts). */
export const FOUNDERS = ['someone'];
/** The founders asked as code owners to review a PR, and nobody has approved it yet. */
const foundersAsked = {
  teamRequests: { nodes: [{ asCodeOwner: true, requestedReviewer: { __typename: 'Team', slug: 'founders' } }] },
  teamRequestedEvents: {
    nodes: [{ __typename: 'ReviewRequestedEvent', requestedReviewer: { __typename: 'Team', slug: 'founders' } }],
  },
  teamReviews: { nodes: [] },
};

/** Stores the fixture PRs, issues, crashes, milestone and TASKS.md lines. */
export async function seedFixtures(db: Db, now = new Date()): Promise<void> {
  await upsertRepoInfo(db, REPO);
  const at = now.toISOString();
  const nodes = [
    {
      ...pr(42, { rollup: 'SUCCESS', updatedAt: at }),
      title: 'feat(ui): a PR to review',
      author: { login: 'tester' },
      headRefName: 'feat/a-pr-to-review',
      // river claimed its review four days ago and has said nothing since: stale (review-claims.spec).
      assignees: { nodes: [{ login: 'river' }] },
      assignedEvents: {
        nodes: [{ createdAt: new Date(now.getTime() - 4 * 86_400_000).toISOString(), assignee: { login: 'river' } }],
      },
      claimComments: { nodes: [] },
      claimReviews: { nodes: [] },
      claimCommits: { nodes: [] },
    },
    {
      ...pr(43, { rollup: 'FAILURE', updatedAt: at }),
      title: 'fix(chat): a PR with red CI',
      author: { login: 'someone' },
    },
    {
      ...pr(44, { rollup: 'SUCCESS', comments: [[at, WARN]], updatedAt: at }),
      title: 'feat(render): a PR needing a decision',
      author: { login: 'someone' },
      // The tester's ⚠️, as the review queue reads it: waiting on the tester's decision (reviews.spec).
      claimComments: {
        nodes: [{ author: { login: 'tester' }, authorAssociation: 'MEMBER', createdAt: at, body: WARN }],
      },
      closingIssuesReferences: { nodes: [{ number: 941 }] },
    },
    {
      ...pr(45, { rollup: 'SUCCESS', updatedAt: at }),
      title: 'feat(audio): a PR nobody reviews yet',
      author: { login: 'someone' },
      // It touches what the founders own: their review follows the team's (pulls.spec).
      ...foundersAsked,
      // For the side panels to lead from one to the other.
      closingIssuesReferences: { nodes: [{ number: 940 }] },
      // A part of #904 too, which GitHub links to nothing: the Hub does.
      body: [
        'Closes #940',
        'Refs #904',
        '## What it is for',
        'Sounds come from where their source is.',
        '## Legacy Viewer origin',
        'No.',
        '## What changes',
        '- **Audio:** spatial panning.',
        '## Tests',
        '- [x] cargo test',
      ].join('\n\n'),
    },
    {
      ...pr(46, { rollup: 'SUCCESS', updatedAt: at }),
      title: 'fix(ui): a PR that conflicts',
      author: { login: 'someone' },
      mergeable: 'CONFLICTING' as const,
    },
    {
      ...pr(47, { rollup: 'SUCCESS', labels: ['needs-description'], updatedAt: at }),
      title: 'feat(ui): an outside PR with half a description',
      author: { login: VISITOR },
      authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
      body: 'Adds a button, see #12.\n\n## What it is for\n\nA button.\n\n## Origin [docs](https://example.org/docs)\n\nNo.\n\n## What changes\n\n- **Interface:**\n\n## Tests\n\n- [ ] `scripts/check.ps1` green (fmt, clippy, tests)\n',
    },
    {
      ...pr(48, { rollup: 'SUCCESS', labels: ['waiting-for-slot'], updatedAt: at }),
      title: 'feat(chat): an outside PR waiting for a review slot',
      author: { login: VISITOR },
      authorAssociation: 'FIRST_TIME_CONTRIBUTOR',
    },
    {
      ...pr(49, { rollup: 'SUCCESS', comments: [[at, OK]], updatedAt: at }),
      title: 'chore(tooling): a reviewed PR waiting on a founder',
      author: { login: 'tester' },
      ...foundersAsked,
    },
  ];
  await db.transaction(async (tx) => {
    // Read as an open PR is, with its review claims' fields: none claimed but #42 (review-claims.spec).
    const unclaimed = {
      assignees: { nodes: [] },
      assignedEvents: { nodes: [] },
      claimComments: { nodes: [] },
      claimReviews: { nodes: [] },
      claimCommits: { nodes: [] },
    };
    for (const n of nodes) await storePrNode(tx, REPO.id, { authorAssociation: 'MEMBER', ...unclaimed, ...n }, at);
  });
  await recomputePrStates(db, REPO.id, HIDDEN);
  await storeHead(db, REPO.id, {
    oid: 'e2e-main',
    committedDate: at,
    messageHeadline: 'feat: the main branch',
    statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } },
  });

  // A few board issues and TASKS.md lines for the Board and Tasks cards.
  const boardIssue = (n: number, title: string, status: string | null, extra: object = {}) => ({
    id: `I_${n}`,
    number: n,
    title,
    url: `https://github.com/Aurora-Viewer/Aurora-Viewer/issues/${n}`,
    state: 'OPEN' as const,
    createdAt: at,
    updatedAt: at,
    author: { login: 'someone', __typename: 'User' },
    assignees: { nodes: [] as { login: string }[] },
    labels: { nodes: [] as { name: string }[] },
    issueType: null,
    parent: null,
    subIssuesSummary: { total: 0, completed: 0 },
    issueFieldValues: { nodes: [] },
    projectItems: {
      nodes: status ? [{ createdAt: at, project: { title: 'Aurora Team Planning' }, status: { name: status } }] : [],
    },
    ...extra,
  });
  const PRIORITIES = { name: 'Priority', options: ['Urgent', 'High', 'Medium', 'Low'].map((name) => ({ name })) };
  // A milestone for its page: two issues and an epic in it.
  await storeMilestoneNode(db, REPO.id, {
    number: 1,
    title: '1.0 Release',
    state: 'OPEN',
    url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/milestone/1',
    dueOn: new Date(now.getTime() + 30 * 86_400_000).toISOString(),
    closedAt: null,
    updatedAt: at,
    openIssues: { totalCount: 3 },
    closedIssues: { totalCount: 5 },
  });
  for (const i of [
    boardIssue(900, 'A crash to sort', 'Triage'),
    boardIssue(901, 'Fog in busy regions', 'Todo', {
      milestone: { number: 1 },
      assignees: { nodes: [{ login: 'tester' }] },
      issueType: { name: 'Bug' },
      issueFieldValues: { nodes: [{ name: 'Urgent', field: PRIORITIES }] },
    }),
    boardIssue(902, 'Weather menu', 'Todo'),
    // An epic In progress with nobody assigned: on the Epics card, not in Work in progress.
    boardIssue(903, '1.0 HUDs', 'In progress', {
      milestone: { number: 1 },
      issueType: { name: 'Epic' },
      subIssuesSummary: { total: 27, completed: 20 },
    }),
    boardIssue(904, 'HUD scaling', 'In progress', { parent: { number: 903 }, milestone: { number: 1 } }),
    boardIssue(940, 'Spatial audio', 'In review', { assignees: { nodes: [{ login: 'someone' }] } }),
    // High: the Priority PR #44, which closes it, shows on Pull requests.
    boardIssue(941, 'Cloud shadows', 'In review', {
      assignees: { nodes: [{ login: 'someone' }] },
      issueFieldValues: { nodes: [{ name: 'High', field: PRIORITIES }] },
    }),
    // For a contributor's areas to offer: Todo, nobody on it, labelled.
    boardIssue(930, 'Tooltip typo in the map', 'Todo', { labels: { nodes: [{ name: 'good first issue' }] } }),
    // For a dev's areas to offer once the team's switch is on: Todo, nobody on it, `ui`.
    boardIssue(932, 'Keyboard shortcuts list', 'Todo', { labels: { nodes: [{ name: 'ui' }] } }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  // Crash reports: one crash, its first report open and two duplicates; another
  // report the triage hasn't reached yet.
  const ago = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
  const crash = async (number: number, h: number, o: Record<string, unknown> = {}) => {
    const issue = {
      number,
      title: 'Crash: native exception 0xC0000005 in aurora_render::draw',
      html_url: `https://github.com/Aurora-Viewer/Aurora-Viewer/issues/${number}`,
      state: 'closed',
      state_reason: 'duplicate',
      labels: [{ name: 'crash-triaged' }],
      created_at: ago(h),
      updated_at: ago(h),
      body: triaged(report()),
      ...o,
    };
    await storeCrashRest(db, REPO.id, issue);
    // The open ones are open issues too, as the issues sync reads them.
    if (issue.state === 'open')
      await storeIssueRest(db, REPO.id, { ...issue, user: { login: 'tester', type: 'User' } });
  };
  await crash(905, 72, { state: 'open', state_reason: null });
  await crash(910, 30, { body: triaged(report({ version: '0.9.0', system: 'arch linux (x86_64)' })) });
  await crash(912, 5);
  await crash(913, 1, {
    title: 'Crash: Rust panic',
    state: 'open',
    state_reason: null,
    labels: [],
    body: report({ crash: 'Rust panic' }),
  });
  // Issues given to a QA (the QA page): open ones, one with no QA named, one
  // whose label was forgotten, and done ones, lately and long ago.
  const qaIssue = (n: number, title: string, status: string, qa: string | null, o: Record<string, unknown> = {}) =>
    boardIssue(n, title, status, {
      assignees: { nodes: [{ login: 'someone' }] },
      labels: { nodes: [{ name: 'qa-assigned' }] },
      projectItems: {
        nodes: [
          {
            createdAt: at,
            project: { title: 'Aurora Team Planning' },
            status: { name: status },
            qa: qa && { name: qa },
          },
        ],
      },
      ...o,
    });
  const closed = (days: number) => ({ state: 'CLOSED', stateReason: 'COMPLETED', closedAt: ago(days * 24) });
  for (const i of [
    qaIssue(920, 'Chat tabs keep their order', 'Waiting Review', 'qa-ann'),
    qaIssue(921, 'Teleport to a landmark', 'Waiting for user response', 'qa-ann'),
    qaIssue(922, 'Inventory search', 'Waiting Review', null),
    qaIssue(923, 'Minimap zoom', 'Waiting Review', 'qa-ben', { labels: { nodes: [] } }),
    qaIssue(924, 'Snapshot to disk', 'Done', 'qa-ann', closed(2)),
    qaIssue(925, 'Voice level meter', 'Done', 'qa-ben', closed(10)),
    qaIssue(926, 'Login screen layout', 'Done', 'qa-ann', closed(60)),
    // The signed-in person's to test (Today), and one they have had their say on.
    qaIssue(928, 'Weather presets', 'Waiting Review', 'tester', {
      statusChanges: { nodes: [{ createdAt: ago(30), project: { title: 'Aurora Team Planning' } }] },
      comments: { nodes: [] },
    }),
    qaIssue(929, 'Sky colours', 'Waiting Review', 'tester', {
      statusChanges: { nodes: [{ createdAt: ago(30), project: { title: 'Aurora Team Planning' } }] },
      comments: { nodes: [{ author: { login: 'tester' }, createdAt: ago(2) }] },
    }),
    // Closed as not planned, then moved to Done by the board: nobody's done work.
    qaIssue(927, 'Old idea', 'Done', 'qa-ben', { ...closed(3), stateReason: 'NOT_PLANNED' }),
    // Its fix merged after the latest nightly: not in a build yet, on qa-ann's Test bench.
    qaIssue(931, 'Cloud shadows render', 'Waiting Review', 'qa-ann'),
    // qa-cy's, fixed by #920's PR too: the test run (qa-runs.spec).
    qaIssue(936, 'Chat tabs after a relog', 'Waiting Review', 'qa-cy'),
    // river's fix that failed qa-cy's test: back in Todo, a Failed QA on river's Today (qa-verdict.spec).
    boardIssue(937, 'Group chat scroll jumps', 'Todo', { assignees: { nodes: [{ login: 'river' }] } }),
    // The tester's fix merged with `Refs #938`: its reporter is asked, nothing for the tester to start (today.spec).
    boardIssue(938, 'Packet loss on a busy region', 'Waiting for user response', {
      assignees: { nodes: [{ login: 'tester' }] },
    }),
  ])
    await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
  // The fixes of qa-ann's issues, around the latest nightly: #920's in it, #931's after it. Both
  // merged since the latest stable release; #59, fixing nothing on the board, in it (the Releases page).
  for (const [n, closes, hours] of [
    [59, 0, 24 * 45],
    [60, 920, 48],
    [61, 931, 2],
  ] as const)
    await db.transaction((tx) =>
      storePrNode(
        tx,
        REPO.id,
        {
          ...pr(n),
          title:
            n === 59
              ? 'fix(login): screen layout'
              : n === 60
                ? 'fix(chat): tabs keep their order'
                : 'fix(render): cloud shadows',
          state: 'MERGED' as const,
          // Not someone's: the search spec counts their open PRs.
          author: { login: 'dana' },
          mergedAt: ago(hours),
          mergedBy: { login: n === 61 ? 'tester' : 'erin' },
          closingIssuesReferences: {
            nodes: closes ? [{ number: closes }, ...(n === 60 ? [{ number: 936 }] : [])] : [],
          },
          // #931's fix, opened after the How to test rule started, gives no steps: the bench says so.
          ...(n === 61 ? { createdAt: new Date(TEST_STEPS_SINCE + 3_600_000).toISOString() } : {}),
          // #920's fix gives its testers their steps (the Test bench shows them).
          ...(n === 60
            ? {
                // Its What it is for is the Showcase's auto blurb (showcase.spec.ts).
                body: 'Closes #920\nCloses #936\n\n## What it is for\n\nChat tabs you reorder stay in that order when the chat window opens again.\n\n## How to test\n\n1. Open three chat tabs: local, a group and an IM.\n   Expect: they show in the order you opened them.\n2. Drag the IM tab first, then close and reopen the chat window.\n   Expect: the IM tab is still first.\n',
              }
            : {}),
        },
        now.toISOString(),
      ),
    );
  // The builds: a nightly yesterday, with its download, and a stable release a month ago. Older: a
  // pack of files, which is no viewer release, and the stable release before.
  for (const [id, tag, hours, prerelease] of [
    [7001, 'nightly-2026.11.28', 24, true],
    [7002, 'v0.9.0', 24 * 30, false],
    [7003, 'ffmpeg-1', 24 * 40, false],
    [7004, 'v0.8.0', 24 * 50, false],
  ] as const)
    await storeReleaseNode(db, REPO.id, {
      databaseId: id,
      tagName: tag,
      name: tag,
      isPrerelease: prerelease,
      isDraft: false,
      url: `https://github.com/${REPO.owner}/${REPO.name}/releases/tag/${tag}`,
      publishedAt: ago(hours),
      updatedAt: ago(hours),
      releaseAssets: {
        nodes: [
          {
            name: `AuroraViewer-${tag}-windows.zip`,
            size: 1,
            downloadCount: 0,
            downloadUrl: `https://github.com/${REPO.owner}/${REPO.name}/releases/download/${tag}/windows.zip`,
          },
        ],
      },
    });
  await storePlanTasks(
    db,
    planTasksOf([
      { title: 'Volumetric fog', section: 'Priority' },
      { title: 'Wind debris', section: 'Priority', state: 'inProgress' },
      { title: 'Water', section: 'Rendering', state: 'done' },
      { title: 'Fog colour', section: 'Rendering', state: 'gridCheck' },
    ]),
  );
  await seedIdeas(db);
  // #45, open, closes #940, the spatial audio idea's issue: In the works, the idea linked (showcase.spec.ts).
  await db.insert(showcaseInTheWorks).values({
    prNumber: 45,
    kind: 'new',
    title: 'Voices from where avatars stand',
    blurb: 'Voice chat sounds from each speaker’s place around you.',
    addedBy: 'sky',
    updatedBy: 'sky',
  });
  await seedLanes(db, now);
  // #59's Showcase entry, drafted shorter for its editors (showcase.spec.ts).
  await db.insert(showcaseDrafts).values({
    prNumber: 59,
    inputHash: 'e2e',
    state: 'drafted',
    title: 'The sign-in screen layout fits small windows',
    blurb: 'Its buttons no longer fall off the edge of a small window.',
    model: 'claude-haiku-5-5',
  });
  // What the drafts used, this month and the last, and a backfill done (Settings, showcase.spec.ts).
  const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 15));
  const used = (input: number, output: number) => ({ input, output, cacheRead: 0, cacheWrite: 0 });
  await recordUsage(db, 'draft', 'claude-haiku-5-5', used(84_000, 9_100), now, 31);
  await recordUsage(db, 'redraft', 'claude-haiku-5-5', used(8_200, 700), now, 3);
  await recordUsage(db, 'plan', 'claude-haiku-5-5', used(12_500, 4_800), now, 2);
  await recordUsage(db, 'draft', 'claude-haiku-5-5', used(140_000, 15_000), lastMonth, 52);
  await recordUsage(db, 'backfill', 'claude-haiku-5-5', used(1_150_000, 128_000), lastMonth, 412);
  await db.insert(showcaseBackfills).values({
    batchId: 'msgbatch_e2e',
    state: 'ended',
    prs: 415,
    drafted: 412,
    failed: 3,
    by: 'tester',
    startedAt: lastMonth.toISOString(),
    endedAt: new Date(lastMonth.getTime() + 40 * 60_000).toISOString(),
  });
  // qa-cy's test of #936 under way, started before its PR's author reworded step 2: the page
  // offers the new steps, step 1's result kept.
  await db.insert(qaRuns).values({
    issueNumber: 936,
    login: 'qa-cy',
    prNumber: 60,
    steps: [
      {
        number: 1,
        step: 'Open three chat tabs: local, a group and an IM.',
        expect: 'they show in the order you opened them.',
      },
      { number: 2, step: 'Drag the IM tab first, then reopen the window.', expect: 'the IM tab is first.' },
    ],
    outcomes: [
      { result: 'passed', note: '' },
      { result: 'failed', note: 'second after reopening' },
    ],
    build: 'nightly-2026.11.28',
    environment: 'Windows 11, Aditi beta grid',
    startedAt: new Date(now.getTime() - 3_600_000).toISOString(),
    updatedAt: new Date(now.getTime() - 3_600_000).toISOString(),
  });
  // qa-cy's Fail on #937, posted from the Hub two hours ago: river's to act on (qa-verdict.spec).
  const failedAt = new Date(now.getTime() - 2 * 3_600_000).toISOString();
  const [reply] = await db
    .insert(githubWrites)
    .values({
      kind: 'reply',
      number: 937,
      login: 'qa-cy',
      askedBy: 'qa-cy',
      asLogin: 'qa-cy',
      value: '**QA: ❌ Fail** on `nightly-2026.11.28`\n\n<!-- aurora-hub qa-report fail -->',
      state: 'done',
      attempts: 1,
      url: 'https://github.com/Aurora-Viewer/Aurora-Viewer/issues/937#issuecomment-1',
      createdAt: failedAt,
      doneAt: failedAt,
    })
    .returning({ id: githubWrites.id });
  await db.insert(qaRuns).values({
    issueNumber: 937,
    login: 'qa-cy',
    state: 'reported',
    verdict: 'fail',
    reportWrite: reply?.id,
    steps: [],
    outcomes: [],
    startedAt: new Date(now.getTime() - 3 * 3_600_000).toISOString(),
    updatedAt: failedAt,
    endedAt: failedAt,
  });
}

/** Two PCs of someone's, silent since yesterday: one forgotten from My machines, one from Agents. */
export const OFFLINE_PCS = ['someone-old-pc', 'someone-attic'] as const;

/**
 * One of them as it starts: its reporter and its lane's last stretch, 30
 * hours old. Again for a PC a test forgot (serve.ts, POST /e2e/offline-pc),
 * so that the test can run twice on one server; one still there is left as
 * it is.
 */
export async function seedOfflinePc(db: Db, machine: (typeof OFFLINE_PCS)[number], now: Date) {
  const h = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const [added] = await db
    .insert(agentReporters)
    .values({ userId: 20, machine, version: 'app-0.4.0', firstSeenAt: h(34), reportedAt: h(30) })
    .onConflictDoNothing()
    .returning({ machine: agentReporters.machine });
  if (!added) return;
  const attic = machine === 'someone-attic';
  await db.insert(agentSpans).values({
    userId: 20,
    machine,
    state: attic ? 'working' : 'idle',
    places: attic ? [{ name: 'hud-932', branch: 'fix/hud-932', state: 'working', sessions: 1 }] : [],
    fromAt: h(attic ? 34 : 32),
    untilAt: h(30),
  });
}

/**
 * A day of the Agents page's lanes (src/work/lanes.ts), which only a report
 * makes otherwise: the tester's desk busy, waiting now and then, and a
 * laptop used in the morning; someone's desk working on #932.
 */
async function seedLanes(db: Db, now: Date) {
  await db
    .insert(users)
    .values([
      { githubId: 1, login: 'tester', name: 'Tester', avatarUrl: null },
      { githubId: 20, login: 'someone', name: null, avatarUrl: null },
    ])
    .onConflictDoNothing();
  const h = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const place = (name: string, branch: string | null, state: SpanPlace['state'], sessions = 1): SpanPlace => ({
    name,
    branch,
    state,
    sessions,
  });
  const gaze = (state: SpanPlace['state']) => [place('avatar-gaze', 'feat/avatar-gaze', state)];
  const hud = (state: SpanPlace['state']) => [place('hud-932', 'fix/hud-932', state)];
  type Span = [number, number, SpanPlace['state'] | 'none', SpanPlace[]];
  const spans: [number, string, Span[]][] = [
    [
      1,
      'tester-desk',
      [
        [22, 20.5, 'none', []],
        [9, 7.2, 'working', gaze('working')],
        [7.2, 6.9, 'waiting', gaze('waiting')],
        [6.9, 5.1, 'working', gaze('working')],
        [5.1, 4.2, 'idle', gaze('idle')],
        [4.2, 2.6, 'working', [place('avatar-gaze', 'feat/avatar-gaze', 'working', 2)]],
        [2.6, 2.3, 'waiting', gaze('waiting')],
        [2.3, 0.6, 'working', gaze('working')],
        [0.6, 0, 'waiting', gaze('waiting')],
      ],
    ],
    [
      1,
      'tester-laptop',
      [
        [12, 10.5, 'working', [place('', null, 'working')]],
        [10.5, 9.8, 'idle', [place('', null, 'idle')]],
      ],
    ],
    [
      20,
      'someone-desk',
      [
        [16, 13, 'working', hud('working')],
        [13, 12.4, 'waiting', hud('waiting')],
        [12.4, 8, 'working', hud('working')],
        [8, 3, 'idle', hud('idle')],
        [3, 0, 'working', hud('working')],
      ],
    ],
  ];
  for (const machine of OFFLINE_PCS) await seedOfflinePc(db, machine, now);
  await db.insert(agentSpans).values(
    spans.flatMap(([userId, machine, list]) =>
      list.map(([from, until, state, places]) => ({
        userId,
        machine,
        state,
        places,
        fromAt: h(from),
        untilAt: h(until),
      })),
    ),
  );
}

/**
 * The team's ideas (docs/ideas.md): one issued as #940 (which PR #45
 * closes), approved by the tester; one voting, for the tester to approve;
 * one even; one declined.
 */
async function seedIdeas(db: Db) {
  const ideas: {
    title: string;
    body: string;
    author: string;
    votes: [string, 1 | -1][];
    more?: object;
  }[] = [
    {
      title: 'Spatial audio for voice chat',
      body: 'Hear people from where their avatar stands.',
      author: 'someone',
      votes: [
        ['someone', 1],
        ['tester', 1],
        ['qa-ann', 1],
      ],
      more: {
        state: 'issued',
        issueNumber: 940,
        approvedBy: 'tester',
        approvedAt: new Date(Date.now() - 86_400_000).toISOString(),
      },
    },
    {
      title: 'Bookmarks for favourite regions',
      body: 'A star on the map, and a list of starred regions to teleport to.',
      author: 'someone',
      votes: [
        ['someone', 1],
        ['qa-ann', 1],
      ],
    },
    {
      title: 'Weather presets',
      body: '',
      author: 'qa-ann',
      votes: [
        ['qa-ann', 1],
        ['someone', -1],
      ],
    },
    {
      title: 'A built-in voice changer',
      body: 'Funny voices.',
      author: 'someone',
      votes: [['someone', 1]],
      more: {
        state: 'declined',
        declinedBy: 'tester',
        declineReason: 'Out of scope: the viewer leaves audio effects to the OS.',
      },
    },
  ];
  for (const i of ideas) {
    const [row] = await db
      .insert(featureIdeas)
      .values({ title: i.title, body: i.body, author: i.author, areas: ['ui'], ...i.more })
      .returning({ id: featureIdeas.id });
    for (const [login, value] of i.votes)
      await db.insert(ideaVotes).values({ ideaId: (row as { id: number }).id, login, value });
  }
}
