// The planners' steering: the team's Focus, reviews before new work, devs'
// offers, and each person's Areas. The planners' alone (the planner role; the owner's
// decision): they read them, preview an order and set them. Anyone else is
// refused. Nothing here reaches GitHub.
//
//   GET  /api/priorities                     → the Focus, reviews first, the people and their Areas, history  (planners)
//   POST /api/priorities/preview {focus?, reviewsFirst?, areas?, areaEpics?}  → the order they give (no focus: the one in force) (planners)
//   PUT  /api/priorities/focus {focus|null}   sets or clears the Focus                                          (planners)
//   PUT  /api/priorities/reviews {first}      the PRs to review before new work, or among it                    (planners)
//   PUT  /api/priorities/dev-offers {on}      devs offered the open issues of their Areas, or not               (planners)
//   GET  /api/highlights                  the issues and PRs highlighted, with their titles               (planners)
//   GET  /api/highlights/:number/people   the team, whether each can see #number (the picker), and where it
//                                         stands in their queue (Who sees it)                               (planners)
//   PUT  /api/highlights/:number {note?, for?}  highlights an open issue or PR, for everyone or the people
//                                         named (each must see it)                                          (planners)
//   DELETE /api/highlights/:number        removes a highlight                                               (planners)
//   PUT  /api/priorities/reviewers/:login {reviews, contributors?, duty?}  names someone a reviewer, with the
//                                         contributors they are the reviewer of record for and their weekly
//                                         review duty, or takes them off (planners)
//   PUT  /api/priorities/areas/:login {labels, epics?}  someone's Areas (none removes them; no `epics`: theirs kept);
//                                         the labels and epics others have too                              (planners)

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { isPlanner as plannerRole } from '../access/access.js';
import type { RosterEntry } from '../auth/roster.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import {
  currentMilestone,
  type EpicOverlap,
  entryName,
  epicOverlapsOf,
  type Focus,
  type FocusItem,
  focusEnded,
  type Highlight,
  type LabelOverlap,
  MAX_DUTY,
  MAX_FOCUS,
  MAX_HIGHLIGHT_NOTE,
  overlapsOf,
  type ReviewDuty,
  rankingEntries,
} from '../domain/priorities.js';
import { removeHighlight, setHighlight } from '../priorities/highlights.js';
import {
  cleanAreaEpics,
  cleanAreas,
  cleanFocus,
  type FocusInput,
  loadTeamPriorities,
  MAX_RECORD,
  recentLog,
  setAreas,
  setDevOffers,
  setFocus,
  setReviewer,
  setReviewsFirst,
} from '../priorities/store.js';
import { isEpic } from '../widgets/epics.js';
import { focusInForce, focusNames, previewQueue, type Snapshot, weekDone } from '../widgets/model.js';
import { buildMyWork, type MyWork, type ReasonCode } from '../widgets/my-work.js';
import { areaMatch, authorOf, itemInput, picksUp, type QueuePlace, queuePlace } from '../widgets/reach.js';
import type { WidgetService } from '../widgets/service.js';
import { viewerOf } from './viewer.js';

export interface PrioritiesOptions {
  db: Db;
  widgets: WidgetService;
  publicUrl: string;
  /** The roster (src/auth/roster.ts), so a planner can set someone's Areas before their first visit. */
  teamMembers?: () => Promise<RosterEntry[]>;
  now?: () => Date;
}

/** A Focus item with how it reads. */
export type NamedItem = FocusItem & { name: string };

/** `GET /api/highlights`: each highlight, newest first, with its issue or PR (null: closed, or not synced yet). */
export interface HighlightsAnswer {
  highlights: (Highlight & { item: { kind: 'issue' | 'pr'; title: string; url: string } | null })[];
}

/**
 * `GET /api/highlights/:number/people`: the team, each with their roles and
 * whether they see the item (who may be picked), and for Who sees it
 * (src/widgets/reach.ts): where it stands in their own queue, or, for a dev,
 * the Area or Team Focus item that lets them come across it. With the PR's
 * author and the item's Priority.
 */
