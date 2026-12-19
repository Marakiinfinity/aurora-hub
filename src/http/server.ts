import { sql } from 'drizzle-orm';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { type Owners, ownersOf, rosterOf, withOwners } from '../auth/roster.js';
import { type AuthOptions, registerAuth } from '../auth/routes.js';
import { type GitHubAccount, hasHubPeople, withHubPeople } from '../auth/sign-in-people.js';
import type { OrgTeam, TeamMember } from '../auth/team.js';
import { type CalendarRouteOptions, registerCalendar } from '../calendar/route.js';
import { DEFAULT_TRUST_PROXY, IDEA_AREAS, type TrustProxy } from '../config/config.js';
import type { Db } from '../db/client.js';
import { registerPush } from '../push/routes.js';
import type { Vapid } from '../push/vapid.js';
import type { StepsDrafter } from '../qa/steps-drafter.js';
import type { Bus } from '../redis.js';
import type { ShowcaseDrafter } from '../showcase/drafter.js';
import { webhookRoute } from '../webhooks/route.js';
import type { WidgetService } from '../widgets/service.js';
import { registerWork } from '../work/route.js';
import { StartStore } from '../work/starts.js';
import { registerAccess } from './access.js';
import { registerAgentApi } from './agent.js';
import { registerApi } from './api.js';
import { registerBrowse } from './browse.js';
import { registerClosing } from './closing.js';
import { registerContribute } from './contribute.js';
import { registerIdeas } from './ideas.js';
import { issueWrites } from './issue-writes.js';
import { registerMcp } from './mcp.js';
import { registerPages } from './pages.js';
import { registerPeople } from './people.js';
import { registerPlan } from './plan.js';
import { registerPriorities } from './priorities.js';
import { registerQaRuns } from './qa-runs.js';
import { reviewClaims } from './review-claims.js';
import { registerSearch } from './search.js';
import { registerShowcase } from './showcase.js';
import { registerStatus } from './status.js';
import { takeChecker } from './take.js';
import { viewAsOf } from './viewer.js';
import { registerWeb } from './web.js';

