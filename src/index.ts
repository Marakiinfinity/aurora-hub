// Entry point: config, database (migrations on start), Redis, the webhook
// worker, the GitHub sync jobs and the HTTP server, in one process.

import pino from 'pino';
import { githubOAuth } from './auth/github-oauth.js';
import { ownerRoles, ownersOf } from './auth/roster.js';
import { RECHECK_MS } from './auth/routes.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import { githubAccount } from './auth/sign-in-people.js';
import { recheckSoon, seedConfigTeams, signInTeamsOf } from './auth/sign-in-teams.js';
import { cachedTeamMembers, orgTeams, teamLogins, teamMembers, teamMembership, withoutWaiting } from './auth/team.js';
import { type GrantOAuth, parseKey, UserGrants } from './auth/user-grants.js';
import { githubAccess, loadConfig } from './config/config.js';
import { issuesFresh, releaseQuietClaims } from './contribute/release.js';
import { retryHubOnlyClaims } from './contribute/store.js';
import { openDb } from './db/client.js';
import { QUIET_RELEASE_DAYS } from './domain/contribute.js';
import { cachedQaOptions, readQaOptions } from './github/board-qa.js';
import { type AppClient, createAppClient, createTokenClient, type GitHubApi } from './github/client.js';
import { abandonQueued, SWITCHED, WriteWorker } from './github/write-queue.js';
import { missingWritePermissions } from './github/writes.js';
import { buildServer } from './http/server.js';
import { queueApproved } from './ideas/store.js';
import { Notifier } from './notify/notifier.js';
import { webRoot } from './paths.js';
import { createPlanClient } from './plan/client.js';
import { forgetPlanTasks, PlanTaskJobs } from './plan/sync.js';
import { Pusher } from './push/pusher.js';
import { loadVapid } from './push/vapid.js';
import { claudeSteps, githubSource, StepsDrafter } from './qa/steps-drafter.js';
import { openRedis } from './redis.js';
import { claudeBatches, claudeComplete, claudePlan, ShowcaseDrafter } from './showcase/drafter.js';
import { recomputePrStates } from './state/pr-state-store.js';
import { readHistory } from './sync/history.js';
import { pruneSyncData } from './sync/store.js';
import { backfill, getMeta, reconcile, redeliverFailed, type SyncContext, SyncJobs } from './sync/sync.js';
import type { Snapshot } from './widgets/model.js';
import { WidgetService } from './widgets/service.js';
import { findRepoId } from './widgets/snapshot.js';
import { pruneSpans } from './work/lanes.js';
import { forgetSilentReporters } from './work/report.js';
import { pruneDeliveries, QueueWorker } from './worker/queue.js';

const log = pino({ level: process.env.LOG_LEVEL ?? 'info' });
const config = loadConfig();
const { db, close: closeDb } = await openDb(config.databaseUrl);
log.info('database migrated');
const bus = openRedis(config.redisUrl);

// Widgets recompute after any change and publish widget:<id> on Redis.
// Chat notifications ride on the same snapshots (Discord, or Slack-compatible).
const notifier = config.notifyWebhookUrls.length
  ? new Notifier({
      db,
      urls: config.notifyWebhookUrls,
      rules: config.notifications.rules,
      hubUrl: config.publicUrl,
      log: (msg, extra) => log.warn({ extra }, msg),
    })
  : null;
