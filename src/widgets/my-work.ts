// A person's work: one engine for every personal view (Today, My queue, a
// person's page, the role homes, the badges). Every item of theirs is placed
// once, in the first of five stages that takes it:
//
// 1. act (Act now): their waiting Claude sessions; their PRs that wait on
//    them (red CI, changes asked, a conflict); the reviews they are in or
//    that came back to them; the issues they are to test; for a maintainer
//    dev, the maintainer's moves on the team's PRs (a decision after a
//    review, runs to approve, a PR to merge, a blocked or stuck queue); for
//    a planner, the project manager's items (Triage to sort, In progress
//    with nobody on it, quiet claims, milestones due, people blocked).
// 2. next (Up next): the next PRs to review, their Todo issues, their urgent
//    Triage issues, their claims not started.
// 3. flight (In flight): their In progress issues (quiet ones first), their
//    PRs waiting for a decision, ready or in the merge queue, a reporter's
//    task with commits and no PR.
// 4. others (Waiting on others): their PRs waiting for a review, a slot or
//    runs to be approved; their issues with the QA; their reviews that asked
//    for changes the author hasn't answered yet.
// 5. parked: their drafts and PRs on hold, and whatever a profile's limits
//    left out of act or next, so the counts add up.
//
// Within a stage, My queue's order (src/domain/priorities.ts): the board
// Priority, then the profiles' entries, then the longest waiting; sessions
// come first in act, and the next reviews keep their own order in next. A
// PR waits since it entered its lane (src/domain/pipeline.ts); an issue
// since it was opened, or since its last update when it is urgent and not
// started, or quiet. Epics and bots never show. What a reporter sends is
// optional: without one there are no sessions, reviews in progress or
// tasks, and nothing else changes. Pure, for the tests: the snapshot is the
// one their access scopes (src/access/access.ts).

import { isMaintainer, LOGIN_ROLE, QA_ROLE } from '../access/access.js';
import type { WaitingFor } from '../db/schema.js';
import { type Age, ageOf, maintainerWhy, placeOf } from '../domain/pipeline.js';
import { PR_SLOT_LABEL } from '../domain/pr-slots.js';
import {
  compareRanked,
  isReviewEntry,
  type ProfileEntry,
  type Ranked,
  type RankInput,
  type RankWhy,
  rank,
  withinLimits,
} from '../domain/priorities.js';
import { hasQaLabel } from '../domain/qa.js';
import { isEpic } from './epics.js';
import {
  focusView,
  isOutside,
  nextReviews,
  type PrView,
  prRankInputOf,
  prView,
  type QueueFocus,
  queueEntries,
  type Snapshot,
  type SnapshotPr,
} from './model.js';
import { type BuildsModel, buildBuilds, isOverdue } from './phase2.js';
import { OFFLINE_MS, reviewedPr, waitingSessions } from './work.js';

/** A Claude session waiting for its human, as a person's work shows it. */
export interface TodaySession {
  machine: string;
  /** Its task (worktree name), or null in the main checkout. */
  task: string | null;
  waitingFor: WaitingFor | null;
  startedAt: string | null;
  /** The PR it last ran `gh pr` on, when it is one of the open PRs they may see. */
  pr: { number: number; title: string } | null;
}

/** What a waiting session's line says it waits for. */
export function sessionWhy(waitingFor: WaitingFor | null): string {
  if (waitingFor === 'question') return 'Claude asks you a question';
  if (waitingFor === 'permission') return 'Claude asks for your approval';
  if (waitingFor === 'reply') return 'Claude waits for your reply';
  return 'a Claude session waits for you';
}

export type Stage = 'act' | 'next' | 'flight' | 'others' | 'parked';
export const STAGES: readonly Stage[] = ['act', 'next', 'flight', 'others', 'parked'];

/** The hats a person wears in the Hub: which home is theirs, and which items a role home shows. */
export type Role = 'dev' | 'qa' | 'planner' | 'contributor';

