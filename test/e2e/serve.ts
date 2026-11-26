// The Hub for the UI smoke test: fixture PRs in PGlite, the real server and
// built web app (dist/web), a stand-in sign-in that needs no GitHub, and the
// webhook worker. Never used outside tests: it lets anyone in.
// npx tsx test/e2e/serve.ts   (PORT, default 18087)

import { buildServer } from '../../src/http/server.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storeHead } from '../../src/sync/repo-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { WidgetService } from '../../src/widgets/service.js';
import { QueueWorker } from '../../src/worker/queue.js';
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
];
await db.transaction(async (tx) => {
  for (const n of nodes) await storePrNode(tx, REPO.id, { ...n, authorAssociation: 'MEMBER' }, at);
});
await recomputePrStates(db, REPO.id, hidden);
await storeHead(db, REPO.id, {
  oid: 'e2e-main',
  committedDate: at,
  messageHeadline: 'feat: the main branch',
  statusCheckRollup: { state: 'SUCCESS', contexts: { nodes: [] } },
});

const bus = localBus();
const widgets = new WidgetService({ db, bus, config: { repo: REPO, bots: [] } });
const worker = new QueueWorker(db, async (p) => {
  if (p.repoId && p.prs.length) await recomputePrStates(db, p.repoId, hidden, p.prs);
  widgets.schedule();
});
const app = await buildServer({
  db,
  bus,
  widgets,
  webhookSecret: E2E_SECRET,
  onEnqueued: () => worker.wake(),
  webRoot: new URL('../../dist/web', import.meta.url).pathname,
  auth: {
    publicUrl: PUBLIC,
    org: 'Aurora-Viewer',
    team: 'Devs',
    sessionSecret: 'e2e-session-secret-e2e-session-secret-e2e',
    oauth: {
      authorizeUrl: ({ state }) => `${PUBLIC}/auth/callback?code=e2e&state=${state}`,
      userFromCode: async () => ({ id: 1, login: 'tester', name: 'Tester', avatarUrl: null }),
    },
    isMember: async () => 'active',
  },
});
worker.start();
await app.listen({ host: '127.0.0.1', port });