if (!notifier) log.warn('no NOTIFY_WEBHOOK_URLS: chat notifications are off');
// Notifications to a person's own devices when one of their agents waits for them.
const vapid = await loadVapid(db);
// The config's owners, each pinned to the GitHub account that first signs in with their login.
const owners = ownersOf(db, config.owners);
// The write path (docs/writes.md): with the App only, each kind behind its switch.
const access = githubAccess(config);
const switches = {
  claims: access === 'app' && config.writes.claims,
  status: access === 'app' && config.writes.status,
  ideas: access === 'app' && config.writes.ideas,
  issues: access === 'app' && config.writes.issues,
};
// Only on issues read from GitHub lately: after a restart or an outage, an issue's last update may
// be days old, and a claim on it look quiet that isn't.
const releaseQuiet = async (snap: Snapshot) => {
  if (!switches.claims || !(await issuesFresh(db))) return;
  const released = await releaseQuietClaims(db, snap, switches);
  if (!released.length) return;
  log.info({ issues: released }, `quiet claims released after ${QUIET_RELEASE_DAYS} days`);
  writer?.wake();
  widgets.schedule();
};
const pusher = new Pusher({
  db,
  vapid,
  publicUrl: config.publicUrl,
  log: (msg, extra) => log.warn({ extra }, msg),
  info: (msg, extra) => log.info({ extra }, msg),
  // Each person's Act now, from what they may see: what their devices are told of. An owner is a
  // planner here too: the role is added on each read, never stored (src/auth/roster.ts).
  workOf: async (v) => widgets.work({ login: v.login, roles: await ownerRoles(owners, v, v.roles) }),
});
// The founders team's logins, once GitHub access is set up below.
let founderLogins: (() => Promise<string[]>) | undefined;
const widgets = new WidgetService({
  db,
  bus,
  config,
  founders: () => founderLogins?.() ?? Promise.resolve([]),
  log: (msg, err) => log.error({ err }, msg),
  onSnapshot: async (snap) => {
    await Promise.all([
      notifier?.onSnapshot(snap),
      pusher.onSnapshot(snap),
      releaseQuiet(snap).catch((err) => log.error({ err }, 'quiet claims release failed')),
    ]);
  },
  releaseDays: switches.claims ? QUIET_RELEASE_DAYS : null,
});
const onPrsChanged = (repoId: number, numbers: number[]) => {
  log.debug({ repoId, numbers }, 'prs changed');
  widgets.schedule();
};

const worker = new QueueWorker(
  db,
  async (p) => {
    // What the webhook carried counts at once; the GraphQL refresh completes it.
    if (p.repoId && p.prs.length) {
      await recomputePrStates(db, p.repoId, config.hiddenLabels, p.prs);
      await onPrsChanged(p.repoId, p.prs);
    } else {
      widgets.schedule(); // issues, workflow runs
    }
  },
  (msg, err) => log.error({ err }, msg),
);

// Sign-in, and people's leave to comment as them: the App's user authorization.
const oauth =
  config.github.clientId && config.github.clientSecret
    ? githubOAuth({
        clientId: config.github.clientId,
        clientSecret: config.github.clientSecret,
        log: (msg, err) => log.warn({ err }, msg),
      })
    : null;
/**
 * People's leave to comment as them: kept with the App (a user token writes
 * only where the App is installed) and a key to keep them with. Offered, and
 * used, only with a write that needs it: a claim's "I'm taking this one."
 * (`writes.claims`); with it off, those given before can still be stopped,
 * and are revoked when someone leaves the team.
 */
let grants: UserGrants | null = null;
if (access === 'app' && oauth && config.userTokenKey) {
  try {
    grants = new UserGrants(db, oauth as GrantOAuth, parseKey(config.userTokenKey), (msg, err) =>
      log.warn({ err }, msg),
    );
  } catch (err) {
    log.error({ err }, 'USER_TOKEN_KEY is not usable: the Hub keeps no authorization to comment as anyone');
  }
} else if (access === 'app' && switches.claims && !config.userTokenKey)
  log.info("no USER_TOKEN_KEY: outside contributors' claims stay on the Hub until GitHub can assign them");
if (switches.issues && !config.userTokenKey)
  log.warn(
    'writes.issues is on but there is no USER_TOKEN_KEY: the issue panel writes nothing (its comments are as the person)',
  );

