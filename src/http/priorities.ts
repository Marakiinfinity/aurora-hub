// My queue's priorities: the profiles, the team focus and each person's
// profile. The planners' alone (hub.config.yaml `planners`; the owner's
// decision): they read them, preview an order and set everything: the
// shared profiles, the team focus, and each person's profile and own
// labels. Anyone else is refused. Nothing here reaches GitHub.
//
//   GET    /api/priorities                 → profiles, choices, members, history, known labels  (planners)
//   POST   /api/priorities/preview {entries, teamEntries?} → the order a profile gives, the team focus after it  (planners)
//   POST   /api/priorities/profiles {name, description, entries}  (planners)
//   PUT    /api/priorities/profiles/:id {…}                         (planners)
//   DELETE /api/priorities/profiles/:id                             (planners)
//   PUT    /api/priorities/team {profileId|null}                   (planners)
//   PUT    /api/priorities/pick {profileId|null, login?}  someone's profile          (planners)
//   PUT    /api/priorities/mine {entries, login?}  someone's own labels, made their profile (planners);
//          409 with `overlaps` when another person's own labels have one of them
//   DELETE /api/priorities/mine?login=                                              (planners)
// Without `login`, the planner's own.

import { asc } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { SessionUser } from '../auth/sessions.js';
import type { TeamMember } from '../auth/team.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema.js';
import { focusOf, type ProfileEntry, type QueueProfile, rankingEntries } from '../domain/priorities.js';
import {
  cleanEntries,
  cleanProfile,
  createProfile,
  deleteOwnLabels,
  deleteProfile,
  listProfiles,
  loadQueueChoice,
  recentLog,
  saveOwnLabels,
  setChoice,
  TEAM,
  updateProfile,
} from '../priorities/store.js';
import { previewQueue } from '../widgets/model.js';
import type { WidgetService } from '../widgets/service.js';
import { viewerOf } from './viewer.js';

export interface PrioritiesOptions {
  db: Db;
  widgets: WidgetService;
  publicUrl: string;
  planners: string[];
  /** The sign-in teams' members (GitHub), so a planner can set someone's profile before their first visit. */
  teamMembers?: () => Promise<TeamMember[]>;
}

export type QueueProfileView = QueueProfile & { updatedBy: string; updatedAt: string };

export interface PrioritiesAnswer {
  /** Who is asking (lower case): their own labels are the profile whose owner this is. */
  login: string;
  /** The signed-in person is a planner. */
  canEdit: boolean;
  planners: string[];
  profiles: QueueProfileView[];
  teamProfileId: number | null;
  myProfileId: number | null;
  /** The sign-in team, everyone who has signed in and whoever has own labels, with their profile. */
  members: { login: string; profileId: number | null; signedIn: boolean }[];
  /** Labels on open issues and PRs, for the editor's suggestions. */
  labels: string[];
  log: { at: string; by: string; text: string }[];
}

const LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;