/** Why an item is where it is: a closed list, which the pages put in words. */
export type ReasonCode =
  // act: yours
  | 'session'
  | 'ci-failed'
  | 'changes-asked'
  | 'conflict'
  | 'reviewing'
  | 're-review'
  | 'to-test'
  // act: a maintainer's
  | 'runs-to-approve'
  | 'decision'
  | 'to-merge'
  | 'queue-blocked'
  | 'queue-stuck'
  // act: a planner's
  | 'triage'
  | 'nobody-on-it'
  | 'claim-quiet'
  | 'milestone-due'
  | 'blocked-session'
  | 'stuck-pr'
  | 'stuck-issue'
  // next
  | 'next-review'
  | 'todo'
  | 'urgent'
  | 'claimed'
  // flight
  | 'in-progress'
  | 'awaits-decision'
  | 'ready'
  | 'merge-queue'
  | 'no-pr'
  // others
  | 'in-review'
  | 'runs-pending'
  | 'slot'
  | 'with-qa'
  | 'with-author'
  // parked
  | 'draft'
  | 'on-hold';

/** A reporter's task (a worktree on someone's PC), as a person's work shows it. */
export interface TaskRef {
  machine: string;
  name: string;
  branch: string | null;
  /** Commits ahead of origin/main. */
  ahead: number | null;
  lastCommitAt: string | null;
  reportedAt: string;
}

export interface WorkItem {
  /** Stable across recomputes: pr-12, issue-34, test-34, session-<machine>-<id>, task-<machine>-<name>, milestone-3. */
  key: string;
  kind: 'pr' | 'issue' | 'test' | 'session' | 'task' | 'milestone';
  /** What the person is to it. */
  relation: 'author' | 'reviewer' | 'assignee' | 'claimer' | 'qa' | 'maintainer' | 'planner';
  /** Which hat it belongs to, for the role tags and the role homes. */
  role: Role;
  stage: Stage;
  reason: ReasonCode;
  /** The reason in words, for the API and the pages from before the reason codes. */
  why: string;
  since: string | null;
  age: Age;
  /** What placed it, as My queue shows it (no time: `since` gives it); null for a session, a task or a milestone. */
  rank: Pick<RankWhy, 'priority' | 'label' | 'review'> | null;
  /** A profile's limits left it out of act or next: parked, counted. */
  limited: boolean;
  flags: { urgent?: true; quiet?: true; conflict?: true; contributor?: true; firstPr?: true };
  /** Someone else the item is about: a planner's items name whom it blocks. */
  person: string | null;
  pr: PrView | null;
  /** Its board column, and the open PRs that close it. */
  issue: { number: number; title: string; url: string; status: string | null; prs: number[] } | null;
  session: TodaySession | null;
  /** A reporter's tasks on this PR's branch; for a `no-pr` item, its task. */
  tasks: TaskRef[];
  milestone: { number: number; title: string; url: string | null; dueOn: string | null; openIssues: number } | null;
}

export interface MyWork {
  login: string;
  /** hub.config.yaml `planners`: the project manager's items are theirs. */
  planner: boolean;
  /** The maintainer role (isMaintainer): the maintainer's moves are theirs. */
  maintainer: boolean;
  roles: Role[];
  /** The profiles ordering the stages, as My queue names them. */
  focus: QueueFocus;
  /** main's CI when it is red: everyone's business. */
  mainRed: NonNullable<BuildsModel['main']>['ci'] | null;
  /** Each key once, ordered within each stage, the stages in order. */
  items: WorkItem[];
  counts: Record<Stage, number>;
}

/** Who the work is built for, beyond their login: the roles of their sign-in teams and logins. */
export interface WorkFor {
  roles?: readonly string[];
}

/** The board column where an issue waits for its QA's test. */
const TO_TEST = 'Waiting Review';
/** Hours before an urgent issue not started is slow, and stuck. */
const URGENT_LIMITS = { slow: 2 * 24, stuck: 5 * 24 };
/** A waiting session is stuck after an hour: an agent idles until its human answers. */
const SESSION_LIMITS = { slow: 0.25, stuck: 1 };
/** Someone else's session waiting this long blocks them: a planner's item. */
const BLOCKED_SESSION_MS = 24 * 3_600_000;
/** A milestone due within this, with open issues, is a planner's item. */
const MILESTONE_DUE_MS = 7 * 86_400_000;
/** The lanes where a stuck PR means its people are blocked: the others are a maintainer's move. */
const BLOCKED_LANES = new Set(['waiting', 'review']);
/** GitHub's associations for a first PR (FIRST_TIME_CONTRIBUTOR, FIRST_TIMER). */
const FIRST_PR = new Set(['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER']);
/** After any real time: an item with none waits least. */
const NO_TIME = '9999-12-31T23:59:59.999Z';

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const hasLabel = (labels: string[], l: string) => labels.some((x) => x.toLowerCase() === l);