// GitHub access: the App's installation token, or a read-only personal token.
let gh: GitHubApi | null = null;
let appClient: AppClient | null = null;
if (access === 'app') {
  appClient = await createAppClient({
    appId: config.github.appId as string,
    privateKey: config.github.privateKey as string,
    owner: config.repo.owner,
    repo: config.repo.name,
    personToken: (login) =>
      (switches.claims || switches.issues) && grants ? grants.tokenFor(login) : Promise.resolve(null),
    personRefused: async (login, token) => (grants ? grants.forget(login, token) : true),
  });
  gh = appClient;
  log.info({ permissions: appClient.permissions }, 'GitHub access: the App installation');
  // The App's settings may ask for more than the organisation accepted: say so once, here.
  for (const m of missingWritePermissions(appClient.permissions, switches))
    log.warn(
      `${m.switch} is on, but the App's installation lacks ${m.permission}: an organisation owner accepts it on the installation page (docs/github-app.md)`,
    );
} else if (access === 'token') {
  const t = await createTokenClient(config.github.token as string);
  gh = t;
  log.info(
    { login: t.login, scopes: t.scopes ?? 'fine-grained' },
    'GitHub access: a personal token (no App); missed webhooks wait for the reconcile',
  );
} else {
  log.warn('no GitHub access (App or GITHUB_TOKEN): no backfill, refresh or reconcile');
}

let jobs: SyncJobs | null = null;
if (gh) {
  const ctx: SyncContext = {
    db,
    gh,
    owner: config.repo.owner,
    name: config.repo.name,
    hiddenLabels: config.hiddenLabels,
    projectName: config.project.name,
    onPrsChanged,
    // A failed job hands its Error: logged as one, with its message and GraphQL errors.
    log: (msg, extra) => (extra instanceof Error ? log.error({ err: extra }, msg) : log.info({ extra }, msg)),
  };
  // With a token (no App), open issues are read less often: they cost the user's own quota.
  jobs = new SyncJobs(ctx, access === 'token' ? { issuesEveryMs: 30 * 60_000 } : {});
  // In the background: the webhook endpoint answers from the first second.
  void (async () => {
    try {
      // First start: the full backfill. A restart: catch up on what changed while down.
      if (!(await getMeta(db, 'backfill'))) await backfill(ctx);
      else await reconcile(ctx);
      // Once the backfill is recorded, the notifier may take its first states.
      widgets.schedule();
      // The Releases page's history, until read once: in the background, as it takes minutes.
      if (!(await getMeta(db, 'history'))) void readHistory(ctx);
      // Only the App can ask GitHub to resend failed deliveries; with a
      // token, the reconcile catches up instead.
      if (appClient && process.env.REDELIVER_ON_START !== 'false') await redeliverFailed(db, appClient, 24, ctx.log);
    } catch (err) {
      log.error({ err }, 'start-up sync failed; the reconcile will retry');
    }
    jobs?.start();
  })();
}

// The Viewer's tasks, from its It's a Plan project: apart from GitHub's quota and jobs.
let planJobs: PlanTaskJobs | null = null;
if (config.plan && config.planApiKey) {
  planJobs = new PlanTaskJobs(
    {
      db,
      plan: createPlanClient({ apiUrl: config.plan.apiUrl, project: config.plan.project, key: config.planApiKey }),
      project: config.plan.project,
      rules: { areas: config.ideas.areas, gridCheckColumn: config.plan.gridCheckColumn },
      onChanged: () => widgets.schedule(),
      log: (msg, extra) => log.warn({ err: extra }, msg),
    },
    config.plan.everyMinutes * 60_000,
  );
  await planJobs.prepare();
  planJobs.start();
} else {
  // No project to read: the tasks of an earlier one would only be stale.
  await forgetPlanTasks(db);
  if (config.plan) log.warn('plan is set but PLAN_API_KEY is not: no Tasks list');
}

{
  const added = await seedConfigTeams(db, config.signIn.teams);
  if (added.length) {
    log.info({ teams: added }, 'sign-in teams of hub.config.yaml added to the Team page');
    // Their members' roles follow at their next request, not within the hour.
    await recheckSoon(db, new Date(), RECHECK_MS);
  }
}
// The sign-in teams, as the planners list them on the Team page: read on every check.
const signInTeams = signInTeamsOf(db);
if (!config.owners.length && !(await signInTeams()).length)
  log.warn('no sign-in team and no owners: only the people listed by login can sign in');
const members = gh
  ? cachedTeamMembers(
      () => teamMembers(gh as GitHubApi, config.signIn.org, signInTeams),
      undefined,
      undefined,
      (err) => log.warn({ err }, 'could not list the sign-in teams: People shows who has signed in'),
    )
  : undefined;
