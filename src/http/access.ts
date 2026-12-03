// The Access window (web/src/Access.tsx), for the planners only (the
// planner role): who may sign in and who sees what (src/access/).
//
//   GET /api/access                   the roles and their rules, the people, the labels, the history
//   PUT /api/access/roles/:role       {rule|null}   a role's rule; null: its members see only their own
//   PUT /api/access/people/:login     {rule|null}   a person's own rule; null: they follow their roles
//   GET /api/access/org-teams                       the organisation's teams, to add one
//   PUT /api/access/teams/:team       {role}        adds a sign-in team, or gives it another role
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
  GITHUB_LOGIN,
  isPlanner,
  LOGIN_ROLE,
  MAX_ROLE,
  OWN,
  PLANNER_ROLE,
  ROLE_NAME,
  type Rule,
  ruleIn,
} from '../access/access.js';
import { cleanRule, loadAccessRules, recentAccessLog, setAccessRule } from '../access/store.js';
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

export interface AccessRole {
  role: string;
  /** The sign-in teams giving it, by name; none once no team gives it (its rule can still be removed). */
  teams: string[];
  /** The people listed by login with it. */
  logins: string[];
  /** Null: its members see only their own (`ownRule`). */
  rule: Rule | null;
}

export interface AccessPerson {
  login: string;
  roles: string[];
  signedIn: boolean;
  /** How they get in; none for someone off the roster who still has a rule. */
  sources: RosterSource[];
  /** A planner sees everything, whatever the rules. */
  planner: boolean;
  /** Their own rule; null: they follow their roles. */
  rule: Rule | null;
}

export interface AccessAnswer {
  /** Who may sign in: the sign-in teams. */
  teams: AccessTeam[];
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
    const hub = await loadHubTeams(o.db);
    const nameOf = (team: string) => hub.find((h) => h.team === team)?.name ?? team;
    // The role new logins start with, even before anyone has it.
    const given = new Map([[LOGIN_ROLE, { teams: [] as string[], logins: [] as string[] }]]);
    const of = (role: string) => given.get(role) ?? given.set(role, { teams: [], logins: [] }).get(role);
    for (const t of hub) of(t.role)?.teams.push(nameOf(t.team));
    for (const p of await loadHubPeople(o.db)) of(p.role)?.logins.push(p.login);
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
    // A planner sees everything: their role has no rule to set.
    const roleNames = [...new Set([...given.keys(), ...Object.keys(rules.roles)])].filter((r) => r !== PLANNER_ROLE);
    const roles = roleNames.map((role) => ({
      role,
      teams: given.get(role)?.teams ?? [],
      logins: given.get(role)?.logins ?? [],
      rule: ruleIn(rules.roles, role),
    }));

    // The roster, then whoever still has a rule of their own (so a planner can remove it).
    const people = new Map<string, { login: string; roles: string[]; signedIn: boolean; sources: RosterSource[] }>();
    for (const m of (await o.teamMembers?.()) ?? [])
      people.set(m.login.toLowerCase(), {
        login: m.login,
        roles: m.roles,
        signedIn: m.lastSignInAt !== null,
        sources: m.sources,
      });
    for (const login of Object.keys(rules.people))
      if (!people.has(login)) people.set(login, { login, roles: [], signedIn: false, sources: [] });

    const snap = await o.widgets.current();
    const labels = new Set<string>();
    for (const x of [...snap.issues, ...snap.prs]) for (const l of x.labels) labels.add(l);
    return {
      teams: signIn,
      canAddTeams: !!o.orgTeams,
      logins: (await loadHubPeople(o.db))
        .map(({ login, role, addedBy, addedAt }) => ({ login, role, addedBy, addedAt }))
        .sort((a, b) => byName(a.login, b.login)),
      canAddLogins: !!o.githubAccount,
      roles: roles.sort((a, b) => byName(a.role, b.role)),
      people: [...people.values()]
        .map((p) => ({
          ...p,
          planner: isPlanner(p.roles),
          rule: ruleIn(rules.people, p.login.toLowerCase()),
        }))
        .sort((a, b) => byName(a.login, b.login)),
      ownRule: OWN,
      labels: [...labels].sort((a, b) => a.localeCompare(b)),
      log: await recentAccessLog(o.db),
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
    if (!ROLE_NAME.test(role)) return reply.code(400).send({ error: 'not a role' });
    if (role === PLANNER_ROLE)
      return reply.code(400).send({ error: 'a planner sees everything: the role has no rule' });
    const rule = ruleOf(req);
    if (typeof rule === 'string') return reply.code(400).send({ error: rule });
    // A role nobody is given can only lose the rule it kept.
    if (rule && !(await configured()).has(role))
      return reply.code(404).send({ error: `no sign-in team or listed login gives the role ${role}` });
    const done = await setAccessRule(o.db, { role }, rule, user(req).login);
    if (!done) return reply.code(404).send({ error: `the ${role} role has no rule` });
    // Applied before answering: a read right after already follows it.
    await o.widgets.applyRules();
    return reply.code(204).send();
  });

  app.put('/api/access/people/:login', plannerWrite, async (req, reply) => {
    const { login } = req.params as { login: string };
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
    const rule = ruleOf(req);
    if (typeof rule === 'string') return reply.code(400).send({ error: rule });
    const done = await setAccessRule(o.db, { login }, rule, user(req).login);
    if (!done) return reply.code(404).send({ error: `${login} has no rule of their own` });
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
  const roleOf = (req: FastifyRequest): string | null => {
    const { role } = (req.body ?? {}) as { role?: unknown };
    return typeof role === 'string' && ROLE_NAME.test(role) && role.length <= MAX_ROLE ? role : null;
  };
  const BAD_ROLE = `role: lower-case words joined by dashes, at most ${MAX_ROLE} characters`;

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
