// The access half of the Team page (web/src/Team.tsx, web/src/Access.tsx), for the planners only (the
// planner role): who may sign in and who sees what (src/access/).
//
//   GET /api/access                   the roles and their rules, the people, the labels, the history
//   PUT /api/access/roles/:role       {rule|null}   a role's rule (one of the fixed roles but planner); null: its members see only their own
//   PUT /api/access/people/:login     {exceptions|null}   a person's exceptions to their roles' rule; null: none
//   GET /api/access/org-teams                       the organisation's teams, to add one
//   PUT /api/access/teams/:team       {role}        adds a sign-in team, or gives it another role (one of the fixed roles)
//   DELETE /api/access/teams/:team                  removes a sign-in team
//   PUT /api/access/logins/:login     {role}        lets someone sign in by their login, or gives them another role
//   DELETE /api/access/logins/:login                takes them off the list
//
// A rule's change is applied before the answer: every open page is sent its
// widgets again. A team's change reaches those signed in at their next
// membership check, made due at once (src/auth/sign-in-teams.ts). Every team
// can be changed here, the ones hub.config.yaml added too: its `owners` are
// let in whatever the teams, so nobody locks everyone out. Someone listed
// by login (src/auth/sign-in-people.ts) is kept by their GitHub user id, read
// from GitHub when they are added; a change reaches them at their next
// request.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  EVERYTHING,
  type Exceptions,
  GITHUB_LOGIN,
  isPlanner,
  isRole,
  OWN,
  PLANNER_ROLE,
  ROLES,
  type Role,
  type Rule,
  rolesRule,
  ruleIn,
} from '../access/access.js';
import { cleanExceptions, cleanRule, loadAccessRules, recentAccessLog, setAccessRule } from '../access/store.js';
import type { RosterEntry, RosterSource } from '../auth/roster.js';
import { RECHECK_MS } from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import {
  type GitHubAccount,
  loadHubPeople,
  recheckPersonSoon,
  removeHubPerson,
  setHubPerson,
} from '../auth/sign-in-people.js';
import { loadHubTeams, recheckSoon, removeHubTeam, setHubTeam } from '../auth/sign-in-teams.js';
import type { OrgTeam } from '../auth/team.js';
import type { Db } from '../db/client.js';
import { loadWriteLog, type WriteLine } from '../github/write-queue.js';
import type { WidgetService } from '../widgets/service.js';

export interface AccessOptions {
  db: Db;
  widgets: WidgetService;
  publicUrl: string;
  /** The roster (src/auth/roster.ts), so a planner can set someone's rule before their first visit. */
  teamMembers?: () => Promise<RosterEntry[]>;
  /** The organisation's teams (GitHub); without it, no team can be added. */
  orgTeams?: () => Promise<OrgTeam[]>;
  /** The sign-in teams changed: their members are read again. */
  onTeamsChanged?: () => void;
  /** A GitHub account by login (GitHub); without it, nobody can be listed. */
  githubAccount?: (login: string) => Promise<GitHubAccount | null>;
  now?: () => Date;
  /** The membership recheck's interval (src/auth/routes.ts), to make everyone due after a team change. */
  recheckMs?: number;
}

export interface AccessTeam {
  /** The GitHub team's slug. */
  team: string;
  name: string;
  role: string;
  /** A planner's login, or `hub.config.yaml` for the config's teams. */
  addedBy: string;
  addedAt: string;
}

/** Someone the planners let sign in by their login. */
export interface AccessLogin {
  login: string;
  role: string;
  addedBy: string;
  addedAt: string;
}

/** One of the fixed roles, a row of the access table. */
export interface AccessRole {
  role: Role;
  /** The sign-in teams giving it, by name. */
  teams: string[];
  /** The people listed by login with it. */
  logins: string[];
  /** Null: its members see only their own (`ownRule`). The planner's: everything, not to be changed. */
  rule: Rule | null;
  /** The planner role: sees everything, no rule to set. */
  locked: boolean;
}

export interface AccessPerson {
  login: string;
  roles: string[];
  signedIn: boolean;
  /** Their last sign-in, or null. */
  lastSignInAt: string | null;
  /** How they get in; none for someone off the roster who still has a rule. */
  sources: RosterSource[];
  /** A planner sees everything, whatever the rules. */
  planner: boolean;
  /** Their exceptions to their roles' rule; null: none. */
  exceptions: Exceptions | null;
  /** Their roles' rule alone, what an exception's level replaces. */
  rolesRule: Rule;
}

export interface AccessAnswer {
  /** Who may sign in: the sign-in teams. */
  teams: AccessTeam[];
  /** The roles a team or login can give, in order. */
  roleNames: Role[];
  /** Whether a team can be added: the Hub can read the organisation's teams. */
  canAddTeams: boolean;
  /** Who may sign in by their login, outside the teams. */
  logins: AccessLogin[];
  /** Whether someone can be listed: the Hub can look a login up on GitHub. */
  canAddLogins: boolean;
  roles: AccessRole[];
  people: AccessPerson[];
  /** What a role without a rule shows. */
  ownRule: Rule;
  /** Labels on open issues and PRs, for the editor's suggestions. */
  labels: string[];
  log: { at: string; by: string; text: string }[];
  /**
   * The Hub's writes to GitHub, newest first (docs/writes.md): who asked,
   * what, whether it went through, and the issue's address.
   */
  writes: (WriteLine & { url: string | null })[];
}