if (gh)
  founderLogins = withoutWaiting(
    cachedTeamMembers(
      async () => {
        const logins = await teamLogins(gh as GitHubApi, config.repo.owner, config.founders.team);
        // A team GitHub doesn't know reads as no members (oneTeamMembers).
        if (!logins.length)
          log.warn({ team: config.founders.team }, 'the founders team lists nobody: no founder moves in Today');
        return logins;
      },
      60 * 60_000,
      undefined,
      (err) => log.warn({ err }, 'could not list the founders team: no founder moves in Today'),
      // A founder joined or left: their moves, and what they see, follow at once.
      () => widgets.schedule(),
    ),
    () => widgets.schedule(),
  );
const writer =
  appClient && (switches.claims || switches.status || switches.ideas || switches.issues)
    ? new WriteWorker(
        db,
        appClient.writer,
        () => findRepoId(db, config.repo.owner, config.repo.name),
        () => widgets.refresh(),
        (msg, err) => log.error({ err }, msg),
        undefined,
        config.project.name,
        {
          url: (id) => `${config.publicUrl.replace(/\/$/, '')}/ideas#idea-${id}`,
          issueType: config.ideas.issueType,
        },
      )
    : null;
if ((config.writes.claims || config.writes.status || config.writes.ideas || config.writes.issues) && !appClient)
  log.warn('writes are on in hub.config.yaml, but the Hub has no GitHub App: nothing is written to GitHub');
// A kind switched off never sends what was queued (weeks later, it could undo what was done on GitHub since).
await abandonQueued(db, [
  ...(switches.claims ? SWITCHED.claims : []),
  ...(switches.status ? SWITCHED.status : []),
  ...(switches.ideas ? SWITCHED.ideas : []),
  ...(switches.issues ? SWITCHED.issues : []),
]);
// Ideas approved while the switch was off get their issue now.
if (switches.ideas) {
  const queued = await queueApproved(db);
  if (queued.length) log.info({ ideas: queued }, "approved ideas' issues queued");
}
// A claim goes quiet with the clock alone: the snapshot is taken again at least hourly to see it.
const releaseTimer = switches.claims ? setInterval(() => widgets.schedule(), 3_600_000) : null;
releaseTimer?.unref();
// The Showcase's drafts (docs/showcase.md): only with a Claude API key.
const drafter = config.anthropicApiKey
  ? new ShowcaseDrafter({
      db,
      repo: config.repo,
      bots: config.bots,
      complete: claudeComplete(config.anthropicApiKey),
      // An editor waits on it in the page: half a minute, no retry.
      redraftWith: claudeComplete(config.anthropicApiKey, { timeout: 30_000, maxRetries: 0 }),
      planWith: claudePlan(config.anthropicApiKey),
      batches: claudeBatches(config.anthropicApiKey),
      onError: (msg, err) => (err ? log.error({ err }, msg) : log.warn(msg)),
      onDrafted: (n) => log.info({ drafts: n }, 'showcase entries drafted'),
    })
  : null;
if (!drafter) log.info('no secrets/anthropic_api_key: the Showcase drafts no entries');
// Test steps for a QA when a fix PR gives none (docs/dashboard.md): the key, and GitHub to read the issue and diff.
const stepsDrafter =
  config.anthropicApiKey && gh
    ? new StepsDrafter({
        db,
        read: githubSource(gh, config.repo),
        draftWith: claudeSteps(config.anthropicApiKey),
        onError: (msg, err) => (err ? log.error({ err }, msg) : log.warn(msg)),
      })
    : undefined;

