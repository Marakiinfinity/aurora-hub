// The Hub for the UI smoke test: fixture PRs in PGlite, the real server and
// built web app (dist/web), a stand-in sign-in that needs no GitHub, and the
// webhook worker. Never used outside tests: it lets anyone in.
// npx tsx test/e2e/serve.ts   (PORT, default 18087)

import { randomBytes } from 'node:crypto';
import type { GitHubUser } from '../../src/auth/github-oauth.js';
import { seedConfigTeams } from '../../src/auth/sign-in-teams.js';
import { UserGrants } from '../../src/auth/user-grants.js';
import { buildServer } from '../../src/http/server.js';
import { loadVapid } from '../../src/push/vapid.js';
import { StepsDrafter } from '../../src/qa/steps-drafter.js';
import { localBus } from '../../src/redis.js';
import { ShowcaseDrafter } from '../../src/showcase/drafter.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { QueueWorker } from '../../src/worker/queue.js';
import { testDb } from '../helpers/db.js';
import { PLAN } from '../helpers/plan.js';
import {
  CONTRIBUTOR,
  FOUNDERS,
  HIDDEN,
  OFFLINE_PCS,
  PLANNERS,
  QAS,
  REPO,
  seedFixtures,
  seedOfflinePc,
  VISITOR,
} from './fixtures.js';

export const E2E_SECRET = 'e2e-webhook-secret';
const port = Number(process.env.PORT ?? 18087);
const PUBLIC = `http://localhost:${port}`;
const { db } = await testDb();
await seedFixtures(db);
// The sign-in teams, as hub.config.yaml would add them at the first start.
await seedConfigTeams(db, [
  { team: 'Devs', role: 'dev' },
  { team: 'QA', role: 'qa' },
]);

// Letting the Hub comment as you (Settings): GitHub's stand-in gives tokens that are never used.
const grantTokens = () => ({
  access: 'ghu_e2e',
  accessExpiresAt: new Date(Date.now() + 8 * 3_600_000).toISOString(),
  refresh: 'ghr_e2e',
  refreshExpiresAt: new Date(Date.now() + 180 * 86_400_000).toISOString(),
});
const grantOAuth = { refresh: async () => grantTokens(), revoke: async () => {} };

/** Who GitHub's stand-in page signs in, by the `e2e-as` cookie's code. */
const userOf = (code: string): GitHubUser =>
  QAS.includes(code)
    ? { id: 2 + QAS.indexOf(code), login: code, name: null, avatarUrl: null }
    : code === CONTRIBUTOR.login
      ? { ...CONTRIBUTOR, name: null, avatarUrl: null }
      : // A dev and nothing else (the tester is a planner too), for the homes by role.
        code === 'someone'
        ? { id: 20, login: 'someone', name: null, avatarUrl: null }
        : // A dev of their own for nicknames.spec.ts: the names it gives show nowhere else.
          code === 'river'
          ? { id: 22, login: 'river', name: null, avatarUrl: null }
          : // A community manager and nothing else (#146), for their home and sidebar.
            code === 'sky'
            ? { id: 23, login: 'sky', name: null, avatarUrl: null }
            : // An outside contributor with PRs of their own (#47, #48), for Contribute.
              code === VISITOR
              ? { id: 21, login: VISITOR, name: null, avatarUrl: null }
              : { id: 1, login: 'tester', name: 'Tester', avatarUrl: null };

const grants = new UserGrants(db, grantOAuth, randomBytes(32));