const LOGIN = GITHUB_LOGIN;
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });

export async function registerAccess(app: FastifyInstance, o: AccessOptions) {
  const origin = new URL(o.publicUrl).origin;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(user(req).roles))
      return reply.code(403).send({ error: 'only a planner can see or change who sees what' });
  };
  const plannerRead = { preHandler: [app.requireSession, plannerOnly, noStore] };
  const plannerWrite = { preHandler: [sameOrigin, app.requireSession, plannerOnly, noStore] };

  const now = o.now ?? (() => new Date());

  /** Each role, with the names of the teams giving it and the logins listed with it. */
  const configured = async () => {
    const given = new Map(ROLES.map((r) => [r as string, { teams: [] as string[], logins: [] as string[] }]));
    for (const t of await loadHubTeams(o.db)) given.get(t.role)?.teams.push(t.name);
    for (const p of await loadHubPeople(o.db)) given.get(p.role)?.logins.push(p.login);
    return given;
  };

  app.get('/api/access', plannerRead, async (): Promise<AccessAnswer> => {
    const rules = await loadAccessRules(o.db);
    const signIn: AccessTeam[] = (await loadHubTeams(o.db)).map(({ team, name, role, addedBy, addedAt }) => ({
      team,
      name,
      role,
      addedBy,
      addedAt,
    }));
    const given = await configured();
    // In the fixed order; a planner sees everything: their role has no rule to set.
    const roles: AccessRole[] = ROLES.map((role) => ({
      role,
      teams: given.get(role)?.teams ?? [],
      logins: given.get(role)?.logins ?? [],
      rule: role === PLANNER_ROLE ? EVERYTHING : ruleIn(rules.roles, role),
      locked: role === PLANNER_ROLE,
    }));

    // The roster, then whoever still has exceptions (so a planner can remove them).
    const people = new Map<
      string,
      { login: string; roles: string[]; signedIn: boolean; lastSignInAt: string | null; sources: RosterSource[] }
    >();
    for (const m of (await o.teamMembers?.()) ?? [])
      people.set(m.login.toLowerCase(), {
        login: m.login,
        roles: m.roles,
        signedIn: m.lastSignInAt !== null,
        lastSignInAt: m.lastSignInAt,
        sources: m.sources,
      });
    for (const login of Object.keys(rules.people))
      if (!people.has(login)) people.set(login, { login, roles: [], signedIn: false, lastSignInAt: null, sources: [] });

    const snap = await o.widgets.current();
    const labels = new Set<string>();
    for (const x of [...snap.issues, ...snap.prs]) for (const l of x.labels) labels.add(l);
    return {
      teams: signIn,
      roleNames: [...ROLES],
      canAddTeams: !!o.orgTeams,
      logins: (await loadHubPeople(o.db))
        .map(({ login, role, addedBy, addedAt }) => ({ login, role, addedBy, addedAt }))
        .sort((a, b) => byName(a.login, b.login)),
      canAddLogins: !!o.githubAccount,
      roles,
      people: [...people.values()]
        .map((p) => ({
          ...p,
          planner: isPlanner(p.roles),
          exceptions: ruleIn(rules.people, p.login.toLowerCase()),
          rolesRule: rolesRule(p.roles, rules),
        }))
        .sort((a, b) => byName(a.login, b.login)),
      ownRule: OWN,
      labels: [...labels].sort((a, b) => a.localeCompare(b)),
      log: await recentAccessLog(o.db),
      writes: (await loadWriteLog(o.db)).map((w) => ({
        ...w,
        // What it made (a comment), or the issue it was on; none for an idea's issue GitHub didn't open.
        url:
          w.url ??
          (snap.repo && w.number !== null
            ? `https://github.com/${snap.repo.owner}/${snap.repo.name}/issues/${w.number}`
            : null),
      })),
    };
  });

  /** The body's rule: a rule, null to remove it, or what is wrong. */
  const ruleOf = (req: FastifyRequest): Rule | null | string => {
    const body = (req.body ?? {}) as { rule?: unknown };
    if (body.rule === null) return null;
    if (body.rule === undefined) return 'rule: a rule, or null to remove it';
    const rule = cleanRule(body.rule);
    return typeof rule === 'string' ? `rule: ${rule}` : rule;
  };

  app.put('/api/access/roles/:role', plannerWrite, async (req, reply) => {
    const { role } = req.params as { role: string };
    if (!isRole(role)) return reply.code(400).send({ error: `not a role: ${ROLES.join(', ')}` });
    if (role === PLANNER_ROLE)
      return reply.code(400).send({ error: 'a planner sees everything: the role has no rule' });
    const rule = ruleOf(req);
    if (typeof rule === 'string') return reply.code(400).send({ error: rule });
    const done = await setAccessRule(o.db, { role }, rule, user(req).login);
    if (!done) return reply.code(404).send({ error: `the ${role} role has no rule` });
    // Applied before answering: a read right after already follows it.
    await o.widgets.applyRules();
    return reply.code(204).send();
  });

  app.put('/api/access/people/:login', plannerWrite, async (req, reply) => {
    const { login } = req.params as { login: string };
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
    const body = (req.body ?? {}) as { exceptions?: unknown };
    if (body.exceptions === undefined)
      return reply.code(400).send({ error: 'exceptions: their exceptions, or null to remove them' });
    const ex = body.exceptions === null ? null : cleanExceptions(body.exceptions);
    if (typeof ex === 'string') return reply.code(400).send({ error: `exceptions: ${ex}` });
    const done = await setAccessRule(o.db, { login }, ex, user(req).login);
    if (!done) return reply.code(404).send({ error: `${login} has no exceptions` });
    // Applied before answering: a read right after already follows it.
    await o.widgets.applyRules();
    return reply.code(204).send();
  });

  /** The organisation's teams, or why not; null when the Hub has no GitHub access. */
  const readOrgTeams = async (req: FastifyRequest): Promise<OrgTeam[] | string | null> => {
    if (!o.orgTeams) return null;
    try {
      return await o.orgTeams();
    } catch (err) {
      req.log.warn({ err }, "could not list the organisation's teams");
      return "could not read the organisation's teams from GitHub (the App's Members: Read)";
    }
  };

  app.get('/api/access/org-teams', plannerRead, async (req, reply) => {
    const teams = await readOrgTeams(req);
    if (teams === null) return reply.code(503).send({ error: 'the Hub has no GitHub access to read the teams' });
    if (typeof teams === 'string') return reply.code(502).send({ error: teams });
    return { teams: teams.sort((a, b) => byName(a.name, b.name)) };
  });

  const teamsChanged = async () => {
    o.onTeamsChanged?.();
    await recheckSoon(o.db, now(), o.recheckMs ?? RECHECK_MS);
  };

  /** The body's role, or null when it is not one. */
  const roleOf = (req: FastifyRequest): Role | null => {
    const { role } = (req.body ?? {}) as { role?: unknown };
    return isRole(role) ? role : null;
  };
  const BAD_ROLE = `role: one of ${ROLES.join(', ')}`;

  app.put('/api/access/teams/:team', plannerWrite, async (req, reply) => {
    const { team } = req.params as { team: string };
    const role = roleOf(req);
    if (!role) return reply.code(400).send({ error: BAD_ROLE });
    const teams = await readOrgTeams(req);
    if (teams === null) return reply.code(503).send({ error: 'the Hub has no GitHub access to read the teams' });
    if (typeof teams === 'string') return reply.code(502).send({ error: teams });
    const found = teams.find((t) => t.slug.toLowerCase() === team.toLowerCase());
    if (!found) return reply.code(404).send({ error: `the organisation has no team ${team}` });
    const done = await setHubTeam(o.db, { team: found.slug, name: found.name, role }, user(req).login);
    if (done !== 'same') await teamsChanged();
    return reply.code(204).send();
  });

  app.delete('/api/access/teams/:team', plannerWrite, async (req, reply) => {
    const { team } = req.params as { team: string };
    if (!(await removeHubTeam(o.db, team, user(req).login)))
      return reply.code(404).send({ error: `${team} is not a sign-in team` });
    await teamsChanged();
    return reply.code(204).send();
  });

  const personChanged = (githubId: number) => recheckPersonSoon(o.db, githubId, now(), o.recheckMs ?? RECHECK_MS);

  app.put('/api/access/logins/:login', plannerWrite, async (req, reply) => {
    const { login } = req.params as { login: string };
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
    const role = roleOf(req);
    if (!role) return reply.code(400).send({ error: BAD_ROLE });
    // Someone listed keeps their id: a new role doesn't ask GitHub, which
    // might give a renamed login's new owner instead.
    const listed = (await loadHubPeople(o.db)).find((p) => p.login.toLowerCase() === login.toLowerCase());
    let found: GitHubAccount | null = listed ? { id: listed.githubId, login: listed.login } : null;
    if (!found) {
      if (!o.githubAccount) return reply.code(503).send({ error: 'the Hub has no GitHub access to look the login up' });
      try {
        found = await o.githubAccount(login);
      } catch (err) {
        req.log.warn({ err, login }, 'could not look a login up on GitHub');
        return reply.code(502).send({ error: 'could not look the login up on GitHub' });
      }
      if (!found) return reply.code(404).send({ error: `GitHub has no user ${login}` });
    }
    const done = await setHubPerson(o.db, { ...found, role }, user(req).login);
    if (done !== 'same') await personChanged(found.id);
    return reply.code(204).send();
  });

  app.delete('/api/access/logins/:login', plannerWrite, async (req, reply) => {
    const { login } = req.params as { login: string };
    // Their sessions and API tokens end with it.
    if (!(await removeHubPerson(o.db, login, user(req).login)))
      return reply.code(404).send({ error: `${login} is not listed` });
    return reply.code(204).send();
  });
}
