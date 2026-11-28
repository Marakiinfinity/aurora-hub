// The Hub for the UI smoke test: fixture PRs in PGlite, the real server and
// built web app (dist/web), a stand-in sign-in that needs no GitHub, and the
// webhook worker. Never used outside tests: it lets anyone in.
// npx tsx test/e2e/serve.ts   (PORT, default 18087)

import { parseTaskLines } from '../../src/domain/tasks.js';
import { buildServer } from '../../src/http/server.js';
import { loadVapid } from '../../src/push/vapid.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import {
  storeCrashRest,
  storeHead,
  storeIssueNode,
  storeIssueRest,
  storeMilestoneNode,
  storeTaskLines,
} from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { QueueWorker } from '../../src/worker/queue.js';
import { report, triaged } from '../fixtures/crash-reports/cases.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

export const E2E_SECRET = 'e2e-webhook-secret';
const port = Number(process.env.PORT ?? 18087);
const PUBLIC = `http://localhost:${port}`;
const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const hidden = ['on-hold', 'waiting-for-slot'];
const WARN = '## Review\n**Verdict: ⚠️ needs a decision**: pick one.\n### Findings\n- For the human to decide: A or B';

const { db } = await testDb();
await upsertRepoInfo(db, REPO);
const at = new Date().toISOString();
const nodes = [
  {
    ...pr(42, { rollup: 'SUCCESS', updatedAt: at }),
    title: 'feat(ui): a PR to review',
    author: { login: 'tester' },
    headRefName: 'feat/a-pr-to-review',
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
  },
  {
    ...pr(45, { rollup: 'SUCCESS', updatedAt: at }),
    title: 'feat(audio): a PR nobody reviews yet',
    author: { login: 'someone' },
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
    author: { login: 'visitor' },
    authorAssociation: 'CONTRIBUTOR',
    body: 'Adds a button, see #12.\n\n## What it is for\n\nA button.\n\n## Origin [docs](https://example.org/docs)\n\nNo.\n\n## What changes\n\n- **Interface:**\n\n## Tests\n\n- [ ] `scripts/check.ps1` green (fmt, clippy, tests)\n',
  },
  {
    ...pr(48, { rollup: 'SUCCESS', labels: ['waiting-for-slot'], updatedAt: at }),
    title: 'feat(chat): an outside PR waiting for a review slot',
    author: { login: 'visitor' },
    authorAssociation: 'CONTRIBUTOR',
  },
];
await db.transaction(async (tx) => {
  for (const n of nodes) await storePrNode(tx, REPO.id, { authorAssociation: 'MEMBER', ...n }, at);
});
await recomputePrStates(db, REPO.id, hidden);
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
  dueOn: new Date(Date.now() + 30 * 86_400_000).toISOString(),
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
  // For a contributor's profile to offer: Todo, nobody on it, labelled.
  boardIssue(930, 'Tooltip typo in the map', 'Todo', { labels: { nodes: [{ name: 'good first issue' }] } }),
])
  await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
// Crash reports: one crash, its first report open and two duplicates; another
// report the triage hasn't reached yet.
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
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
  if (issue.state === 'open') await storeIssueRest(db, REPO.id, { ...issue, user: { login: 'tester', type: 'User' } });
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
        { createdAt: at, project: { title: 'Aurora Team Planning' }, status: { name: status }, qa: qa && { name: qa } },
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
])
  await storeIssueNode(db, REPO.id, i, 'Aurora Team Planning');
await storeTaskLines(
  db,
  REPO.id,
  parseTaskLines('## Priority\n- ⬜ Volumetric fog\n- 🔧 Wind debris\n## Rendering\n- ✅ Water\n- ⬜ Fog colour\n'),
);

/** QAs who can sign in (e2e-as), on the QA team. */
const QAS = ['qa-ann', 'qa-ben'];
const bus = localBus();
const widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [], planners: ['tester'] } });
const worker = new QueueWorker(db, async (p) => {
  if (p.repoId && p.prs.length) await recomputePrStates(db, p.repoId, hidden, p.prs);
  widgets.schedule();
});
/** Someone outside the organisation, whom a planner lets sign in by login. */
const CONTRIBUTOR = { id: 50, login: 'Cleo' };
const app = await buildServer({
  db,
  bus,
  widgets,
  webhookSecret: E2E_SECRET,
  // The stand-in user may edit My queue's priorities.
  planners: ['tester'],
  // A teammate who hasn't signed in, for People; the QAs of the QA issues.
  teamMembers: async () => [
    ...['tester', 'someone'].map((login) => ({ login, roles: ['dev'] })),
    ...QAS.map((login) => ({ login, roles: ['qa'] })),
  ],
  signInTeams: [
    { team: 'Devs', role: 'dev' },
    { team: 'QA', role: 'qa' },
  ],
  // The organisation's teams, for the planners to add a sign-in team.
  orgTeams: async () => [
    { slug: 'devs', name: 'Devs' },
    { slug: 'qa', name: 'QA' },
    { slug: 'qa-mac', name: 'QA Mac' },
    { slug: 'docs', name: 'Docs' },
  ],
  // GitHub's users, for the planners to let someone outside the teams sign in.
  githubAccount: async (login) => (login.toLowerCase() === CONTRIBUTOR.login.toLowerCase() ? CONTRIBUTOR : null),
  onEnqueued: () => worker.wake(),
  webRoot: new URL('../../dist/web', import.meta.url).pathname,
  push: { vapid: await loadVapid(db) },
  auth: {
    publicUrl: PUBLIC,
    org: 'Aurora-Viewer',
    teams: ['Devs', 'QA'],
    sessionSecret: 'e2e-session-secret-e2e-session-secret-e2e',
    oauth: {
      // GitHub's page stands in: it signs in whoever the `e2e-as` cookie names, the tester by default.
      authorizeUrl: ({ state }) => `${PUBLIC}/e2e/authorize?state=${state}`,
      userFromCode: async ({ code }) =>
        QAS.includes(code)
          ? { id: 2 + QAS.indexOf(code), login: code, name: null, avatarUrl: null }
          : code === CONTRIBUTOR.login
            ? { ...CONTRIBUTOR, name: null, avatarUrl: null }
            : { id: 1, login: 'tester', name: 'Tester', avatarUrl: null },
    },
    // The contributor is on no team: only the planners' list lets them in.
    isMember: async (login) =>
      login === CONTRIBUTOR.login
        ? { state: 'none' }
        : { state: 'active', roles: QAS.includes(login) ? ['qa'] : ['dev'] },
  },
});
app.get('/e2e/authorize', async (req, reply) => {
  const { state } = req.query as { state: string };
  const as = req.cookies['e2e-as'] ?? 'e2e';
  return reply.redirect(`${PUBLIC}/auth/callback?code=${encodeURIComponent(as)}&state=${encodeURIComponent(state)}`);
});
worker.start();
await app.listen({ host: '127.0.0.1', port });