export interface ServerDeps {
  db: Db;
  webhookSecret: string;
  /** Which proxies' X-Forwarded-For gives the client's address (TRUST_PROXY); the private ranges when not given. */
  trustProxy?: TrustProxy;
  /** Redis; health reports it when given, and the websocket listens to it. */
  bus?: Bus;
  /** The widgets; without them (some tests) there is no read API or websocket. */
  widgets?: WidgetService;
  /** Folder of the built web app (dist/web); without it `/` shows a bare page. */
  webRoot?: string;
  /** The calendar feed; off without a CALENDAR_TOKEN. */
  calendar?: Omit<CalendarRouteOptions, 'db'>;
  onEnqueued?: () => void;
  /** A pino logger; none in tests. */
  logger?: FastifyBaseLogger;
  /** The area labels an idea picks from (hub.config.yaml `ideas.areas`); the Aurora Viewer's when not given. */
  ideaAreas?: readonly string[];
  /**
   * The Showcase's drafter, when it drafts (a Claude API key): its drafts
   * shown to the editors only then, and redrafted with their hint.
   */
  drafter?: Pick<ShowcaseDrafter, 'redraft' | 'planRelease' | 'backfillOverview' | 'lastBackfill' | 'startBackfill'>;
  /** Drafts test steps for a QA when a fix PR gives none (a Claude API key and a GitHub reader). */
  stepsDrafter?: Pick<StepsDrafter, 'start' | 'state'>;
  /** The write path (docs/writes.md): its switches, and the worker to wake when a write is queued. */
  writes?: {
    claims: boolean;
    status?: boolean;
    ideas?: boolean;
    asPerson?: boolean;
    /** Comment, close and reopen from the issue panel (src/http/issue-writes.ts). */
    issues?: boolean;
    queued?: () => void;
  };
  /** Whether someone lets the Hub comment as them (src/auth/user-grants.ts); absent: the Hub keeps no one's. */
  granted?: (userId: number) => Promise<boolean>;
  /** The board's QA field's options (src/github/board-qa.ts), for a planner naming an issue's QA. */
  qaOptions?: () => Promise<string[]>;
  /** The Hub's repository, for the reporters and the board; Aurora-Viewer/Aurora-Viewer when not given (tests). */
  repo?: { owner: string; name: string };
  /** The It's a Plan project the Viewer's tasks come from (hub.config.yaml `plan`). */
  plan?: { webUrl: string; project: string } | null;
  /** Logins left out of the board, like everywhere (hub.config.yaml `bots`). */
  bots?: string[];
  /** hub.config.yaml `owners`: planners always, whatever the teams (src/auth/roster.ts); logins, or pinned already. */
  owners?: string[] | Owners;
  /** The sign-in teams' members with their roles and teams, for the roster. */
  teamMembers?: () => Promise<TeamMember[]>;
  /** The organisation's teams, for the planners to add a sign-in team; none can be added without. */
  orgTeams?: () => Promise<OrgTeam[]>;
  /** The planners changed the sign-in teams: their members are read again. */
  onSignInTeamsChanged?: () => void;
  /** A GitHub account by login, for the planners to let someone sign in by it; nobody can be listed without. */
  githubAccount?: (login: string) => Promise<GitHubAccount | null>;
  /** The status panel's facts about this Hub. */
  status?: { access: string; startedAt: string };
  /** Notifications (Web Push); off without. */
  push?: { vapid: Vapid; test?: (userId: number) => Promise<number> };
  /** Sign-in; without it every protected route refuses. */
  auth?: Omit<AuthOptions, 'db'>;
  /** How often an open websocket's session is checked again (30 s; shorter in tests). */
  sessionCheckMs?: number;
}

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  // The client's address (the sign-in and OAuth limits key on it, the log shows it) is the one
  // the trusted proxy saw, not the left-most X-Forwarded-For entry a client can write itself.
  const trustProxy = deps.trustProxy ?? DEFAULT_TRUST_PROXY;
  const app = deps.logger
    ? Fastify({ loggerInstance: deps.logger, trustProxy })
    : Fastify({ logger: false, trustProxy });

  // Docker polls it every 30 s: keep it out of the info log. Anyone can ask,
  // so it says what is down, and the log says why (an error names hosts and ports).
  app.get('/healthz', { logLevel: 'warn' }, async (req, reply) => {
    const checks: Record<string, string> = {};
    try {
      await deps.db.execute(sql`select 1`);
      checks.db = 'ok';
    } catch (err) {
      req.log.warn({ err }, 'health: database down');
      checks.db = 'down';
    }
    if (deps.bus) {
      try {
        await deps.bus.ping();
        checks.redis = 'ok';
      } catch (err) {
        req.log.warn({ err }, 'health: redis down');
        checks.redis = 'down';
      }
    }
    const ok = Object.values(checks).every((v) => v === 'ok');
    return reply.code(ok ? 200 : 503).send({ ok, checks });
  });

  if (deps.calendar) await registerCalendar(app, { db: deps.db, ...deps.calendar });

  // The roster, every People list's: the teams' members, the people listed by login and the owners.
  const owners = Array.isArray(deps.owners) ? ownersOf(deps.db, deps.owners) : (deps.owners ?? ownersOf(deps.db, []));
  const members = rosterOf(deps.db, owners, deps.teamMembers);
  const viewAs = viewAsOf({ teamMembers: members });

  // Encapsulated: its raw-body parser applies to the webhook route only.
  const web = deps.webRoot ? await registerWeb(app, deps.webRoot) : null;
  await registerAuth(app, {
    db: deps.db,
    publicUrl: 'http://localhost:8080',
    org: '',
    teams: [],
    sessionSecret: null,
    oauth: null,
    ...deps.auth,
    // The people the planners list by login, and the owners, are let in by any check (src/auth/roster.ts).
    isMember: deps.auth?.isMember ? withOwners(owners, withHubPeople(deps.db, deps.auth.isMember)) : null,
    owners,
    peopleListed: () => hasHubPeople(deps.db),
    serveApp: web ?? undefined,
    accessOf: deps.widgets ? (u) => (deps.widgets as WidgetService).accessFor(u) : undefined,
  });
  await registerWork(app, {
    db: deps.db,
    repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
    onReport: () => deps.widgets?.schedule(),
    now: deps.auth?.now,
    workOf: deps.widgets ? (viewer) => (deps.widgets as WidgetService).work(viewer) : undefined,
    snapshotOf: deps.widgets ? async (viewer) => (await (deps.widgets as WidgetService).view(viewer)).snap : undefined,
    // The ids the tray reads are keyed with it: a secret only the server holds.
    idSecret: deps.auth?.sessionSecret ? `tray-ids:${deps.auth.sessionSecret}` : undefined,
    publicUrl: deps.auth?.publicUrl,
  });
  if (deps.push)
    await registerPush(app, {
      db: deps.db,
      vapid: deps.push.vapid,
      test: deps.push.test,
      workOf: deps.widgets ? (v) => (deps.widgets as WidgetService).work(v) : undefined,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      now: deps.auth?.now,
    });
  await registerStatus(app, {
    db: deps.db,
    access: deps.status?.access ?? 'none',
    startedAt: deps.status?.startedAt ?? new Date().toISOString(),
    now: deps.auth?.now,
  });
  // What these send depends on the reader's access, which the widget
  // service knows: without it, they are not served at all.
  if (deps.widgets && deps.bus) {
    await registerBrowse(app, {
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      plan: deps.plan ?? null,
    });
    await registerSearch(app, {
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      plan: deps.plan ?? null,
    });
    // Start requests to PCs, an issue's or a PR's review (src/work/starts.ts).
    const starts = new StartStore();
    const claims = reviewClaims({
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      widgets: deps.widgets,
      writes: { claims: !!deps.writes?.claims, queued: deps.writes?.queued },
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      starts,
    });
    await registerApi(app, {
      db: deps.db,
      viewAs,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      bus: deps.bus,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      sessionCheckMs: deps.sessionCheckMs,
      prClaim: claims.claimFor,
    });
    await claims.register(app);
    await registerAgentApi(app, {
      widgets: deps.widgets,
      bus: deps.bus,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      checkMs: deps.sessionCheckMs,
    });
    await registerMcp(app, {
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      // As registerAuth decides whether sign-in, and with it the agents' OAuth, is on.
      signIn: !!(deps.auth?.sessionSecret && deps.auth.oauth && deps.auth.isMember),
    });
    const panelWrites = issueWrites({
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      writes: { issues: !!deps.writes?.issues, status: !!deps.writes?.status, queued: deps.writes?.queued },
      granted: deps.granted ?? null,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      qaOptions: deps.qaOptions,
    });
    await panelWrites.register(app);
    const take = takeChecker(deps.widgets);
    const pages = await registerPages(app, {
      db: deps.db,
      viewAs,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      teamMembers: members,
      issueActions: panelWrites.actionsFor,
      // Free for them: one they claimed already is theirs, the panel's Start on my PC alone.
      mayTake: async (u, n) => {
        const t = await take(n, u.login, u.roles);
        return 'ok' in t && t.ok === 'free';
      },
      qaPick: panelWrites.qaPickFor,
      qaAssign: panelWrites.qaAssignFor,
      showcaseDrafts: !!deps.drafter,
      stepsDrafting: !!deps.stepsDrafter,
    });
    await registerQaRuns(app, {
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      writes: { issues: !!deps.writes?.issues, status: !!deps.writes?.status, queued: deps.writes?.queued },
      granted: deps.granted ?? null,
      steps: deps.stepsDrafter,
    });
    await registerContribute(app, {
      db: deps.db,
      writes: deps.writes,
      viewAs,
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      teamMembers: members,
      starts,
      reviewStarted: claims.reviewStarted,
    });
    await registerIdeas(app, {
      db: deps.db,
      areas: deps.ideaAreas ?? IDEA_AREAS,
      widgets: deps.widgets,
      writes: deps.writes,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
    });
    await registerShowcase(app, {
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      drafter: deps.drafter,
      owners,
      showcase: pages.showcase,
    });
    await registerPlan(app, { widgets: deps.widgets, teamMembers: members, viewAs });
    await registerClosing(app, {
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      widgets: deps.widgets,
      writes: { issues: !!deps.writes?.issues, status: !!deps.writes?.status, queued: deps.writes?.queued },
      granted: deps.granted ?? null,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
    });
    await registerPriorities(app, {
      db: deps.db,
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      teamMembers: members,
      now: deps.auth?.now,
    });
    await registerPeople(app, {
      db: deps.db,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      teamMembers: members,
    });
    await registerAccess(app, {
      db: deps.db,
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      teamMembers: members,
      orgTeams: deps.orgTeams,
      githubAccount: deps.githubAccount,
      onTeamsChanged: deps.onSignInTeamsChanged,
      now: deps.auth?.now,
      recheckMs: deps.auth?.recheckMs,
    });
  }

  await app.register(webhookRoute, {
    db: deps.db,
    secret: deps.webhookSecret,
    onEnqueued: deps.onEnqueued,
    repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
  });

  return app;
}
