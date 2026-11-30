import { sql } from 'drizzle-orm';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { type AuthOptions, registerAuth } from '../auth/routes.js';
import { type GitHubAccount, hasHubPeople, membersWithHubPeople, withHubPeople } from '../auth/sign-in-people.js';
import type { OrgTeam, SignInTeam, TeamMember } from '../auth/team.js';
import { type CalendarRouteOptions, registerCalendar } from '../calendar/route.js';
import type { Db } from '../db/client.js';
import { registerPush } from '../push/routes.js';
import type { Vapid } from '../push/vapid.js';
import type { Bus } from '../redis.js';
import { webhookRoute } from '../webhooks/route.js';
import type { WidgetService } from '../widgets/service.js';
import { registerWork } from '../work/route.js';
import { registerAccess } from './access.js';
import { registerApi } from './api.js';
import { registerBrowse } from './browse.js';
import { registerContribute } from './contribute.js';
import { registerPages } from './pages.js';
import { registerPlan } from './plan.js';
import { registerPriorities } from './priorities.js';
import { registerSearch } from './search.js';
import { registerStatus } from './status.js';
import { viewAsOf } from './viewer.js';
import { registerWeb } from './web.js';

export interface ServerDeps {
  db: Db;
  webhookSecret: string;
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
  /** The Hub's repository, for the reporters and the board; Aurora-Viewer/Aurora-Viewer when not given (tests). */
  repo?: { owner: string; name: string };
  /** Logins left out of the board, like everywhere (hub.config.yaml `bots`). */
  bots?: string[];
  /** Who may edit My queue's priority profiles (hub.config.yaml `planners`). */
  planners?: string[];
  /** The sign-in teams' members with their roles, for the People lists (Priorities, Access). */
  teamMembers?: () => Promise<TeamMember[]>;
  /** hub.config.yaml `signIn.teams`, which the Access window shows locked; the planners add teams on top. */
  signInTeams?: SignInTeam[];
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
  const app = deps.logger
    ? Fastify({ loggerInstance: deps.logger, trustProxy: true })
    : Fastify({ logger: false, trustProxy: true });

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

  // The People lists (Priorities, Access): the teams' members and the people listed by login.
  const members = membersWithHubPeople(deps.db, deps.teamMembers);
  const viewAs = viewAsOf({ planners: deps.planners ?? [], teamMembers: members });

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
    // The people the planners list by login are let in by any check (./access.ts).
    isMember: deps.auth?.isMember ? withHubPeople(deps.db, deps.auth.isMember) : null,
    peopleListed: () => hasHubPeople(deps.db),
    serveApp: web ?? undefined,
    accessOf: deps.widgets ? (u) => (deps.widgets as WidgetService).accessFor(u) : undefined,
  });
  await registerWork(app, {
    db: deps.db,
    repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
    onReport: () => deps.widgets?.schedule(),
    now: deps.auth?.now,
    workOf: deps.widgets
      ? async (viewer) => {
          const w = deps.widgets as WidgetService;
          // The badge's count is the `me` model's, as the sidebar reads it.
          const me = (await w.get('me', viewer)) as unknown as { counts?: { act?: number } };
          return { act: me.counts?.act ?? 0, work: await w.work(viewer) };
        }
      : undefined,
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
    });
    await registerSearch(app, {
      db: deps.db,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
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
    });
    await registerPages(app, {
      db: deps.db,
      viewAs,
      repo: deps.repo ?? { owner: 'Aurora-Viewer', name: 'Aurora-Viewer' },
      bots: deps.bots ?? [],
      widgets: deps.widgets,
      teamMembers: members,
    });
    await registerContribute(app, {
      db: deps.db,
      viewAs,
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      planners: deps.planners ?? [],
      teamMembers: members,
    });
    await registerPlan(app, { widgets: deps.widgets, planners: deps.planners ?? [], teamMembers: members, viewAs });
    await registerPriorities(app, {
      db: deps.db,
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      planners: deps.planners ?? [],
      teamMembers: members,
    });
    await registerAccess(app, {
      db: deps.db,
      widgets: deps.widgets,
      publicUrl: deps.auth?.publicUrl ?? 'http://localhost:8080',
      planners: deps.planners ?? [],
      teams: deps.signInTeams ?? [],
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