/** The hats `roles` give: the sign-in roles mapped onto the Hub's, a planner from `planners`. */
export function workRoles(roles: readonly string[] | undefined, planner: boolean): Role[] {
  const r = roles ?? [];
  const out: Role[] = [];
  // dev, maintainer, or a team's own role name: work on the code.
  if (r.some((x) => x !== LOGIN_ROLE && x !== QA_ROLE)) out.push('dev');
  if (r.includes(QA_ROLE)) out.push('qa');
  if (r.includes(LOGIN_ROLE)) out.push('contributor');
  if (planner) out.push('planner');
  return out.length ? out : ['dev'];
}

/** An item while it is built: with the key it sorts by. */
type Draft = WorkItem & { order: Ranked; first?: boolean };

const rankOf = (o: Ranked): WorkItem['rank'] => ({
  priority: o.why.priority,
  label: o.why.label,
  review: o.why.review,
});

const byRank = (a: Draft, b: Draft) =>
  Number(!!b.first) - Number(!!a.first) ||
  compareRanked(a.order, b.order) ||
  a.key.localeCompare(b.key, 'en', { numeric: true });

/** Two lists each in its own order, merged by `cmp`: neither list's own order changes. */
function merge<T>(a: T[], b: T[], cmp: (x: T, y: T) => number): T[] {
  const out: T[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) out.push(cmp(a[i] as T, b[j] as T) <= 0 ? (a[i++] as T) : (b[j++] as T));
  return [...out, ...a.slice(i), ...b.slice(j)];
}

