// The Access window (web/src/Access.tsx), for the planners only
// (hub.config.yaml `planners`): who sees what (src/access/).
//
//   GET /api/access                   the roles and their rules, the people, the labels, the history
//   PUT /api/access/roles/:role       {rule|null}   a role's rule; null: its members see only their own
//   PUT /api/access/people/:login     {rule|null}   a person's own rule; null: they follow their roles
//
// A change is applied before the answer: every open page is sent its widgets again.

import { asc } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { OWN, type Rule } from '../access/access.js';
import { cleanRule, loadAccessRules, recentAccessLog, setAccessRule } from '../access/store.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { SignInTeam, TeamMember } from '../auth/team.js';
import { ROLE_NAME } from '../config/config.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import type { WidgetService } from '../widgets/service.js';

export interface AccessOptions {
  db: Db;
  widgets: WidgetService;
  publicUrl: string;
  planners: string[];
  /** hub.config.yaml `signIn.teams`: the roles there are. */
  teams: SignInTeam[];
  /** The sign-in teams' members (GitHub), so a planner can set someone's rule before their first visit. */
  teamMembers?: () => Promise<TeamMember[]>;
}

export interface AccessRole {
  role: string;
  /** The sign-in teams giving it; none for a role whose team left the config (its rule can be removed). */
  teams: string[];
  /** Null: its members see only their own (`ownRule`). */
  rule: Rule | null;
}

export interface AccessPerson {
  login: string;
  roles: string[];
  signedIn: boolean;
  /** A planner sees everything, whatever the rules. */
  planner: boolean;
  /** Their own rule; null: they follow their roles. */
  rule: Rule | null;
}

export interface AccessAnswer {
  roles: AccessRole[];
  people: AccessPerson[];
  /** What a role without a rule shows. */
  ownRule: Rule;
  /** Labels on open issues and PRs, for the editor's suggestions. */
  labels: string[];
  log: { at: string; by: string; text: string }[];
}

const LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' });

export async function registerAccess(app: FastifyInstance, o: AccessOptions) {
  const origin = new URL(o.publicUrl).origin;
  const planners = new Set(o.planners.map((p) => p.toLowerCase()));
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!planners.has(user(req).login.toLowerCase()))
      return reply.code(403).send({ error: 'only a planner can see or change who sees what' });
  };
  const plannerRead = { preHandler: [app.requireSession, plannerOnly, noStore] };
  const plannerWrite = { preHandler: [sameOrigin, app.requireSession, plannerOnly, noStore] };

  const configured = () => {
    const teams = new Map<string, string[]>();
    for (const t of o.teams) teams.set(t.role, [...(teams.get(t.role) ?? []), t.team]);
    return teams;
  };

  app.get('/api/access', plannerRead, async (): Promise<AccessAnswer> => {
    const rules = await loadAccessRules(o.db);
    const teams = configured();
    const roleNames = [...new Set([...teams.keys(), ...Object.keys(rules.roles)])];
    const roles = roleNames.map((role) => ({ role, teams: teams.get(role) ?? [], rule: rules.roles[role] ?? null }));

    // GitHub's answer first (their roles now), then who signed in (their roles then), then who has a rule.
    const people = new Map<string, { login: string; roles: string[]; signedIn: boolean }>();
    for (const m of (await o.teamMembers?.()) ?? [])
      people.set(m.login.toLowerCase(), { login: m.login, roles: m.roles, signedIn: false });
    for (const u of await o.db
      .select({ login: users.login, roles: users.roles })
      .from(users)
      .orderBy(asc(users.login))) {
      const known = people.get(u.login.toLowerCase());
      people.set(u.login.toLowerCase(), { login: u.login, roles: known?.roles ?? u.roles, signedIn: true });
    }
    for (const login of Object.keys(rules.people))
      if (!people.has(login)) people.set(login, { login, roles: [], signedIn: false });

    const snap = await o.widgets.current();
    const labels = new Set<string>();
    for (const x of [...snap.issues, ...snap.prs]) for (const l of x.labels) labels.add(l);
    return {
      roles: roles.sort((a, b) => byName(a.role, b.role)),
      people: [...people.values()]
        .map((p) => ({
          ...p,
          planner: planners.has(p.login.toLowerCase()),
          rule: rules.people[p.login.toLowerCase()] ?? null,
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
    const rule = ruleOf(req);
    if (typeof rule === 'string') return reply.code(400).send({ error: rule });
    // A role no team gives can only lose the rule it kept.
    if (rule && !configured().has(role))
      return reply.code(404).send({ error: `no sign-in team gives the role ${role} (hub.config.yaml signIn.teams)` });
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
}