export interface HighlightPeopleAnswer {
  people: {
    login: string;
    roles: string[];
    sees: boolean;
    /** Where it stands in their own queue, every role of theirs counted; null: not in it. */
    queue: QueuePlace | null;
    /** A dev without it in their queue, whose Areas or the Team Focus bring it to them: the match. */
    area: string | null;
  }[];
  /** The PR's author and where it stands for them; null for an issue. */
  author: { login: string; reason: ReasonCode } | null;
  /** The item's board Priority (a PR's: the best of its issues'); null for none. */
  priority: string | null;
}

export interface PrioritiesAnswer {
  login: string;
  /** The signed-in person is a planner. */
  canEdit: boolean;
  planners: string[];
  /** The Focus as set; null for none. */
  focus: Focus | null;
  /** Its items as they read (with `follow`, the milestone it follows now). */
  focusItems: NamedItem[];
  /** Why it orders nothing any more; null while it holds (or there is none). */
  ended: { why: 'date'; at: string } | { why: 'milestone'; milestone: number; name: string } | null;
  reviewsFirst: boolean;
  /** Devs are offered the open issues of their Areas, in Up next, to claim. */
  devOffers: boolean;
  /** Who reviews PRs, with the contributors each is the reviewer of record for (none named: everyone reviews). */
  reviewers: {
    login: string;
    contributors: string[];
    /** Their weekly review duty; null: none, the team's order. */
    duty: ReviewDuty | null;
    /** The PRs they reviewed this week, from Monday 00:00 UTC (src/domain/priorities.ts `reviewsThisWeek`). */
    week: number;
  }[];
  /**
   * The roster and whoever else has Areas, with theirs (labels, then epics)
   * and the labels and epics someone else's have too.
   */
  people: {
    login: string;
    signedIn: boolean;
    areas: string[];
    overlaps: LabelOverlap[];
    epics: number[];
    epicOverlaps: EpicOverlap[];
  }[];
  /** The open milestones, oldest first, for the Focus's pickers. */
  milestones: { number: number; title: string }[];
  /** The open epics, for the Focus's pickers. */
  epics: { number: number; title: string }[];
  /** Labels on open issues and PRs, for the suggestions. */
  labels: string[];
  log: { at: string; by: string; text: string }[];
  maxFocus: number;
}

const LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;

/** A Focus item as it reads: its label, or its milestone's or epic's title. */
const named = (snap: Snapshot) => {
  const names = focusNames(snap);
  return (item: FocusItem): NamedItem => ({ ...item, name: entryName({ ...item, hard: false, name: names(item) }) });
};

/** The history's words for a Focus: "crash, v0.10 until 12 Dec (Focus only)". */
function focusWords(f: FocusInput, snap: Snapshot): string {
  const name = named(snap);
  const what = f.follow ? 'the oldest open milestone' : f.items.map((i) => name(i).name).join(', ');
  const until = [
    f.endsAt ? `until ${f.endsAt.slice(0, 16).replace('T', ' ')} UTC` : '',
    f.untilMilestone !== null ? `until ${name({ milestone: f.untilMilestone }).name} ships` : '',
  ]
    .filter(Boolean)
    .join(' or ');
  return `${what}${until ? ` ${until}` : ''} (${f.only ? 'Team Focus only' : 'Team Focus first'})`;
}

/** A duty from a request: null to clear it, undefined when it isn't one. */
function cleanDuty(raw: unknown): ReviewDuty | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== 'object') return undefined;
  const { kind, count } = raw as { kind?: unknown; count?: unknown };
  if (kind === 'most') return count === undefined ? { kind } : undefined;
  if (kind !== 'atLeast' && kind !== 'upTo') return undefined;
  return typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= MAX_DUTY
    ? { kind, count }
    : undefined;
}