export function buildMyWork(login: string, snap: Snapshot, who: WorkFor = {}): MyWork {
  const now = new Date(snap.computedAt);
  const l = login.toLowerCase();
  const planner = (snap.planners ?? []).some((p) => same(p, login));
  const maintainer = isMaintainer({ roles: who.roles ? [...who.roles] : [] });
  const roles = workRoles(who.roles, planner);
  // Everything that is neither a test, a maintainer's nor a planner's: their own hat.
  const hat: Role = roles.includes('dev') || !roles.includes('contributor') ? 'dev' : 'contributor';
  const entries = queueEntries(l, snap);
  const prInput = prRankInputOf(snap);
  const reviewInput = prRankInputOf(snap, true);
  const prs = snap.prs.filter((p) => !p.isBot);
  const open = prs.filter((p) => !p.state.hidden);
  const mine = prs.filter((p) => same(p.author, login));

  const prsOf = new Map<number, number[]>();
  for (const p of prs) for (const n of p.closesIssues) prsOf.set(n, [...(prsOf.get(n) ?? []), p.number]);
  for (const list of prsOf.values()) list.sort((a, b) => a - b);

  // A reporter's tasks of theirs: on the row of the PR from their branch.
  const tasksOn = new Map<number, TaskRef[]>();
  const noPrTasks: TaskRef[] = [];
  const defaultBranch = snap.repo?.defaultBranch ?? 'main';
  for (const row of snap.agents) {
    const t = row.task;
    if (!t || !same(row.login, login)) continue;
    const ref: TaskRef = {
      machine: row.machine,
      name: t.name,
      branch: t.branch,
      ahead: t.ahead,
      lastCommitAt: t.lastCommitAt,
      reportedAt: row.reportedAt,
    };
    const pr = t.branch ? mine.find((p) => p.headRef === t.branch) : undefined;
    if (pr) tasksOn.set(pr.number, [...(tasksOn.get(pr.number) ?? []), ref]);
    // A review checkout holds someone else's commits: not work waiting for a PR of theirs.
    else if ((t.ahead ?? 0) > 0 && t.branch && t.branch !== defaultBranch && !reviewedPr(t, login, prs))
      noPrTasks.push(ref);
  }

  const base = (o: Partial<Draft> & Pick<Draft, 'key' | 'kind' | 'relation' | 'reason' | 'why' | 'order'>): Draft => ({
    role: hat,
    stage: 'act',
    since: null,
    age: 'fresh',
    rank: o.rank === undefined ? rankOf(o.order) : o.rank,
    limited: false,
    flags: {},
    person: null,
    pr: null,
    issue: null,
    session: null,
    tasks: [],
    milestone: null,
    ...o,
  });

  const prItem = (
    p: SnapshotPr,
    o: Pick<Draft, 'relation' | 'reason'> & Partial<Draft> & { review?: boolean },
  ): Draft => {
    const place = placeOf(p, now);
    const { review, ...rest } = o;
    // Sorted by the time it shows: its lane's, unless the item gives its own.
    const shown = o.since === undefined ? place.since : o.since;
    const order = rank({ ...(review ? reviewInput : prInput)(p), since: shown ?? NO_TIME }, entries);
    return base({
      key: `pr-${p.number}`,
      kind: 'pr',
      why: place.why,
      since: place.since,
      age: place.age,
      order,
      pr: prView(p),
      tasks: tasksOn.get(p.number) ?? [],
      ...(p.mergeable === 'CONFLICTING' ? { flags: { conflict: true } } : {}),
      ...rest,
    });
  };

  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const issueInput = (n: number, labels: string[], since: string): RankInput => {
    const i = issueOf.get(n);
    return { priority: i?.priority ?? null, priorityRank: i?.priorityRank ?? null, labels, since };
  };
  const issueView = (n: number, title: string, url: string, status: string | null) => ({
    number: n,
    title,
    url,
    status,
    prs: prsOf.get(n) ?? [],
  });

  const act: Draft[] = [];
  const next: Draft[] = [];
  const flight: Draft[] = [];
  const others: Draft[] = [];
  const parked: Draft[] = [];
  /** Left out by a limit: parked at the end, unless another stage holds them. */
  const limited: Draft[] = [];

  // Act now: their sessions waiting for them (an offline reporter's aren't current), the oldest first.
  const sessionPr = (n: number | null) => {
    const p = n ? snap.prs.find((x) => x.number === n) : undefined;
    return p ? { number: p.number, title: p.title } : null;
  };
  const online = (reportedAt: string) => now.getTime() - Date.parse(reportedAt) < OFFLINE_MS;
  const waiting = waitingSessions(snap.agents).filter((w) => online(w.reportedAt));
  for (const w of waiting.filter((x) => same(x.login, login)))
    act.push(
      base({
        key: `session-${w.machine}-${w.id}`,
        kind: 'session',
        relation: 'author',
        reason: 'session',
        why: sessionWhy(w.waitingFor),
        since: w.since,
        age: ageOf('waiting', w.since, now, SESSION_LIMITS),
        order: rank({ priority: null, priorityRank: null, labels: [], since: w.since ?? NO_TIME }, []),
        rank: null,
        first: true,
        session: {
          machine: w.machine,
          task: w.task,
          waitingFor: w.waitingFor,
          startedAt: w.startedAt,
          pr: sessionPr(w.pr),
        },
      }),
    );

  // Their PRs, each in the stage of its next move. A draft is still being
  // written: nothing presses, a conflict included.
  for (const p of mine) {
    const own = (o: Pick<Draft, 'reason'> & Partial<Draft>) => prItem(p, { relation: 'author', ...o });
    if (p.isDraft) parked.push(own({ reason: 'draft', why: 'draft' }));
    else if (p.state.hidden)
      // Waiting for a review slot is the team's move; on hold, nobody's.
      hasLabel(p.labels, PR_SLOT_LABEL) && !hasLabel(p.labels, 'on-hold')
        ? others.push(own({ reason: 'slot', why: 'waiting for a review slot' }))
        : parked.push(own({ reason: 'on-hold', why: 'on hold' }));
    else if (p.state.waiting === 'CI FAIL') act.push(own({ reason: 'ci-failed' }));
    else if (p.state.waiting === 'CHANGES ASKED') act.push(own({ reason: 'changes-asked' }));
    else if (p.mergeable === 'CONFLICTING') act.push(own({ reason: 'conflict', why: 'needs rebase' }));
    else {
      const { lane } = placeOf(p, now);
      if (lane === 'decision') flight.push(own({ reason: 'awaits-decision' }));
      else if (lane === 'ready') flight.push(own({ reason: 'ready' }));
      else if (lane === 'queue') flight.push(own({ reason: 'merge-queue' }));
      else if (p.awaitingApproval.length) others.push(own({ reason: 'runs-pending', why: 'runs to approve' }));
      else others.push(own({ reason: 'in-review' }));
    }
  }

  // Reviews: the ones they are in now (their reporter says so), then those
  // that came back to them: their last review asked for changes, and the
  // author has committed since. Until then the PR is with its author.
  for (const p of open)
    if ((p.reviewing ?? []).some((r) => same(r, login)))
      // Not placed by the PR review entry: that is for PRs waiting for a review, and this one has its reviewer.
      act.push(prItem(p, { relation: 'reviewer', reason: 'reviewing', why: 'you are reviewing it' }));
  const asked = (snap.reviewsPosted ?? []).filter((r) => r.askedChanges && same(r.author, login));
  const notForNext = new Set<number>();
  for (const r of asked) {
    const p = open.find((x) => x.number === r.pr);
    if (!p || same(p.author, login) || p.isDraft || p.state.queue.state) continue;
    notForNext.add(p.number);
    const commit = p.state.lastAuthoredCommitAt;
    const answered = !!commit && Date.parse(commit) > Date.parse(r.at);
    if (answered)
      act.push(prItem(p, { relation: 'reviewer', reason: 're-review', why: 'back for your re-review', review: true }));
    else
      others.push(
        prItem(p, {
          relation: 'reviewer',
          reason: 'with-author',
          why: 'you asked for changes',
          since: r.at,
        }),
      );
  }

  // To test: in Waiting Review, given to them as QA, and not commented on by
  // them since it got there. Waiting from then; slow and stuck as a review is.
  for (const b of snap.board) {
    if (b.boardStatus !== TO_TEST || !same(b.qa, login) || !hasQaLabel(b.labels) || isEpic(b)) continue;
    if (b.qaCommentedAt && b.statusSince && Date.parse(b.qaCommentedAt) > Date.parse(b.statusSince)) continue;
    const since = b.statusSince ?? b.updatedAt ?? b.createdAt;
    const input = issueInput(b.number, b.labels, since ?? NO_TIME);
    const item = base({
      key: `test-${b.number}`,
      kind: 'test',
      relation: 'qa',
      role: 'qa',
      reason: 'to-test',
      why: 'waiting for your test',
      since,
      age: ageOf('review', since, now),
      order: rank(input, entries),
      issue: issueView(b.number, b.title, b.url, b.boardStatus),
    });
    (withinLimits(input, entries) ? act : limited).push(item);
  }

  // The next reviews: computed here, for a maintainer's moves keep the PRs suggested to them.
  const suggested = nextReviews(l, snap, entries, notForNext);
  const suggestedPrs = new Set(suggested.items.map(({ item }) => item.number));

  // A maintainer's moves on the team's PRs, within the label limits. The PR
  // review entry is about PRs waiting for a review: it neither limits nor
  // places these. Never left out: their own PR, nor one suggested to them
  // (its runs to approve come before its review).
  if (maintainer) {
    const labelLimits = entries.filter((e) => !isReviewEntry(e));
    for (const p of open) {
      const m = maintainerWhy(p, now);
      if (!m) continue;
      const item = prItem(p, { relation: 'maintainer', role: 'dev', reason: m.move, why: m.why });
      const kept = same(p.author, login) || suggestedPrs.has(p.number);
      (kept || withinLimits(prInput(p), labelLimits) ? act : limited).push(item);
    }
  }

  // Up next: the next reviews, in their own order; their issues to pick up.
  const reviews = suggested.items.map(({ item: p }) =>
    prItem(p, {
      relation: 'reviewer',
      reason: 'next-review',
      why: 'next for you to review',
      review: true,
      flags: {
        ...(isOutside(p) ? { contributor: true as const } : {}),
        ...(FIRST_PR.has((p.authorAssociation ?? '').toUpperCase()) ? { firstPr: true as const } : {}),
      },
    }),
  );
  for (const p of suggested.leftOut)
    limited.push(
      prItem(p, { relation: 'reviewer', reason: 'next-review', why: 'next for you to review', review: true }),
    );

  // Their issues (a claim is among the assignees already). A planner may
  // offer an issue from any column or none: claimed, it is to pick up until
  // it moves to In progress.
  const onBoard = new Map(snap.board.map((b) => [b.number, b]));
  const claimed = new Set((snap.claims ?? []).filter((c) => same(c.login, login)).map((c) => c.number));
  const issues: Draft[] = [];
  for (const i of snap.issues) {
    const b = onBoard.get(i.number);
    if (isEpic(i) || (b && isEpic(b)) || !(b?.assignees ?? i.assignees).some((a) => same(a, login))) continue;
    const status = b?.boardStatus ?? null;
    const claim = claimed.has(i.number);
    const updated = b?.updatedAt ?? i.updatedAt;
    const linked = prsOf.get(i.number) ?? [];
    const urgent = i.priority === 'Urgent' && (status === 'Triage' || status === 'Todo');
    const quiet =
      status === 'In progress' && !linked.length && now.getTime() - Date.parse(updated) >= snap.staleDays * 86_400_000;
    const since = urgent || quiet ? updated : (i.createdAt ?? i.updatedAt);
    const input = issueInput(i.number, i.labels, since);
    const item = (o: Pick<Draft, 'reason' | 'why'> & Partial<Draft>) =>
      base({
        key: `issue-${i.number}`,
        kind: 'issue',
        relation: claim ? 'claimer' : 'assignee',
        since,
        order: rank(input, entries),
        issue: issueView(i.number, i.title, i.url, status),
        ...o,
      });
    if (status === 'In progress')
      flight.push(
        item({
          reason: 'in-progress',
          why: quiet ? `In progress, no PR, quiet for ${snap.staleDays} days` : 'In progress',
          // Quiet ones are past staleDays already: slow from there, stuck at twice that; first in the stage.
          ...(quiet
            ? {
                flags: { quiet: true },
                first: true,
                age: ageOf('review', since, now, { slow: snap.staleDays * 24, stuck: snap.staleDays * 48 }),
              }
            : {}),
        }),
      );
    else if (status === TO_TEST) others.push(item({ reason: 'with-qa', why: 'with the QA' }));
    else if (status === 'Done') continue;
    else if (claim) issues.push(item({ reason: 'claimed', why: 'you claimed it' }));
    else if (status === 'Todo' || urgent) {
      const it = item(
        urgent
          ? {
              reason: 'urgent',
              why: 'urgent, not started',
              flags: { urgent: true },
              age: ageOf('review', since, now, URGENT_LIMITS),
            }
          : { reason: 'todo', why: 'Todo' },
      );
      (withinLimits(input, entries) ? issues : limited).push(it);
    }
  }
  // Each in its own order, then merged: the next reviews keep theirs.
  next.push(...merge(reviews, issues.sort(byRank), byRank));

  // In flight: a reporter's task with commits and no PR; after openPrDays, it asks for one.
  const openPrMs = (snap.openPrDays ?? 3) * 86_400_000;
  for (const t of noPrTasks) {
    const since = t.lastCommitAt;
    const late = !!since && now.getTime() - Date.parse(since) >= openPrMs;
    flight.push(
      base({
        key: `task-${t.machine}-${t.name}`,
        kind: 'task',
        relation: 'author',
        reason: 'no-pr',
        why: late ? 'Open a PR?' : `${t.ahead} commit${t.ahead === 1 ? '' : 's'}, no PR yet`,
        since,
        order: rank({ priority: null, priorityRank: null, labels: [], since: since ?? NO_TIME }, []),
        rank: null,
        tasks: [t],
      }),
    );
  }

  // A planner's items: the project's, never a PR's decision, merge or runs.
  // Never in place of their own part in it: a stuck PR that is next for them
  // to review stays a review of theirs.
  if (planner) {
    // What a limit left out isn't shown as theirs: the project's signal stays.
    const theirs = new Set([...act, ...next, ...flight, ...others, ...parked].map((d) => d.key));
    act.push(
      ...plannerItems(snap, now, login, base, prItem, issueInput, issueView, waiting).filter((d) => !theirs.has(d.key)),
    );
  }

  // Each key once, in the first stage that takes it; what a limit left out
  // is parked only when no stage shows it.
  const seen = new Set<string>();
  const items: WorkItem[] = [];
  const place = (stage: Stage, list: Draft[], sorted = false) => {
    for (const d of sorted ? list : [...list].sort(byRank)) {
      if (seen.has(d.key)) continue;
      seen.add(d.key);
      const { order: _, first: __, ...item } = d;
      items.push({ ...item, stage });
    }
  };
  place('act', act);
  place('next', next, true);
  place('flight', flight);
  place('others', others);
  place(
    'parked',
    [...parked, ...limited.map((d) => ({ ...d, limited: true }))].filter((d) => !seen.has(d.key)),
  );

  const counts = Object.fromEntries(STAGES.map((s) => [s, 0])) as Record<Stage, number>;
  for (const i of items) counts[i.stage]++;
  const main = buildBuilds(snap, now).main;
  return {
    login,
    planner,
    maintainer,
    roles,
    focus: focusView(l, snap),
    mainRed: main?.ci.state === 'Fail' ? main.ci : null,
    items,
    counts,
  };
}