export async function registerPriorities(app: FastifyInstance, o: PrioritiesOptions) {
  const origin = new URL(o.publicUrl).origin;
  const planners = new Set(o.planners.map((p) => p.toLowerCase()));
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  // As for the tokens: SameSite=Lax keeps the cookie off cross-site POSTs,
  // the Origin check covers PUT and DELETE.
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const isPlanner = (req: FastifyRequest) => planners.has(user(req).login.toLowerCase());
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(req)) return reply.code(403).send({ error: 'only a planner can change this' });
  };
  const plannerWrite = { preHandler: [sameOrigin, app.requireSession, plannerOnly, noStore] };
  // The owner's decision: the priority system (profiles, who has which, the history) is the planners' alone.
  const plannerSees = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(req)) return reply.code(403).send({ error: 'the Priorities are for the planners' });
  };
  const plannerRead = { preHandler: [app.requireUser, noStore, plannerSees] };
  const changed = () => o.widgets.schedule();
  const profileId = (v: unknown): number | null | undefined =>
    v === null ? null : Number.isSafeInteger(v) && (v as number) > 0 ? (v as number) : undefined;

  app.get('/api/priorities', plannerRead, async (req): Promise<PrioritiesAnswer> => {
    const me = user(req).login.toLowerCase();
    const choice = await loadQueueChoice(o.db);
    // The labels of what they see only.
    const { snap } = await o.widgets.view(viewerOf(req));
    const signedIn = await o.db.select({ login: users.login }).from(users).orderBy(asc(users.login));
    const seen = new Set(signedIn.map((u) => u.login.toLowerCase()));
    const teamLogins = ((await o.teamMembers?.()) ?? []).map((m) => m.login);
    // Whoever has own labels too (a teammate who left before signing in): their labels hold, so a
    // planner must be able to see and free them.
    const holders = choice.profiles.flatMap((p) => (p.owner ? [p.owner] : []));
    const others = [...teamLogins, ...holders].filter((l) => {
      const k = l.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    const members = [
      ...signedIn.map((u) => ({ login: u.login, signedIn: true })),
      ...others.map((login) => ({ login, signedIn: false })),
    ].sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }));
    const known = new Set<string>();
    for (const x of [...snap.issues, ...snap.prs]) for (const l of x.labels) known.add(l);
    const { team, mine } = focusOf(choice, me);
    return {
      login: me,
      canEdit: isPlanner(req),
      planners: o.planners,
      profiles: await listProfiles(o.db),
      teamProfileId: team?.id ?? null,
      myProfileId: mine?.id ?? null,
      members: members.map((m) => ({ ...m, profileId: choice.picks[m.login.toLowerCase()] ?? null })),
      labels: [...known].sort((a, b) => a.localeCompare(b)),
      log: await recentLog(o.db),
    };
  });

  app.post('/api/priorities/preview', plannerRead, async (req, reply) => {
    const body = (req.body ?? {}) as { entries?: unknown; teamEntries?: unknown };
    const entries = cleanEntries(body.entries);
    const team = cleanEntries(body.teamEntries ?? []);
    if (typeof entries === 'string') return reply.code(400).send({ error: `entries: ${entries}` });
    if (typeof team === 'string') return reply.code(400).send({ error: `teamEntries: ${team}` });
    // Combined as a person's profile and the team focus are.
    const as = (e: ProfileEntry[]) => ({ id: 0, name: '', description: '', entries: e });
    const { snap } = await o.widgets.view(viewerOf(req));
    return previewQueue(snap, rankingEntries(as(team), as(entries)));
  });

  app.post('/api/priorities/profiles', plannerWrite, async (req, reply) => {
    const p = cleanProfile(req.body);
    if (typeof p === 'string') return reply.code(400).send({ error: p });
    const id = await createProfile(o.db, p, user(req).login);
    if (id === 'taken') return reply.code(409).send({ error: `a profile is already called "${p.name}"` });
    if (id === 'full') return reply.code(409).send({ error: 'too many profiles: delete one you no longer use' });
    changed();
    return reply.code(201).send({ id });
  });

  app.put('/api/priorities/profiles/:id', plannerWrite, async (req, reply) => {
    const id = profileId(Number((req.params as { id: string }).id));
    const p = cleanProfile(req.body);
    if (typeof p === 'string') return reply.code(400).send({ error: p });
    const r = id ? await updateProfile(o.db, id, p, user(req).login) : 'missing';
    if (r === 'missing') return reply.code(404).send({ error: 'no such profile' });
    if (r === 'taken') return reply.code(409).send({ error: `a profile is already called "${p.name}"` });
    changed();
    return reply.code(204).send();
  });

  app.delete('/api/priorities/profiles/:id', plannerWrite, async (req, reply) => {
    const id = profileId(Number((req.params as { id: string }).id));
    if (!id || !(await deleteProfile(o.db, id, user(req).login)))
      return reply.code(404).send({ error: 'no such profile' });
    changed();
    return reply.code(204).send();
  });

  const chose = (r: 'ok' | 'missing' | 'not-allowed', reply: FastifyReply) => {
    if (r === 'missing') return reply.code(404).send({ error: 'no such profile' });
    if (r === 'not-allowed') return reply.code(400).send({ error: "that is someone's own labels" });
    changed();
    return reply.code(204).send();
  };

  app.put('/api/priorities/team', plannerWrite, async (req, reply) => {
    const id = profileId((req.body as { profileId?: unknown } | undefined)?.profileId);
    if (id === undefined) return reply.code(400).send({ error: 'profileId is a profile id or null' });
    return chose(await setChoice(o.db, TEAM, id, user(req).login), reply);
  });

  /** Whose profile or own labels a planner's request is about: `login`'s, or the planner's own. */
  const whoseFor = (req: FastifyRequest, reply: FastifyReply, login: unknown): string | null => {
    if (login === undefined || login === null) return user(req).login.toLowerCase();
    if (typeof login !== 'string' || !LOGIN.test(login)) {
      reply.code(400).send({ error: 'not a GitHub login' });
      return null;
    }
    return login.toLowerCase();
  };

  app.put('/api/priorities/pick', plannerWrite, async (req, reply) => {
    const body = (req.body ?? {}) as { profileId?: unknown; login?: unknown };
    const id = profileId(body.profileId);
    if (id === undefined) return reply.code(400).send({ error: 'profileId is a profile id or null' });
    const whose = whoseFor(req, reply, body.login);
    if (!whose) return reply;
    return chose(await setChoice(o.db, whose, id, user(req).login), reply);
  });

  // Someone's own labels, set by a planner; they become that person's profile.
  app.put('/api/priorities/mine', plannerWrite, async (req, reply) => {
    const body = (req.body ?? {}) as { entries?: unknown; login?: unknown };
    const whose = whoseFor(req, reply, body.login);
    if (!whose) return reply;
    const entries = cleanEntries(body.entries);
    if (typeof entries === 'string') return reply.code(400).send({ error: entries });
    const saved = await saveOwnLabels(o.db, whose, entries, user(req).login);
    if (saved === 'taken')
      return reply.code(409).send({ error: `a shared profile is called "@${whose}": a planner renames it first` });
    if (typeof saved === 'object')
      return reply.code(409).send({
        error: `already in someone else's own labels: ${saved.overlaps.map((x) => `${x.label} (${x.owner})`).join(', ')}. Two people's own labels don't share a label.`,
        overlaps: saved.overlaps,
      });
    changed();
    return reply.code(200).send({ id: saved });
  });

  app.delete('/api/priorities/mine', plannerWrite, async (req, reply) => {
    const whose = whoseFor(req, reply, (req.query as { login?: unknown }).login);
    if (!whose) return reply;
    if (!(await deleteOwnLabels(o.db, whose, user(req).login)))
      return reply.code(404).send({ error: 'no own labels to remove' });
    changed();
    return reply.code(204).send();
  });
}