export async function registerPriorities(app: FastifyInstance, o: PrioritiesOptions) {
  const origin = new URL(o.publicUrl).origin;
  const now = o.now ?? (() => new Date());
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  // As for the tokens: SameSite=Lax keeps the cookie off cross-site POSTs,
  // the Origin check covers PUT and DELETE.
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const isPlanner = (req: FastifyRequest) => plannerRole(user(req).roles);
  const plannerOnly = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(req)) return reply.code(403).send({ error: 'only a planner can change this' });
  };
  const plannerWrite = { preHandler: [sameOrigin, app.requireSession, plannerOnly, noStore] };
  // The owner's decision: the priorities (the Focus, everyone's Areas, the history) are the planners' alone.
  const plannerSees = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!isPlanner(req)) return reply.code(403).send({ error: 'the Priorities are for the planners' });
  };
  const plannerRead = { preHandler: [app.requireUser, noStore, plannerSees] };
  const changed = () => o.widgets.schedule();

  app.get('/api/priorities', plannerRead, async (req): Promise<PrioritiesAnswer> => {
    const me = user(req).login.toLowerCase();
    const p = await loadTeamPriorities(o.db);
    // The labels, milestones and epics of what they see.
    const { snap } = await o.widgets.view(viewerOf(req));
    const name = named(snap);
    const roster = (await o.teamMembers?.()) ?? [];
    const seen = new Set(roster.map((m) => m.login.toLowerCase()));
    // Whoever has Areas too (a teammate who left): a planner can see and clear them.
    const areaEpics = p.areaEpics ?? {};
    const people = [
      ...roster.map((m) => ({ login: m.login, signedIn: m.lastSignInAt !== null })),
      ...[...new Set([...Object.keys(p.areas), ...Object.keys(areaEpics)])]
        .filter((l) => !seen.has(l))
        .map((login) => ({ login, signedIn: false })),
    ]
      .sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }))
      .map((m) => {
        const areas = p.areas[m.login.toLowerCase()] ?? [];
        const epics = areaEpics[m.login.toLowerCase()] ?? [];
        return {
          ...m,
          areas,
          overlaps: overlapsOf(areas, m.login, p.areas),
          epics,
          epicOverlaps: epicOverlapsOf(epics, m.login, areaEpics),
        };
      });
    const known = new Set<string>();
    for (const x of [...snap.issues, ...snap.prs]) for (const l of x.labels) known.add(l);
    const ended = p.focus ? focusEnded(p.focus, snap.milestones, now().toISOString()) : null;
    const following = p.focus?.follow ? currentMilestone(snap.milestones) : null;
    return {
      login: me,
      canEdit: isPlanner(req),
      planners: roster.filter((m) => plannerRole(m.roles)).map((m) => m.login),
      focus: p.focus,
      focusItems: (following ? [{ milestone: following.number }] : (p.focus?.items ?? [])).map(name),
      ended:
        ended?.why === 'milestone'
          ? { ...ended, name: name({ milestone: ended.milestone }).name }
          : (ended as PrioritiesAnswer['ended']),
      reviewsFirst: p.reviewsFirst,
      devOffers: !!p.devOffers,
      reviewers: Object.entries(p.reviewers ?? {}).map(([login, contributors]) => ({
        login,
        contributors,
        duty: p.reviewDuty?.[login] ?? null,
        week: weekDone(login, snap),
      })),
      people,
      milestones: snap.milestones
        .filter((m) => m.state === 'open')
        .sort((a, b) => a.number - b.number)
        .map(({ number, title }) => ({ number, title })),
      epics: snap.board.filter(isEpic).map(({ number, title }) => ({ number, title })),
      labels: [...known].sort((a, b) => a.localeCompare(b)),
      log: await recentLog(o.db),
      maxFocus: MAX_FOCUS,
    };
  });

  app.post('/api/priorities/preview', plannerRead, async (req, reply) => {
    const body = (req.body ?? {}) as { focus?: unknown; reviewsFirst?: unknown; areas?: unknown; areaEpics?: unknown };
    const areas = cleanAreas(body.areas ?? []);
    if (typeof areas === 'string') return reply.code(400).send({ error: `areas: ${areas}` });
    const areaEpics = cleanAreaEpics(body.areaEpics);
    if (typeof areaEpics === 'string') return reply.code(400).send({ error: `areaEpics: ${areaEpics}` });
    // The Focus as it would order, its end aside: a preview of a Focus being set. Left out: the one in force.
    const { snap } = await o.widgets.view(viewerOf(req));
    let focus: { items: FocusItem[]; only: boolean } = focusInForce(snap);
    if (body.focus === null) focus = { items: [], only: false };
    else if (body.focus !== undefined) {
      const f = cleanFocus({ ...(body.focus as object), endsAt: null, untilMilestone: 1 }, now());
      if (typeof f === 'string') return reply.code(400).send({ error: `focus: ${f}` });
      const m = f.follow ? currentMilestone(snap.milestones) : null;
      focus = { items: f.follow ? (m ? [{ milestone: m.number }] : []) : f.items, only: f.only };
    }
    return previewQueue(snap, rankingEntries(focus, body.reviewsFirst === true, areas, focusNames(snap), areaEpics));
  });

  app.put('/api/priorities/focus', plannerWrite, async (req, reply) => {
    const raw = (req.body as { focus?: unknown } | undefined)?.focus;
    if (raw === undefined) return reply.code(400).send({ error: 'focus: a Team Focus, or null to clear it' });
    if (raw === null) {
      await setFocus(o.db, null, user(req).login, '');
    } else {
      const f = cleanFocus(raw, now());
      if (typeof f === 'string') return reply.code(400).send({ error: `focus: ${f}` });
      const { snap } = await o.widgets.view(viewerOf(req));
      // A milestone that shipped already would end it at once.
      if (
        f.untilMilestone !== null &&
        !snap.milestones.some((m) => m.number === f.untilMilestone && m.state === 'open')
      )
        return reply.code(400).send({ error: 'focus: untilMilestone is an open milestone' });
      const epics = new Set(snap.board.filter(isEpic).map((b) => b.number));
      if (f.items.some((i) => 'epic' in i && !epics.has(i.epic)))
        return reply.code(400).send({ error: 'focus: an epic is an open epic on the board' });
      await setFocus(o.db, f, user(req).login, focusWords(f, snap));
    }
    changed();
    return reply.code(204).send();
  });

  app.put('/api/priorities/reviews', plannerWrite, async (req, reply) => {
    const first = (req.body as { first?: unknown } | undefined)?.first;
    if (typeof first !== 'boolean') return reply.code(400).send({ error: 'first: true or false' });
    await setReviewsFirst(o.db, first, user(req).login);
    changed();
    return reply.code(204).send();
  });

  app.put('/api/priorities/dev-offers', plannerWrite, async (req, reply) => {
    const on = (req.body as { on?: unknown } | undefined)?.on;
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on: true or false' });
    await setDevOffers(o.db, on, user(req).login);
    changed();
    return reply.code(204).send();
  });

  /** Whether someone, with their roles, sees issue or PR `n` under their own access. */
  const sees = async (login: string, roles: string[], n: number) => {
    const { snap } = await o.widgets.view({ login: login.toLowerCase(), roles });
    return snap.issues.some((i) => i.number === n) || snap.prs.some((p) => p.number === n);
  };
  /** An open issue or PR the planner sees, by number: its kind, title and link. */
  const itemOf = (snap: Snapshot, n: number) => {
    const p = snap.prs.find((x) => x.number === n);
    if (p) return { kind: 'pr' as const, title: p.title, url: p.url };
    const i = snap.issues.find((x) => x.number === n);
    return i ? { kind: 'issue' as const, title: i.title, url: i.url } : null;
  };
  const numberOf = (req: FastifyRequest) => {
    const n = Number((req.params as { number: string }).number);
    return Number.isInteger(n) && n > 0 ? n : null;
  };

  app.get('/api/highlights', plannerRead, async (req): Promise<HighlightsAnswer> => {
    const { snap } = await o.widgets.view(viewerOf(req));
    const highlights = (await loadTeamPriorities(o.db)).highlights ?? [];
    return {
      highlights: highlights
        .map((h) => ({ ...h, item: itemOf(snap, h.number) }))
        .sort((a, b) => b.setAt.localeCompare(a.setAt) || a.number - b.number),
    };
  });

  // Each member's queue (Who sees it), built once a snapshot: the card asks again for every item
  // a planner opens, and with every new snapshot. By the scoped snapshot itself: a new one each
  // recompute, and each access its own.
  const queues = new WeakMap<Snapshot, Map<string, MyWork>>();
  const queueOf = (login: string, roles: string[], theirs: Snapshot): MyWork => {
    let built = queues.get(theirs);
    if (!built) {
      built = new Map();
      queues.set(theirs, built);
    }
    const key = `${login} ${roles.join(',')}`;
    let work = built.get(key);
    if (!work) {
      work = buildMyWork(login, theirs, { roles, others: true });
      built.set(key, work);
    }
    return work;
  };

  // Builds every team member's own view and reads their queue: fine for one item, too slow to
  // call for a list.
  app.get('/api/highlights/:number/people', plannerRead, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue or PR number' });
    const { snap } = await o.widgets.view(viewerOf(req));
    const roster = (await o.teamMembers?.()) ?? [];
    const people = await Promise.all(
      roster.map(async (m) => {
        const login = m.login.toLowerCase();
        const theirs = (await o.widgets.view({ login, roles: m.roles })).snap;
        const input = itemInput(theirs, n);
        const queue = input ? queuePlace(queueOf(login, m.roles, theirs), n) : null;
        const area = input && !queue && picksUp(m.roles) ? areaMatch(login, theirs, input) : null;
        return { login: m.login, roles: m.roles, sees: !!input, queue, area };
      }),
    );
    const answer: HighlightPeopleAnswer = {
      people: people.sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' })),
      author: authorOf(snap, n),
      priority: itemInput(snap, n)?.priority ?? null,
    };
    return answer;
  });

  app.put('/api/highlights/:number', plannerWrite, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue or PR number' });
    const body = (req.body ?? {}) as { note?: unknown; for?: unknown };
    let note: string | null = null;
    if (body.note !== undefined && body.note !== null) {
      if (typeof body.note !== 'string') return reply.code(400).send({ error: 'note: text' });
      note = body.note.trim() || null;
      if (note && note.length > MAX_HIGHLIGHT_NOTE)
        return reply.code(400).send({ error: `note: ${MAX_HIGHLIGHT_NOTE} characters at most` });
    }
    let people: string[] = [];
    if (body.for !== undefined) {
      if (!Array.isArray(body.for) || body.for.some((l) => typeof l !== 'string' || !LOGIN.test(l)))
        return reply.code(400).send({ error: 'for: a list of GitHub logins' });
      people = [...new Set((body.for as string[]).map((l) => l.toLowerCase()))];
    }
    const { snap } = await o.widgets.view(viewerOf(req));
    if (!itemOf(snap, n)) return reply.code(400).send({ error: `#${n} is not an open issue or PR` });
    if (people.length) {
      const roster = new Map(((await o.teamMembers?.()) ?? []).map((m) => [m.login.toLowerCase(), m]));
      for (const l of people) {
        const m = roster.get(l);
        if (!m) return reply.code(400).send({ error: `for: ${l} is not on the team` });
        // Never a way round someone's access: they must see it already.
        if (!(await sees(m.login, m.roles, n))) return reply.code(400).send({ error: `for: ${l} can't see #${n}` });
      }
    }
    await setHighlight(o.db, n, note, people, user(req).login);
    changed();
    return reply.code(204).send();
  });

  app.delete('/api/highlights/:number', plannerWrite, async (req, reply) => {
    const n = numberOf(req);
    if (!n) return reply.code(400).send({ error: 'not an issue or PR number' });
    if (!(await removeHighlight(o.db, n, user(req).login)))
      return reply.code(404).send({ error: `#${n} is not highlighted` });
    changed();
    return reply.code(204).send();
  });

  app.put('/api/priorities/reviewers/:login', plannerWrite, async (req, reply) => {
    const { login } = req.params as { login: string };
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
    const who = login.toLowerCase();
    const body = req.body as { reviews?: unknown; contributors?: unknown; duty?: unknown } | undefined;
    if (typeof body?.reviews !== 'boolean') return reply.code(400).send({ error: 'reviews: true or false' });
    // No `duty`: theirs stays (read under setReviewer's lock); null clears it.
    let duty: ReviewDuty | null | undefined;
    if (body.reviews && body.duty !== undefined) {
      duty = cleanDuty(body.duty);
      if (duty === undefined)
        return reply.code(400).send({
          error: `duty: null, {kind: 'most'}, or {kind: 'atLeast' or 'upTo', count: 1 to ${MAX_DUTY}}`,
        });
    }
    // No `contributors`: those they have stay, as the Areas keep their epics.
    let contributors: string[] | undefined;
    if (body.reviews && body.contributors !== undefined) {
      const raw = body.contributors;
      if (!Array.isArray(raw) || raw.some((c) => typeof c !== 'string' || !LOGIN.test(c)))
        return reply.code(400).send({ error: 'contributors: a list of GitHub logins' });
      contributors = [...new Set(raw.map((c: string) => c.toLowerCase()))];
      if (contributors.length > MAX_RECORD)
        return reply.code(400).send({ error: `contributors: ${MAX_RECORD} at most` });
      if (contributors.includes(who))
        return reply.code(400).send({ error: 'contributors: not the reviewer themselves' });
    }
    const done = await setReviewer(o.db, who, body.reviews, contributors, user(req).login, duty);
    if (done === 'none') return reply.code(404).send({ error: `${login} is not a reviewer` });
    // One reviewer of record each: taken from no one silently.
    if (done !== 'done') return reply.code(409).send({ error: `${done.taken}'s reviewer of record is ${done.by}` });
    changed();
    return reply.code(204).send();
  });

  app.put('/api/priorities/areas/:login', plannerWrite, async (req, reply) => {
    const { login } = req.params as { login: string };
    if (!LOGIN.test(login)) return reply.code(400).send({ error: 'not a GitHub login' });
    const body = req.body as { labels?: unknown; epics?: unknown } | undefined;
    const labels = cleanAreas(body?.labels);
    if (typeof labels === 'string') return reply.code(400).send({ error: `labels: ${labels}` });
    // No `epics`: the epics they have stay, so a client that sends only labels changes only those.
    const held = (await loadTeamPriorities(o.db)).areaEpics?.[login.toLowerCase()] ?? [];
    let epics: number[];
    if (body?.epics === undefined) epics = held;
    else {
      const e = cleanAreaEpics(body.epics);
      if (typeof e === 'string') return reply.code(400).send({ error: `epics: ${e}` });
      // Only an epic new to them must be open: one of theirs that has closed since stays until a planner
      // removes it (the readers skip it), so it never blocks an edit of their labels.
      const added = e.filter((n) => !held.includes(n));
      if (added.length) {
        const { snap } = await o.widgets.view(viewerOf(req));
        const open = new Set(snap.board.filter(isEpic).map((b) => b.number));
        const wrong = added.filter((n) => !open.has(n));
        if (wrong.length)
          return reply
            .code(400)
            .send({ error: `epics: ${wrong.map((n) => `#${n}`).join(', ')} is not an open epic on the board` });
      }
      epics = e;
    }
    // None for someone with none: nothing to do.
    if (!(await setAreas(o.db, login, labels, user(req).login, epics)) && (labels.length || epics.length))
      return reply.code(404).send({ error: `${login} has no assigned labels or epics` });
    changed();
    // Two people sharing a label or an epic is allowed: the page warns.
    const { areas, areaEpics } = await loadTeamPriorities(o.db);
    return reply.code(200).send({
      overlaps: overlapsOf(labels, login, areas),
      // Only with epics: someone with labels alone gets the answer as before.
      ...(epics.length ? { epicOverlaps: epicOverlapsOf(epics, login, areaEpics ?? {}) } : {}),
    });
  });
}