const app = await buildServer({
  trustProxy: config.trustProxy,
  granted: grants ? async (id) => (await (grants as UserGrants).info(id)) !== null : undefined,
  db,
  bus,
  repo: { owner: config.repo.owner, name: config.repo.name },
  // Links to the tasks: only when they are read.
  plan: config.plan && config.planApiKey ? { webUrl: config.plan.webUrl, project: config.plan.project } : null,
  owners,
  teamMembers: members,
  orgTeams: gh ? () => orgTeams(gh as GitHubApi, config.signIn.org) : undefined,
  onSignInTeamsChanged: () => members?.clear(),
  githubAccount: gh ? (login) => githubAccount(gh as GitHubApi, login) : undefined,
  bots: config.bots,
  push: { vapid, test: (userId) => pusher.test(userId) },
  status: { access, startedAt: new Date().toISOString() },
  webhookSecret: config.github.webhookSecret,
  onEnqueued: () => worker.wake(),
  writes: {
    claims: switches.claims,
    status: switches.status,
    ideas: switches.ideas,
    asPerson: switches.claims && !!grants,
    // Every write from the issue panel starts with a comment as the person: none without their leave kept.
    issues: switches.issues && !!grants,
    queued: () => writer?.wake(),
  },
  // A planner's QA: the board's QA field's options, read with the App, which sets them.
  qaOptions:
    switches.status && appClient
      ? cachedQaOptions(
          (
            (app: AppClient) => () =>
              readQaOptions(app, config.repo.owner, config.project.name)
          )(appClient),
          undefined,
          (err) => log.warn({ err }, "could not read the board's QA field: no QA to name from the Hub"),
        )
      : undefined,
  ideaAreas: config.ideas.areas,
  drafter: drafter ?? undefined,
  stepsDrafter,
  logger: log,
  widgets,
  webRoot,
  calendar: config.calendarToken
    ? {
        token: config.calendarToken,
        repo: config.repo,
        publicUrl: config.publicUrl,
        includeNightlies: config.calendar.includeNightlies,
      }
    : undefined,
  auth: {
    publicUrl: config.publicUrl,
    org: config.signIn.org,
    teams: async () => (await signInTeams()).map((t) => t.team),
    sessionSecret: config.sessionSecret,
    oauth,
    isMember: gh ? teamMembership(gh, config.signIn.org, signInTeams) : null,
    grants,
    grantsOffered: switches.claims || switches.issues,
    onGranted: async (user) => {
      const n = await retryHubOnlyClaims(db, user.login);
      if (n) log.info({ login: user.login, claims: n }, 'claims held on the Hub tried again');
      writer?.wake();
    },
  },
});
{
  const missing = [
    !gh && 'GitHub access (the App, or secrets/github_token)',
    !config.github.clientId && 'GITHUB_CLIENT_ID in .env',
    !config.github.clientSecret && 'secrets/github_client_secret',
    !config.sessionSecret && 'secrets/session_secret',
  ].filter(Boolean);
  if (missing.length) log.warn({ missing }, `sign-in is off: missing ${missing.join(', ')}`);
}
// Each on its own: one failing doesn't hide another's failure.
const purge = () =>
  Promise.all(
    Object.entries({
      sessions: () => purgeExpiredSessions(db, new Date()),
      reporters: () => forgetSilentReporters(db, new Date()),
      'agent lanes': () => pruneSpans(db, new Date()),
      'webhook deliveries': async () => {
        const n = await pruneDeliveries(db, new Date());
        if (n) log.info({ deliveries: n }, 'old webhook deliveries pruned');
      },
      'comments and check rollups': async () => {
        const n = await pruneSyncData(db, new Date());
        if (n.comments || n.rollups) log.info(n, 'old comments and check rollups pruned');
      },
    }).map(([what, run]) => run().catch((err) => log.error({ err }, `${what} purge failed`))),
  );
void purge();
const purgeTimer = setInterval(purge, 86_400_000);
purgeTimer.unref();

worker.start();
writer?.start();
drafter?.start();
await app.listen({ host: '0.0.0.0', port: config.port });

async function shutdown(signal: string) {
  log.info(`${signal}: shutting down`);
  jobs?.stop();
  planJobs?.stop();
  await drafter?.stop();
  widgets.stop();
  await notifier?.idle();
  clearInterval(purgeTimer);
  if (releaseTimer) clearInterval(releaseTimer);
  await app.close();
  await worker.stop();
  await writer?.stop();
  await bus.close();
  await closeDb();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