/**
 * The project manager's items: Triage issues with no Priority or nobody
 * assigned, In progress issues nobody is on, claims gone quiet, milestones
 * due within a week with open issues, and people blocked for days (a
 * session waiting a day, a PR stuck on its author or its reviewers, an In
 * progress issue untouched past twice staleDays). Never a maintainer's move:
 * a PR stuck in the decision, ready or queue lane is a maintainer's.
 */
function plannerItems(
  snap: Snapshot,
  now: Date,
  login: string,
  base: (o: Partial<Draft> & Pick<Draft, 'key' | 'kind' | 'relation' | 'reason' | 'why' | 'order'>) => Draft,
  prItem: (p: SnapshotPr, o: Pick<Draft, 'relation' | 'reason'> & Partial<Draft>) => Draft,
  issueInput: (n: number, labels: string[], since: string) => RankInput,
  issueView: (n: number, title: string, url: string, status: string | null) => WorkItem['issue'],
  waiting: ReturnType<typeof waitingSessions>,
): Draft[] {
  const out: Draft[] = [];
  // The planner's own order is the project's: no profile places these.
  const none: ProfileEntry[] = [];
  const staleMs = snap.staleDays * 86_400_000;
  const ago = (t: string | null | undefined) => (t ? now.getTime() - Date.parse(t) : 0);
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const closing = new Set(snap.prs.filter((p) => !p.isBot).flatMap((p) => p.closesIssues));
  const project = { relation: 'planner' as const, role: 'planner' as const };

  for (const b of snap.board) {
    const i = issueOf.get(b.number);
    if (!i || isEpic(b)) continue;
    const updated = b.updatedAt ?? i.updatedAt;
    const issue = (o: Pick<Draft, 'reason' | 'why' | 'since'> & Partial<Draft>) =>
      base({
        key: `issue-${b.number}`,
        kind: 'issue',
        ...project,
        order: rank(issueInput(b.number, b.labels, o.since ?? NO_TIME), none),
        issue: issueView(b.number, b.title, b.url, b.boardStatus),
        ...o,
      });
    if (b.boardStatus === 'Triage' && (!i.priority || !b.assignees.length)) {
      const since = b.createdAt ?? i.createdAt ?? updated;
      const missing = [!i.priority && 'no Priority', !b.assignees.length && 'nobody assigned'].filter(Boolean);
      out.push(
        issue({ reason: 'triage', why: `Triage: ${missing.join(', ')}`, since, age: ageOf('review', since, now) }),
      );
    } else if (b.boardStatus === 'In progress' && !b.assignees.length)
      out.push(issue({ reason: 'nobody-on-it', why: 'In progress, nobody assigned', since: updated }));
    else if (
      b.boardStatus === 'In progress' &&
      !b.assignees.some((a) => same(a, login)) &&
      !closing.has(b.number) &&
      ago(updated) >= 2 * staleMs &&
      !(snap.claims ?? []).some((c) => c.number === b.number)
    )
      out.push(
        issue({
          reason: 'stuck-issue',
          why: `In progress, untouched for ${2 * snap.staleDays} days`,
          since: updated,
          age: 'stuck',
          person: b.assignees[0] ?? null,
        }),
      );
  }

  // Claims gone quiet: no PR, no update since the claim or for staleDays.
  for (const c of snap.claims ?? []) {
    const b = snap.board.find((x) => x.number === c.number);
    const i = issueOf.get(c.number);
    if (!i || isEpic(i) || closing.has(c.number) || (b && (b.boardStatus === TO_TEST || b.boardStatus === 'Done')))
      continue;
    const updated = b?.updatedAt ?? i.updatedAt;
    const last = Date.parse(c.at) > Date.parse(updated) ? c.at : updated;
    if (ago(last) < staleMs) continue;
    out.push(
      base({
        key: `issue-${c.number}`,
        kind: 'issue',
        ...project,
        reason: 'claim-quiet',
        why: `claimed by ${c.login}, quiet for ${snap.staleDays} days`,
        since: last,
        age: ageOf('review', last, now, { slow: snap.staleDays * 24, stuck: snap.staleDays * 48 }),
        order: rank(issueInput(c.number, i.labels, last), none),
        person: c.login,
        issue: issueView(c.number, i.title, i.url, b?.boardStatus ?? null),
      }),
    );
  }

  for (const m of snap.milestones) {
    if (m.state !== 'open' || !m.dueOn || !m.openIssues || Date.parse(m.dueOn) - now.getTime() > MILESTONE_DUE_MS)
      continue;
    const overdue = isOverdue(m, now);
    out.push(
      base({
        key: `milestone-${m.number}`,
        kind: 'milestone',
        ...project,
        reason: 'milestone-due',
        why: `${overdue ? 'overdue' : 'due soon'}, ${m.openIssues} open issue${m.openIssues === 1 ? '' : 's'}`,
        since: m.dueOn,
        age: overdue ? 'stuck' : 'fresh',
        order: rank({ priority: null, priorityRank: null, labels: [], since: m.dueOn }, none),
        rank: null,
        milestone: { number: m.number, title: m.title, url: m.url, dueOn: m.dueOn, openIssues: m.openIssues },
      }),
    );
  }

  // Other people blocked: their sessions waiting for a day (only those who run a reporter), their stuck PRs.
  for (const w of waiting) {
    if (same(w.login, login) || ago(w.since) < BLOCKED_SESSION_MS) continue;
    out.push(
      base({
        key: `session-${w.machine}-${w.id}`,
        kind: 'session',
        ...project,
        reason: 'blocked-session',
        why: `${w.login}'s Claude session waits for them`,
        since: w.since,
        age: 'stuck',
        order: rank({ priority: null, priorityRank: null, labels: [], since: w.since ?? NO_TIME }, none),
        rank: null,
        person: w.login,
        session: { machine: w.machine, task: w.task, waitingFor: w.waitingFor, startedAt: w.startedAt, pr: null },
      }),
    );
  }
  for (const p of snap.prs) {
    // Their own stuck PR is theirs already, in its stage: these are about other people.
    if (p.isBot || p.isDraft || p.state.hidden || same(p.author, login)) continue;
    const place = placeOf(p, now);
    if (place.age !== 'stuck' || !BLOCKED_LANES.has(place.lane)) continue;
    out.push(
      prItem(p, {
        ...project,
        reason: 'stuck-pr',
        why: `stuck: ${place.why}`,
        person: p.author,
        order: rank({ ...prRankInputOf(snap)(p), since: place.since ?? NO_TIME }, none),
      }),
    );
  }
  return out;
}
