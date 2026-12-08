// Someone's Hub name and custom role (docs/access.md, "Nicknames and custom
// roles"). Everyone signed in reads them: every page shows the nickname in
// place of the login, read again when it changes there and when another page
// is opened or comes back into view (web/src/names.tsx); no card holds it.
// Someone sets their own nickname; a planner sets anyone's, and their custom
// role. Nothing here reaches GitHub.
//
//   GET /api/profiles                                 everyone's nickname and custom role  (signed in)
//   PUT /api/profiles/:login/nickname {nickname}      sets or clears (null, "") a nickname  (themselves, planners)
//   PUT /api/profiles/:login/custom-role {customRole} sets or clears (null) a custom role   (planners)

import { type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPlanner, GITHUB_LOGIN as LOGIN } from '../access/access.js';
import type { RosterEntry } from '../auth/roster.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests, users } from '../db/schema.js';
import { cleanCustomRole, cleanNickname, nameKey, type PersonProfile } from '../domain/people.js';
import { loadProfiles, setCustomRole, setNickname } from '../people/profiles.js';

export interface PeopleOptions {
  db: Db;
  publicUrl: string;
  /** The roster (src/auth/roster.ts): whose nickname and custom role may be set, and the logins a nickname may not take. */
  teamMembers?: () => Promise<RosterEntry[]>;
}

/** `GET /api/profiles`: everyone with a nickname or a custom role. */
export interface ProfilesAnswer {
  people: PersonProfile[];
}

export async function registerPeople(app: FastifyInstance, o: PeopleOptions) {
  const origin = new URL(o.publicUrl).origin;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const write = { preHandler: [sameOrigin, app.requireSession, noStore] };
  /** The login of the URL, lower case, or null when it isn't one. */
  const loginOf = (req: FastifyRequest) => {
    const { login } = req.params as { login: string };
    return LOGIN.test(login) ? login.toLowerCase() : null;
  };
  const roster = async () => (await o.teamMembers?.()) ?? [];

  app.get('/api/profiles', { preHandler: [app.requireUser, noStore] }, async (): Promise<ProfilesAnswer> => {
    return { people: await loadProfiles(o.db) };
  });

  app.put('/api/profiles/:login/nickname', write, async (req, reply) => {
    const login = loginOf(req);
    if (!login) return reply.code(400).send({ error: 'not a GitHub login' });
    const me = user(req);
    if (login !== me.login.toLowerCase() && !isPlanner(me.roles))
      return reply.code(403).send({ error: 'only they or a planner can change their nickname' });
    const raw = (req.body as { nickname?: unknown } | undefined)?.nickname;
    if (raw === undefined) return reply.code(400).send({ error: 'nickname: text, or null to clear it' });
    const nickname = cleanNickname(raw);
    if (nickname !== null && typeof nickname === 'object') return reply.code(400).send(nickname);
    const team = await roster();
    if (nickname !== null && login !== me.login.toLowerCase() && !team.some((m) => m.login.toLowerCase() === login))
      return reply.code(400).send({ error: `${login} is not on the team` });
    // Nobody may pass for someone else: no one else's login (on the team, who signed in once, or who wrote or
    // was assigned a PR or an issue the Hub shows: outside contributors too) nor nickname.
    const known = [
      ...team.map((m) => m.login),
      ...(await o.db.select({ login: users.login }).from(users)).map((u) => u.login),
      ...(nickname === null ? [] : await seenAs(o.db, nameKey(nickname))),
    ];
    const taken = await setNickname(o.db, login, nickname, me.login, known);
    if (taken) return reply.code(409).send({ error: `nickname: ${taken.takenBy} goes by that name already` });
    return reply.code(204).send();
  });

  app.put('/api/profiles/:login/custom-role', write, async (req, reply) => {
    const login = loginOf(req);
    if (!login) return reply.code(400).send({ error: 'not a GitHub login' });
    const me = user(req);
    if (!isPlanner(me.roles)) return reply.code(403).send({ error: 'only a planner can give a custom role' });
    const raw = (req.body as { customRole?: unknown } | undefined)?.customRole;
    if (raw === undefined) return reply.code(400).send({ error: 'customRole: {text, icon}, or null to clear it' });
    const role = cleanCustomRole(raw);
    if (role !== null && 'error' in role) return reply.code(400).send(role);
    if (role && !(await roster()).some((m) => m.login.toLowerCase() === login))
      return reply.code(400).send({ error: `${login} is not on the team` });
    await setCustomRole(o.db, login, role, me.login);
    return reply.code(204).send();
  });
}

/**
 * The logins of the PRs' and issues' authors and assignees that `key` (src/domain/people.ts `nameKey`) is,
 * case ignored: people the dashboard names who may never sign in. Only those, not all of them.
 */
async function seenAs(db: Db, key: string): Promise<string[]> {
  const is = (login: SQL) => sql`lower(${login}) = ${key}`;
  const assignees = db
    .select({ login: sql<string>`jsonb_array_elements_text(${issues.assignees})`.as('login') })
    .from(issues)
    .as('assignees');
  const [prs, authors, assigned] = await Promise.all([
    db
      .selectDistinct({ login: pullRequests.authorLogin })
      .from(pullRequests)
      .where(is(sql`${pullRequests.authorLogin}`)),
    db
      .selectDistinct({ login: issues.authorLogin })
      .from(issues)
      .where(is(sql`${issues.authorLogin}`)),
    db
      .selectDistinct({ login: assignees.login })
      .from(assignees)
      .where(is(sql`${assignees.login}`)),
  ]);
  return [...prs, ...authors, ...assigned].map((r) => r.login).filter((l): l is string => !!l);
}