const bus = localBus();
const widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] }, founders: async () => FOUNDERS });
const worker = new QueueWorker(db, async (p) => {
  if (p.repoId && p.prs.length) await recomputePrStates(db, p.repoId, HIDDEN, p.prs);
  widgets.schedule();
});
const app = await buildServer({
  db,
  // The tasks (fixtures.ts) link to a stand-in It's a Plan.
  plan: PLAN,
  // Drafts with a stand-in for the Claude API: a hint shows in its blurb (showcase.spec.ts).
  drafter: new ShowcaseDrafter({
    db,
    repo: REPO,
    bots: [],
    complete: async (p) => ({
      title: 'The sign-in screen fits small windows',
      blurb: p.hint ? `Redrafted: ${p.hint}.` : 'Its buttons no longer fall off the edge.',
    }),
    // A plan: the first entry highlighted, and the first two folded (showcase.spec.ts).
    planWith: async (_name, entries) => ({
      headline: 'Steadier chat and sharper skies',
      highlights: entries.slice(0, 1).map((e) => e.id),
      order: entries.map((e) => e.id),
      folds:
        entries.length >= 2
          ? [
              {
                entries: [entries[0]?.id ?? 0, entries[1]?.id ?? 0],
                title: 'Steadier and sharper',
                blurb: 'Both at once.',
              },
            ]
          : [],
    }),
    // A Batch API that sends nothing: the fixtures have no release older than the drafted ones.
    batches: { submit: async () => 'msgbatch_e2e', state: async () => 'ended', results: async function* () {} },
  }),
  // Test steps drafted with stand-ins for GitHub and the Claude API: a hint adds a step (qa-steps.spec).
  stepsDrafter: new StepsDrafter({
    db,
    read: async (n, f) => ({
      issue: { number: n, title: `Issue ${n}`, body: null, comments: [] },
      fix: f == null ? null : { number: f, title: `PR ${f}`, body: null, files: [], changedFiles: 0 },
    }),
    draftWith: async (_s, hint) => ({
      steps: [
        { number: 1, step: 'Turn on Advanced Lighting in Preferences, Graphics.', expect: 'The sky shows clouds.' },
        { number: 2, step: 'Stand in the sun on a region with clouds.', expect: 'Clouds cast moving shadows.' },
        ...(hint ? [{ number: 3, step: `Check ${hint}.`, expect: 'It works as before.' }] : []),
      ],
      spent: [{ model: 'claude-sonnet-5-5', tokens: { input: 9000, output: 700, cacheRead: 0, cacheWrite: 0 } }],
      model: 'claude-sonnet-5-5',
    }),
  }),
  bus,
  widgets,
  webhookSecret: E2E_SECRET,
  // The stand-in user is a planner, as the config's owner.
  owners: PLANNERS,
  // A teammate for People (homes.spec.ts signs them in, a dev alone); the QAs of the QA issues.
  teamMembers: async () => [
    ...['tester', 'someone', 'river'].map((login) => ({ login, roles: ['dev'], teams: ['devs'] })),
    ...QAS.map((login) => ({ login, roles: ['qa'], teams: ['qa'] })),
    // An outside contributor on a sign-in team as contributor (isMember below).
    { login: VISITOR, roles: ['contributor'], teams: ['devs'] },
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
  // The issue panel's writes, queued and never sent: no writer runs here. E2E_WRITES_STATUS=1
  // turns the board's Status on, for a preview of a planner naming an issue's QA; the browser tests
  // keep it off (a QA's report then leaves the board as it is). E2E_WRITES_CLAIMS=1 turns claims
  // on, for a preview of the Claim and Review on my PC buttons; off in the browser tests.
  writes: {
    claims: process.env.E2E_WRITES_CLAIMS === '1',
    issues: true,
    status: process.env.E2E_WRITES_STATUS === '1',
  },
  qaOptions: async () => [...QAS, 'tester'],
  granted: async (id) => (await grants.info(id)) !== null,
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
      userFromCode: async ({ code }) => userOf(code),
      grantFromCode: async ({ code }) => ({ user: userOf(code), tokens: grantTokens() }),
      ...grantOAuth,
    },
    grants,
    // Every spec signs in from this one address.
    signInLimit: { max: 10_000, timeWindow: 60_000 },
    grantsOffered: true,
    // The contributor is on no team: only the planners' list lets them in.
    isMember: async (login) =>
      login === CONTRIBUTOR.login
        ? { state: 'none' }
        : {
            state: 'active',
            roles: QAS.includes(login)
              ? ['qa']
              : login === VISITOR
                ? ['contributor']
                : login === 'sky'
                  ? ['community']
                  : ['dev'],
          },
  },
});
app.get('/e2e/authorize', async (req, reply) => {
  const { state } = req.query as { state: string };
  const as = req.cookies['e2e-as'] ?? 'e2e';
  return reply.redirect(`${PUBLIC}/auth/callback?code=${encodeURIComponent(as)}&state=${encodeURIComponent(state)}`);
});
// A PC a browser test forgets, back as the fixtures seed it: the test can then run twice on this server.
app.post('/e2e/offline-pc', async (req, reply) => {
  const asked = (req.body as { machine?: unknown } | null)?.machine;
  const machine = OFFLINE_PCS.find((pc) => pc === asked);
  if (!machine) return reply.code(400).send({ error: `machine: ${OFFLINE_PCS.join(' or ')}` });
  await seedOfflinePc(db, machine, new Date());
  // Recomputed before the answer: the test opens the page next.
  await widgets.refresh();
  return reply.code(204).send();
});
worker.start();
await app.listen({ host: '127.0.0.1', port });
