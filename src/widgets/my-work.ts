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
//    with nobody on it, QA gone quiet or none named, reporters to answer or
//    to nudge, Todo left untouched, offers and claims gone quiet, a
//    contributor free after a merge, people blocked).
// 2. next (Up next): the next PRs to review, their Todo issues, their urgent
//    Triage issues, their claims not started; after those, to claim, what a
//    planner offered them, then for a dev with the team's switch on the first
//    ten open issues of their Areas nobody is on (src/access/access.ts
//    `areaOpenIn`).
// 3. flight (In flight): their In progress issues (quiet ones first), their
//    PRs waiting for a decision, ready or in the merge queue, a reporter's
//    task with commits and no PR.
// 4. others (Waiting on others): their PRs waiting for a review, a slot or
//    runs to be approved; their issues with the QA; their reviews that asked
//    for changes the author hasn't answered yet.
// 5. parked: their drafts and PRs on hold, and whatever Focus only
//    left out of act or next, so the counts add up.
//
// Within a stage, My queue's order (src/domain/priorities.ts): the board
// Priority, then the Focus and their areas, then the longest waiting; sessions
// come first in act, and the next reviews keep their own order in next. A
// PR waits since it entered its lane (src/domain/pipeline.ts); an issue
// since it was opened, or since its last update when it is urgent and not
// started, or quiet. Epics and bots never show. What a reporter sends is
// optional: without one there are no sessions, reviews in progress or
// tasks, and nothing else changes. Pure, for the tests: the snapshot is the
// one their access scopes (src/access/access.ts).

import { areaOpenIn, type Hat, isMaintainer, onTeam, workRoles } from '../access/access.js';
import type { WaitingFor } from '../db/schema.js';
import { offeredTo } from '../domain/contribute.js';
import { DRAFT_WORDS, type DraftKind } from '../domain/drafts.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { type Age, ageOf, maintainerWhy, placeOf } from '../domain/pipeline.js';
import { sessionWhy } from '../domain/plain-words.js';
import { PR_SLOT_LABEL } from '../domain/pr-slots.js';
import {
  compareRanked,
  highlightOf,
  highlightsFor,
  isReviewEntry,
  type ProfileEntry,
  type Ranked,
  type RankInput,
  type RankWhy,
  type ReviewDuty,
  type ReviewRecord,
  rank,
  withinLimits,
} from '../domain/priorities.js';
import { hasQaLabel } from '../domain/qa.js';
import { TO_TEST } from '../domain/qa-runs.js';
import { FOR_REPORTER } from '../domain/reporter.js';
import { claimedBy } from '../domain/review-claims.js';
import { type Collision, collisionKey, collisionWords, forReader, stillSeen } from './collisions.js';
import { isEpic } from './epics.js';
import {
  focusView,
  isOutside,
  issuePlace,
  namedFor,
  nextReviews,
  type PrView,
  prRankInputOf,
  prView,
  type QueueFocus,
  queueEntries,
  reviewWeekOf,
  routeOf,
  type Snapshot,
  type SnapshotIssue,
  type SnapshotPr,
} from './model.js';
import { type BuildsModel, buildBuilds } from './phase2.js';
import { claimActivity } from './quiet-claims.js';
import { mergedTask, OFFLINE_MS, reviewedPr, type SnapshotAgentRow, waitingSessions } from './work.js';

/** A Claude session waiting for its human, as a person's work shows it. */
export interface TodaySession {
  /** Its short id (AgentSession.id), on their own sessions: their links match it (GET /api/work/links). */
  id?: string;
  machine: string;
  /** Its task (worktree name), or null in the main checkout. */
  task: string | null;
  waitingFor: WaitingFor | null;
  startedAt: string | null;
  /** The PR it last ran `gh pr` on, when it is one of the open PRs they may see. */
  pr: { number: number; title: string } | null;
}

export type Stage = 'act' | 'next' | 'flight' | 'others' | 'parked';
export const STAGES: readonly Stage[] = ['act', 'next', 'flight', 'others', 'parked'];

/** The hats a person wears in the Hub: which home is theirs, and which items a role home shows. */
export type Role = Hat;

/** Why an item is where it is: a closed list, which the pages put in words. */
export const REASON_CODES = [
  // act: yours
  'session',
  'ci-failed',
  'changes-asked',
  'conflict',
  'reviewing',
  're-review',
  'to-test',
  'qa-failed',
  'collision',
  'agent-draft',
  // act: a maintainer's
  'runs-to-approve',
  'decision',
  'to-merge',
  'queue-blocked',
  'queue-stuck',
  // act: a founder's
  'founder-review',
  // act: a planner's
  'triage',
  'nobody-on-it',
  'claim-quiet',
  'qa-quiet',
  'no-qa',
  'reporter-answered',
  'no-answer',
  'todo-untouched',
  'offer-quiet',
  'offer-next',
  'blocked-session',
  'stuck-pr',
  'stuck-issue',
  // next
  'next-review',
  'todo',
  'urgent',
  'claimed',
  'area-open',
  'offered',
  'highlighted',
  // flight
  'in-progress',
  'awaits-decision',
  'awaits-founder',
  'ready',
  'merge-queue',
  'no-pr',
  // others
  'in-review',
  'runs-pending',
  'slot',
  'with-qa',
  'with-reporter',
  'with-author',
  // parked
  'draft',
  'on-hold',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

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
  /**
   * Stable across recomputes: pr-12, issue-34, test-34, session-<machine>-<id>,
   * task-<machine>-<name>, claim-34, offer-34-<login>, next-<login>.
   */
  key: string;
  kind: 'pr' | 'issue' | 'test' | 'session' | 'task';
  /**
   * What the person is to it; `area`: open in a dev's Areas, nobody on it, for
   * them to claim; `offered`: a planner offered it to them, nobody on it yet;
   * `highlight`: a planner highlighted it for them by name.
   */
  relation:
    | 'author'
    | 'reviewer'
    | 'assignee'
    | 'claimer'
    | 'area'
    | 'offered'
    | 'highlight'
    | 'qa'
    | 'maintainer'
    | 'planner';
  /** Which hat it belongs to, for the role tags and the role homes. */
  role: Role;
  stage: Stage;
  reason: ReasonCode;
  /** The reason in words, for the API and the pages from before the reason codes. */
  why: string;
  since: string | null;
  age: Age;
  /** What placed it, as My queue shows it (no time: `since` gives it); null for a session or a task. */
  rank: Pick<RankWhy, 'priority' | 'label' | 'review' | 'highlight'> | null;
  /** Focus only left it out of act or next: parked, counted. */
  limited: boolean;
  /** `record`: a PR to review whose reviewer of record they are. */
  /** `claimable`: an issue highlighted for them nobody is assigned to or claiming, theirs to claim. */
  /** `seen`: a collision they marked seen, in In flight until it grows. */
  flags: {
    urgent?: true;
    quiet?: true;
    conflict?: true;
    contributor?: true;
    firstPr?: true;
    record?: true;
    claimable?: true;
    seen?: true;
  };
  /** Someone else the item is about: a planner's items name whom it blocks. */
  person: string | null;
  pr: PrView | null;
  /** Its board column, and the open PRs that close it. */
  issue: { number: number; title: string; url: string; status: string | null; prs: number[] } | null;
  session: TodaySession | null;
  /** A reporter's tasks on this PR's branch; for a `no-pr` item, its task. */
  tasks: TaskRef[];
  /** A PR to review whose author has a reviewer of record: who, and until when it is theirs alone. */
  record?: ReviewRecord;
  /** The QA's report a `qa-failed` item is about: the tester, when, and its comment (#101, PR 9b). */
  report?: { by: string; at: string; url: string | null };
  /** An `agent-draft` item's draft: what it is, and when it was written (#101, PR 10). */
  draft?: { kind: DraftKind; at: string };
  /** A `collision` item's: each person whose work runs into their task, on which issues and files (./collisions.ts). */
  collisions?: Collision[];
}

export interface MyWork {
  login: string;
  /** The planner role: the project manager's items are theirs. */
  planner: boolean;
  /** The maintainer role (isMaintainer): the maintainer's moves are theirs. */
  maintainer: boolean;
  roles: Role[];
  /** What orders the stages, as My queue names it: the Focus, their areas. */
  focus: QueueFocus;
  /** main's CI when it is red: everyone's business. */
  mainRed: NonNullable<BuildsModel['main']>['ci'] | null;
  /** Each key once, ordered within each stage, the stages in order. */
  items: WorkItem[];
  counts: Record<Stage, number>;
  /**
   * Their review duty's week (./model.ts `reviewWeekOf`), when the planners
   * gave them one: Today shows their PRs to review apart from their issues.
   * `first`: the PRs come first (their duty, or the team's switch); `capped`:
   * "up to" reached, no more PRs suggested until Monday.
   */
  reviewWeek?: { duty: ReviewDuty; done: number; first: boolean; capped: boolean };
}

/** GitHub's clock against the Hub's: a board change this soon after the Hub's own move is that move. */
const MOVE_MARGIN_MS = 10 * 60_000;

/**
 * Whether a dev picked up an issue whose fix failed the QA's test (the
 * owner's choice): In progress or Done; its board Status moved since to
 * anything but Todo; back to Todo after the Hub's own move to Todo
 * (`movedAt`), so through another column; or a PR naming it, anyone's,
 * opened or pushed since: someone is on it again.
 */
export function pickedUp(
  snap: Pick<Snapshot, 'prs'>,
  number: number,
  fail: { at: string; movedAt: string | null },
  status: string | null,
  statusSince: string | null,
): boolean {
  const after = (t: string | null | undefined, from: string, margin = 0) =>
    !!t && Date.parse(t) > Date.parse(from) + margin;
  if (status === 'In progress' || status === 'Done') return true;
  if (status !== 'Todo' && after(statusSince, fail.at)) return true;
  if (status === 'Todo' && fail.movedAt && after(statusSince, fail.movedAt, MOVE_MARGIN_MS)) return true;
  return snap.prs.some(
    (p) =>
      (p.closesIssues.includes(number) || (p.refsIssues ?? []).includes(number)) &&
      (after(p.createdAt, fail.at) || after(p.state.lastAuthoredCommitAt, fail.at)),
  );
}

/** Who the work is built for, beyond their login: the roles of their sign-in teams and logins. */
export interface WorkFor {
  roles?: readonly string[];
  /**
   * Someone else reads it (their person page, a planner's View as, the
   * Priorities page): their collisions stay theirs (./collisions.ts).
   */
  others?: boolean;
}

/** The board column where an issue waits for its QA's test (src/domain/qa-runs.ts). */
export { TO_TEST };

/** Hours before an urgent issue not started is slow, and stuck. */
const URGENT_LIMITS = { slow: 2 * 24, stuck: 5 * 24 };
/** A waiting session is stuck after an hour: an agent idles until its human answers. */
const SESSION_LIMITS = { slow: 0.25, stuck: 1 };
/** Someone else's session waiting this long blocks them: a planner's item. */
const BLOCKED_SESSION_MS = 24 * 3_600_000;
const DAY_MS = 86_400_000;
/** An issue in Waiting Review its QA hasn't commented on for this long: the QA has gone quiet. */
const QA_QUIET_MS = 3 * DAY_MS;
/** An issue waiting for its reporter this long without an answer: nudge them, or close it. */
const NO_ANSWER_MS = 14 * DAY_MS;
/** A planner's offer nobody has taken for this long. */
const OFFER_QUIET_MS = 7 * DAY_MS;
/** A contributor whose PR merged within this, with nothing on now, is free for the next issue. */
const FREE_AFTER_MERGE_MS = 14 * DAY_MS;

/** The lanes where a stuck PR means its people are blocked: the others are a maintainer's move. */
const BLOCKED_LANES = new Set(['waiting', 'review']);
/** GitHub's associations for a first PR (FIRST_TIME_CONTRIBUTOR, FIRST_TIMER). */
const FIRST_PR = new Set(['FIRST_TIME_CONTRIBUTOR', 'FIRST_TIMER']);
/** After any real time: an item with none waits least. */
const NO_TIME = '9999-12-31T23:59:59.999Z';
/** The open issues of a dev's Areas that Up next lists: the queue's first ones (the owner's choice, as the reviews). */
export const AREA_OPEN_COUNT = 10;

const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const hasLabel = (labels: string[], l: string) => labels.some((x) => x.toLowerCase() === l);

// The hats (workRoles) live with the roles, in src/access/access.ts: the web app's sidebar reads them too.
// Its words live with the web app's (src/domain/plain-words.ts).
export { sessionWhy, workRoles };

/** An item while it is built: with the key it sorts by. */
type Draft = WorkItem & { order: Ranked; first?: boolean };

const rankOf = (o: Ranked): WorkItem['rank'] => ({
  priority: o.why.priority,
  label: o.why.label,
  review: o.why.review,
  ...(o.why.highlight ? { highlight: o.why.highlight } : {}),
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

/**
 * Where an author's own PR is, and why: the stage of its next move. A draft
 * is still being written: nothing presses, a conflict included. Contribute
 * explains the same places (./your-prs.ts).
 */
export function authorPlace(
  p: SnapshotPr,
  now: Date,
): { reason: ReasonCode; stage: 'act' | 'flight' | 'others' | 'parked'; why?: string } {
  if (p.isDraft) return { reason: 'draft', stage: 'parked', why: 'draft' };
  if (p.state.hidden)
    // Waiting for a review slot is the team's move; on hold, nobody's.
    return hasLabel(p.labels, PR_SLOT_LABEL) && !hasLabel(p.labels, 'on-hold')
      ? { reason: 'slot', stage: 'others', why: 'waiting for a review slot' }
      : { reason: 'on-hold', stage: 'parked', why: 'on hold' };
  if (p.state.waiting === 'CI FAIL') return { reason: 'ci-failed', stage: 'act' };
  if (p.state.waiting === 'CHANGES ASKED') return { reason: 'changes-asked', stage: 'act' };
  if (p.mergeable === 'CONFLICTING') return { reason: 'conflict', stage: 'act', why: 'needs rebase' };
  const { lane } = placeOf(p, now);
  if (lane === 'decision') return { reason: 'awaits-decision', stage: 'flight' };
  if (lane === 'founder') return { reason: 'awaits-founder', stage: 'flight' };
  if (lane === 'ready') return { reason: 'ready', stage: 'flight' };
  if (lane === 'queue') return { reason: 'merge-queue', stage: 'flight' };
  if (p.awaitingApproval.length) return { reason: 'runs-pending', stage: 'others', why: 'runs to approve' };
  return { reason: 'in-review', stage: 'others' };
}

export function buildMyWork(login: string, snap: Snapshot, who: WorkFor = {}): MyWork {
  const now = new Date(snap.computedAt);
  const l = login.toLowerCase();
  const maintainer = isMaintainer({ roles: who.roles ? [...who.roles] : [] });
  const roles = workRoles(who.roles);
  const planner = roles.includes('planner');
  // Everything that is neither a test, a maintainer's nor a planner's: their own hat.
  const hat: Role = roles.includes('dev') || !roles.includes('contributor') ? 'dev' : 'contributor';
  const entries = queueEntries(l, snap);
  // What the planners highlight for them: first of its Priority, wherever it shows.
  const lit = highlightsFor(l, snap.priorities);
  const lift =
    (input: (p: SnapshotPr) => RankInput) =>
    (p: SnapshotPr): RankInput => {
      const highlight = highlightOf(lit, p.number);
      return highlight ? { ...input(p), highlight } : input(p);
    };
  const prInput = lift(prRankInputOf(snap));
  const reviewInput = lift(prRankInputOf(snap, true));
  const prs = snap.prs.filter((p) => !p.isBot);
  const open = prs.filter((p) => !p.state.hidden);
  const mine = prs.filter((p) => same(p.author, login));

  const prsOf = new Map<number, number[]>();
  for (const p of prs) for (const n of linkedIssues(p)) prsOf.set(n, [...(prsOf.get(n) ?? []), p.number]);
  for (const list of prsOf.values()) list.sort((a, b) => a - b);

  // A reporter's tasks of theirs: on the row of the PR from their branch.
  const tasksOn = new Map<number, TaskRef[]>();
  const noPrTasks: TaskRef[] = [];
  const defaultBranch = snap.repo?.defaultBranch ?? 'main';
  const refOf = (row: SnapshotAgentRow, t: NonNullable<SnapshotAgentRow['task']>): TaskRef => ({
    machine: row.machine,
    name: t.name,
    branch: t.branch,
    ahead: t.ahead,
    lastCommitAt: t.lastCommitAt,
    reportedAt: row.reportedAt,
  });
  for (const row of snap.agents) {
    const t = row.task;
    if (!t || !same(row.login, login)) continue;
    /** Its PR merged, for sure: nothing unpushed (a commit made before the merge, never in it), its last commit's time known. */
    const surelyMerged = (task: typeof t) =>
      !task.unpushed &&
      !Number.isNaN(Date.parse(task.lastCommitAt ?? '')) &&
      mergedTask(task, login, prs, snap.mergedRecent);
    const ref = refOf(row, t);
    const pr = t.branch ? mine.find((p) => p.headRef === t.branch) : undefined;
    if (pr) tasksOn.set(pr.number, [...(tasksOn.get(pr.number) ?? []), ref]);
    // A review checkout holds someone else's commits: not work waiting for a PR of theirs. Nor is a
    // task whose PR merged: a squash merge leaves its commits ahead of main, its worktree not ended yet.
    else if (
      (t.ahead ?? 0) > 0 &&
      t.branch &&
      t.branch !== defaultBranch &&
      !surelyMerged(t) &&
      !reviewedPr(t, login, prs)
    )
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
    const highlight = highlightOf(lit, n);
    return {
      priority: i?.priority ?? null,
      priorityRank: i?.priorityRank ?? null,
      labels,
      ...issuePlace(i),
      since,
      ...(highlight ? { highlight } : {}),
    };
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
          id: w.id,
          machine: w.machine,
          task: w.task,
          waitingFor: w.waitingFor,
          startedAt: w.startedAt,
          pr: sessionPr(w.pr),
        },
      }),
    );

  // Their PRs, each in the stage of its next move (authorPlace).
  const stageOf = { act, flight, others, parked };
  for (const p of mine) {
    const { reason, stage, why } = authorPlace(p, now);
    stageOf[stage].push(prItem(p, { relation: 'author', reason, ...(why ? { why } : {}) }));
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

  // Their agent's drafts waiting (#101, PR 10): theirs to read and post, or discard. A report on the test page,
  // the others in the issue's panel.
  for (const d of snap.drafts ?? []) {
    if (!same(d.login, login)) continue;
    const b = snap.board.find((x) => x.number === d.number);
    const report = d.kind === 'report';
    act.push(
      base({
        key: `draft-${d.number}`,
        kind: report ? 'test' : 'issue',
        relation: report ? 'qa' : 'author',
        role: report ? 'qa' : d.kind === 'comment' ? hat : planner ? 'planner' : maintainer ? 'maintainer' : hat,
        reason: 'agent-draft',
        why: `your agent drafted ${DRAFT_WORDS[d.kind]}`,
        since: d.at,
        order: rank(issueInput(d.number, b?.labels ?? [], d.at), entries),
        issue: issueView(d.number, d.title, d.url, b?.boardStatus ?? null),
        draft: { kind: d.kind, at: d.at },
      }),
    );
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
      const item = prItem(p, { relation: 'maintainer', role: 'maintainer', reason: m.move, why: m.why });
      const kept = same(p.author, login) || suggestedPrs.has(p.number);
      (kept || withinLimits(prInput(p), labelLimits) ? act : limited).push(item);
    }
  }

  // A founder's moves: the PRs GitHub won't merge before one of them approves
  // (the Viewer's code owners), never their own. Not limited: few, and they block a merge.
  if (snap.founders?.some((f) => f.toLowerCase() === l)) {
    for (const p of open) {
      if (same(p.author, login) || placeOf(p, now).lane !== 'founder') continue;
      // Reviewing it already: approving on GitHub is how that review ends, so this move takes its place.
      const reviewing = act.findIndex((d) => d.key === `pr-${p.number}` && d.reason === 'reviewing');
      if (reviewing >= 0) act.splice(reviewing, 1);
      act.push(
        prItem(p, {
          relation: 'reviewer',
          // A maintainer's: it holds a merge, as their other moves do.
          role: maintainer ? 'maintainer' : hat,
          reason: 'founder-review',
          why: 'waits for a founder: approve it on GitHub',
        }),
      );
    }
  }

  // Up next: the next reviews, in their own order; their issues to pick up.
  // A contributor's PR with a reviewer of record says so (src/domain/priorities.ts `reviewRoute`);
  // not "yours alone" at their review duty's cap, which opens it to every reviewer.
  const opened = reviewWeekOf(l, snap)?.left === 0;
  const reviews = suggested.items.map(({ item: p }) => {
    const { record } = routeOf(l, p, snap);
    const claimed = !!p.reviewClaim && claimedBy(p.reviewClaim, l);
    return prItem(p, {
      relation: 'reviewer',
      reason: 'next-review',
      // Theirs first in Up next, before the issues too: finish what you started.
      ...(claimed ? { first: true } : {}),
      why: claimed
        ? 'you claimed its review'
        : record?.reviewer === l
          ? 'your contributor: next for you to review'
          : 'next for you to review',
      ...(record ? { record } : {}),
      review: true,
      flags: {
        ...(isOutside(p) ? { contributor: true as const } : {}),
        ...(FIRST_PR.has((p.authorAssociation ?? '').toUpperCase()) ? { firstPr: true as const } : {}),
        ...(record?.reviewer === l && !opened ? { record: true as const } : {}),
      },
    });
  });
  for (const p of suggested.leftOut)
    limited.push(
      prItem(p, { relation: 'reviewer', reason: 'next-review', why: 'next for you to review', review: true }),
    );

  // Their issues (a claim is among the assignees already). A planner may
  // offer an issue from any column or none: claimed, it is to pick up until
  // it moves to In progress, or on to the QA, the reporter or Done.
  const onBoard = new Map(snap.board.map((b) => [b.number, b]));
  const claimed = new Set((snap.claims ?? []).filter((c) => same(c.login, login)).map((c) => c.number));
  const issues: Draft[] = [];
  const failed = new Map((snap.qaReports ?? []).filter((r) => r.verdict === 'fail').map((r) => [r.number, r]));
  for (const i of snap.issues) {
    const b = onBoard.get(i.number);
    if (isEpic(i) || (b && isEpic(b)) || !(b?.assignees ?? i.assignees).some((a) => same(a, login))) continue;
    const status = b?.boardStatus ?? null;
    const claim = claimed.has(i.number);
    const fail = failed.get(i.number);
    const updated = b?.updatedAt ?? i.updatedAt;
    const linked = prsOf.get(i.number) ?? [];
    const urgent = i.priority === 'Urgent' && (status === 'Triage' || status === 'Todo');
    const quiet =
      status === 'In progress' && !linked.length && now.getTime() - Date.parse(updated) >= snap.staleDays * 86_400_000;
    // Waiting for its reporter, since it was put there: not since it was opened, months before.
    const since =
      urgent || quiet ? updated : status === FOR_REPORTER ? (b?.statusSince ?? updated) : (i.createdAt ?? i.updatedAt);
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
    else if (fail && !pickedUp(snap, i.number, fail, status, b?.statusSince ?? null))
      // Their fix failed the QA's test (#101, PR 9b): to act on, until they pick it up again (the owner's choice).
      act.push(
        item({
          reason: 'qa-failed',
          why: `${fail.login}'s test failed`,
          since: fail.at,
          report: { by: fail.login, at: fail.at, url: fail.url },
        }),
      );
    else if (status === TO_TEST) others.push(item({ reason: 'with-qa', why: 'with the QA' }));
    // The reporter is asked (after a `Refs #n` merge, usually whether it is
    // fixed): their move, not the developer's, claim or not. A claim stays (a
    // planner moves it back to Todo if it isn't fixed: theirs to start again).
    else if (status === FOR_REPORTER) others.push(item({ reason: 'with-reporter', why: 'waiting for its reporter' }));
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
  // What a planner offered them by hand, nobody on it yet: after their own, to claim.
  // The planner's choice, as a claim is theirs: Focus only never leaves it out.
  const picked: Draft[] = [];
  for (const [n, why] of offeredTo(login, snap.board, snap.offers ?? [], [])) {
    const b = onBoard.get(n);
    if (!b || why.from !== 'planner') continue;
    const since = b.createdAt ?? b.updatedAt ?? null;
    picked.push(
      base({
        key: `issue-${n}`,
        kind: 'issue',
        relation: 'offered',
        reason: 'offered',
        why: `offered by ${why.by}`,
        since,
        order: rank(issueInput(n, b.labels, since ?? NO_TIME), entries),
        issue: issueView(n, b.title, b.url, b.boardStatus),
      }),
    );
  }
  // A dev's Areas, with the team's switch on: the first AREA_OPEN_COUNT open
  // issues in them nobody is on, after their own, for them to claim. Never
  // parked: not theirs, so what Focus only leaves out is simply not offered.
  const areaOpen: Draft[] = [];
  for (const [n, why] of areaOpenIn(login, who.roles, snap)) {
    const b = onBoard.get(n);
    // A planner's pick says so once, as theirs.
    if (!b || why.from !== 'area' || picked.some((d) => d.key === `issue-${n}`)) continue;
    const since = b.createdAt ?? b.updatedAt ?? null;
    const input = issueInput(n, b.labels, since ?? NO_TIME);
    if (!withinLimits(input, entries)) continue;
    areaOpen.push(
      base({
        key: `issue-${n}`,
        kind: 'issue',
        relation: 'area',
        role: 'dev',
        reason: 'area-open',
        // The label or epic of their areas it falls under: the row shows it as a tag, nothing more.
        why: why.label,
        since,
        order: rank(input, entries),
        issue: issueView(n, b.title, b.url, b.boardStatus),
      }),
    );
  }
  // An issue the planners highlight for them by name joins Up next, theirs or
  // not, unless it already shows elsewhere; with Claim while nobody is on it.
  // What Focus only leaves out stays out, as for the areas.
  const taken = new Set(
    [...act, ...issues, ...picked, ...areaOpen, ...flight, ...others, ...parked, ...limited].map((d) => d.key),
  );
  const named: Draft[] = [];
  const anyClaim = new Set((snap.claims ?? []).map((c) => c.number));
  for (const n of namedFor(l, snap)) {
    const b = onBoard.get(n);
    if (!b || isEpic(b) || taken.has(`issue-${n}`) || b.assignees.some((a) => same(a, login))) continue;
    const since = b.createdAt ?? b.updatedAt ?? NO_TIME;
    const input = issueInput(n, b.labels, since);
    if (!withinLimits(input, entries)) continue;
    const free = !b.assignees.length && !anyClaim.has(n);
    named.push(
      base({
        key: `issue-${n}`,
        kind: 'issue',
        relation: 'highlight',
        role: hat,
        reason: 'highlighted',
        why: 'highlighted for you',
        since,
        order: rank(input, entries),
        issue: issueView(n, b.title, b.url, b.boardStatus),
        ...(free ? { flags: { claimable: true as const } } : {}),
      }),
    );
  }
  // Each in its own order, then merged: the next reviews keep theirs; their own, what the planners
  // highlighted for them, a planner's picks, their areas' (capped, but never a highlighted one).
  const areas = areaOpen.sort(byRank).filter((d, k) => k < AREA_OPEN_COUNT || d.order.highlighted);
  const offered = [...named.sort(byRank), ...picked.sort(byRank), ...areas];
  next.push(...merge(reviews, [...issues.sort(byRank), ...offered], byRank));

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

  // Someone else's work running into a task of theirs (./collisions.ts): to talk over before a conflict does.
  // The shared files for the team alone: a report token anyone may hold could name made-up files to learn
  // which others change (the owner's choice). Marked seen, In flight until it grows.
  const filesShown = onTeam(who.roles);
  // One item per task, everyone it runs into together: a task changing files every translation PR changes
  // would be a row per translator.
  const byTask = new Map<string, { full: Collision[]; shown: Collision[] }>();
  for (const found of who.others ? [] : (snap.collisions ?? [])) {
    if (!same(found.login, login)) continue;
    const c = forReader(found, filesShown);
    if (!c) continue;
    // By PC and task, not by key: a dash in either name could make two tasks' keys the same.
    const task = `${c.machine}\n${c.task}`;
    const at = byTask.get(task) ?? { full: [], shown: [] };
    at.full.push(found);
    at.shown.push(c);
    byTask.set(task, at);
  }
  for (const { full, shown } of byTask.values()) {
    const first = shown[0];
    if (!first) continue;
    const key = collisionKey(first);
    const row = snap.agents.find(
      (r) => same(r.login, login) && r.machine === first.machine && r.task?.name === first.task,
    );
    if (!row?.task) continue;
    const mark = snap.collisionsSeen?.find((x) => same(x.login, login) && x.key === key);
    // Seen with what the reader may see of it: every shared file, for the team.
    const seen = stillSeen(filesShown ? full : shown, mark);
    (seen ? flight : act).push(
      base({
        key,
        kind: 'task',
        relation: 'author',
        reason: 'collision',
        why: collisionWords(filesShown ? full : shown),
        order: rank({ priority: null, priorityRank: null, labels: [], since: NO_TIME }, []),
        rank: null,
        // Grown since it was seen: news again (a notice's key reads it).
        since: mark && !seen ? mark.seenAt : null,
        tasks: [refOf(row, row.task)],
        collisions: shown,
        ...(seen ? { flags: { seen: true as const } } : {}),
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
  const week = reviewWeekOf(l, snap);
  return {
    login,
    planner,
    maintainer,
    roles,
    focus: focusView(l, snap),
    mainRed: main?.ci.state === 'Fail' ? main.ci : null,
    items,
    counts,
    ...(week
      ? {
          reviewWeek: {
            duty: week.duty,
            done: week.done,
            first: week.first ?? !!snap.priorities?.reviewsFirst,
            capped: week.left === 0,
          },
        }
      : {}),
  };
}

/** When the Hub releases a quiet claim, in days from now: "released in 3 days", "released today". */
export function releaseIn(at: string, now: Date): string {
  const days = Math.ceil((Date.parse(at) - now.getTime()) / 86_400_000);
  return days <= 0 ? 'released today' : `released in ${days} day${days === 1 ? '' : 's'}`;
}

/**
 * The project manager's items: Triage issues with no Priority or nobody
 * assigned, In progress issues nobody is on; in Waiting Review, an issue
 * with no QA named or whose QA has been quiet for QA_QUIET_MS; waiting for
 * the reporter, one they have answered or that has waited NO_ANSWER_MS;
 * Todo issues assigned and untouched past twice staleDays; offers nobody
 * took in OFFER_QUIET_MS and claims gone quiet; a contributor free after a
 * merge, with the next issue to offer them; and people blocked for days (a
 * session waiting a day, a PR stuck on its author or its reviewers, an In
 * progress issue untouched past twice staleDays). Never a maintainer's
 * move: a PR stuck in the decision, ready or queue lane is a maintainer's.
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
  // The planner's own order is the project's: no Focus or area places these.
  const none: ProfileEntry[] = [];
  const lit = highlightsFor(login, snap.priorities);
  const staleMs = snap.staleDays * 86_400_000;
  const ago = (t: string | null | undefined) => (t ? now.getTime() - Date.parse(t) : 0);
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const closing = new Set(snap.prs.filter((p) => !p.isBot).flatMap(linkedIssues));
  const claimed = new Set((snap.claims ?? []).map((c) => c.number));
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
      // In Triage since it got there (the Control room's inbox says the same).
      const since = b.statusSince ?? b.createdAt ?? i.createdAt ?? updated;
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
      !claimed.has(b.number)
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
    else if (b.boardStatus === TO_TEST) {
      // Waiting for its test since it got there: no QA to test it, or a QA who hasn't said a word since.
      const since = b.statusSince ?? updated;
      const spoke = !!b.qaCommentedAt && Date.parse(b.qaCommentedAt) > Date.parse(since);
      // Quiet since its last change too: the Hub keeps no time a QA was named, and naming
      // one (its qa-assigned label) touches the issue, so a QA named late isn't quiet at once.
      const quiet = Date.parse(updated) > Date.parse(since) ? updated : since;
      if (!b.qa || !hasQaLabel(b.labels))
        out.push(
          issue({
            reason: 'no-qa',
            why: 'Waiting Review, no QA named',
            since,
            age: ageOf('review', since, now),
            person: b.assignees[0] ?? null,
          }),
        );
      // The planner's own test is theirs already (to-test).
      else if (!same(b.qa, login) && !spoke && ago(quiet) >= QA_QUIET_MS)
        out.push(
          issue({
            reason: 'qa-quiet',
            why: `QA quiet for ${QA_QUIET_MS / DAY_MS} days`,
            since: quiet,
            age: ageOf('review', quiet, now),
            person: b.qa,
          }),
        );
    } else if (b.boardStatus === FOR_REPORTER) {
      const since = b.statusSince ?? updated;
      const answered = b.reporterCommentedAt && Date.parse(b.reporterCommentedAt) > Date.parse(since);
      if (answered)
        out.push(
          issue({
            reason: 'reporter-answered',
            why: `the reporter answered, still in ${FOR_REPORTER}`,
            since: b.reporterCommentedAt ?? since,
            age: ageOf('review', b.reporterCommentedAt ?? since, now),
            person: b.assignees[0] ?? null,
          }),
        );
      else if (ago(since) >= NO_ANSWER_MS)
        out.push(
          issue({
            reason: 'no-answer',
            why: `no answer from the reporter for ${NO_ANSWER_MS / DAY_MS} days`,
            since,
            age: ageOf('review', since, now, { slow: NO_ANSWER_MS / 3_600_000, stuck: (2 * NO_ANSWER_MS) / 3_600_000 }),
            person: b.assignees[0] ?? null,
          }),
        );
    } else if (
      b.boardStatus === 'Todo' &&
      b.assignees.length &&
      !b.assignees.some((a) => same(a, login)) &&
      !closing.has(b.number) &&
      ago(updated) >= 2 * staleMs &&
      // A claim has its own item: claim-quiet.
      !claimed.has(b.number)
    )
      out.push(
        issue({
          reason: 'todo-untouched',
          why: `Todo, assigned and untouched for ${2 * snap.staleDays} days`,
          since: updated,
          age: ageOf('review', updated, now, { slow: snap.staleDays * 48, stuck: snap.staleDays * 96 }),
          person: b.assignees[0] ?? null,
        }),
      );
  }

  // Claims gone quiet: no PR, no update since the claim or for staleDays (./quiet-claims.ts).
  for (const { claim: c, since: last, releaseAt } of claimActivity(snap)) {
    const b = snap.board.find((x) => x.number === c.number);
    const i = issueOf.get(c.number);
    if (!i || ago(last) < staleMs) continue;
    out.push(
      base({
        // Not issue-<n>: the issue can have a board item of its own (no QA, no answer…), and one key shows once.
        key: `claim-${c.number}`,
        kind: 'issue',
        ...project,
        reason: 'claim-quiet',
        // With the release on, when: the card's line is short, and its avatar names the claimer.
        why: releaseAt
          ? `quiet: ${releaseIn(releaseAt, now)}`
          : `claimed by ${c.login}, quiet for ${snap.staleDays} days`,
        since: last,
        age: ageOf('review', last, now, { slow: snap.staleDays * 24, stuck: snap.staleDays * 48 }),
        order: rank(issueInput(c.number, i.labels, last), none),
        person: c.login,
        issue: issueView(c.number, i.title, i.url, b?.boardStatus ?? null),
      }),
    );
  }

  // Offers nobody took, each on its own (its Withdraw is that person's): the issue still free
  // OFFER_QUIET_MS after the offer. A claim, an assignee or an open PR on it ends them.
  const boardOf = new Map(snap.board.map((b) => [b.number, b]));
  for (const o of snap.offers ?? []) {
    const n = o.number;
    const b = boardOf.get(n);
    const i = issueOf.get(n);
    if (!i || isEpic(i) || (b && isEpic(b)) || claimed.has(n) || closing.has(n) || (b?.assignees ?? i.assignees).length)
      continue;
    if (ago(o.at) < OFFER_QUIET_MS) continue;
    out.push(
      base({
        key: `offer-${n}-${o.login.toLowerCase()}`,
        kind: 'issue',
        ...project,
        reason: 'offer-quiet',
        why: `offered to ${o.login}, not taken for ${OFFER_QUIET_MS / DAY_MS} days`,
        since: o.at,
        age: ageOf('review', o.at, now, { slow: OFFER_QUIET_MS / 3_600_000, stuck: (2 * OFFER_QUIET_MS) / 3_600_000 }),
        order: rank(issueInput(n, i.labels, o.at), none),
        person: o.login,
        issue: issueView(n, i.title, i.url, b?.boardStatus ?? null),
      }),
    );
  }

  out.push(...freeContributors(snap, now, issueOf, closing, base, issueInput, issueView));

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
    // Runs to approve are a maintainer's move, never the project manager's.
    if (p.isBot || p.isDraft || p.state.hidden || same(p.author, login) || p.awaitingApproval.length) continue;
    const place = placeOf(p, now);
    if (place.age !== 'stuck' || !BLOCKED_LANES.has(place.lane)) continue;
    out.push(
      prItem(p, {
        ...project,
        reason: 'stuck-pr',
        why: `stuck: ${place.why}`,
        person: p.author,
        order: rank(
          {
            ...prRankInputOf(snap)(p),
            highlight: highlightOf(lit, p.number),
            since: place.since ?? NO_TIME,
          },
          none,
        ),
      }),
    );
  }
  return out;
}

/** Labels about a PR's handling, not its subject: no match for the next issue. */
const HANDLING = new Set([PR_SLOT_LABEL, 'on-hold', 'needs-description', 'dependencies']);
/** The label that offers an issue to any newcomer: the next issue when nothing else matches. */
const FIRST_ISSUE = 'good first issue';

/**
 * Contributors free after a merge: someone outside the team whose PR merged
 * within FREE_AFTER_MERGE_MS and who has nothing on now (no open PR, no
 * open issue assigned or claimed, nothing offered to them). Each with the
 * next issue to offer them: a Todo issue nobody is on, offered or has an open PR on, that
 * shares the most labels with the PRs they had merged lately (a `good first
 * issue` when none does), then by Priority, then the oldest, and not one
 * already suggested to a contributor whose merge is newer. None to offer: no
 * item, since a planner can't act on it here.
 */
function freeContributors(
  snap: Snapshot,
  now: Date,
  issueOf: Map<number, SnapshotIssue>,
  closing: Set<number>,
  base: (o: Partial<Draft> & Pick<Draft, 'key' | 'kind' | 'relation' | 'reason' | 'why' | 'order'>) => Draft,
  issueInput: (n: number, labels: string[], since: string) => RankInput,
  issueView: (n: number, title: string, url: string, status: string | null) => WorkItem['issue'],
): Draft[] {
  const merged = (snap.mergedRecent ?? []).filter(
    (p) => !p.isBot && p.author && isOutside(p) && now.getTime() - Date.parse(p.mergedAt) < FREE_AFTER_MERGE_MS,
  );
  if (!merged.length) return [];
  const busy = new Set<string>();
  for (const p of snap.prs) if (p.author) busy.add(p.author.toLowerCase());
  for (const b of snap.board) if (b.boardStatus !== 'Done') for (const a of b.assignees) busy.add(a.toLowerCase());
  for (const o of snap.offers ?? []) busy.add(o.login.toLowerCase());
  const offered = new Set((snap.offers ?? []).map((o) => o.number));
  const open = snap.board.filter(
    (b) =>
      b.boardStatus === 'Todo' &&
      !b.assignees.length &&
      !isEpic(b) &&
      !offered.has(b.number) &&
      // Someone's open PR is on it already.
      !closing.has(b.number) &&
      issueOf.has(b.number),
  );
  const out: Draft[] = [];
  const seen = new Set<string>();
  // An issue suggested to one contributor isn't to the next: two offers of it would race to the claim.
  const suggested = new Set<number>();
  // The newest merge first: each contributor once, from their latest.
  for (const p of [...merged].sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))) {
    const who = p.author as string;
    const l = who.toLowerCase();
    if (seen.has(l) || busy.has(l)) continue;
    seen.add(l);
    const theirs = new Set(
      merged
        .filter((m) => m.author?.toLowerCase() === l)
        .flatMap((m) => m.labels.map((x) => x.toLowerCase()))
        .filter((x) => !HANDLING.has(x)),
    );
    const scored = open
      .filter((b) => !suggested.has(b.number))
      .map((b) => {
        const shared = b.labels.filter((x) => theirs.has(x.toLowerCase()));
        const first = b.labels.some((x) => x.toLowerCase() === FIRST_ISSUE);
        return { b, shared, first, score: shared.length * 2 + (first ? 1 : 0) };
      });
    const best = scored
      .filter((x) => x.score > 0)
      .sort((x, y) => {
        const rx = issueOf.get(x.b.number)?.priorityRank ?? 99;
        const ry = issueOf.get(y.b.number)?.priorityRank ?? 99;
        return (
          y.score - x.score ||
          rx - ry ||
          (x.b.createdAt ?? '').localeCompare(y.b.createdAt ?? '') ||
          x.b.number - y.b.number
        );
      })[0];
    if (!best) continue;
    const { b } = best;
    suggested.add(b.number);
    const why = best.shared.length ? `same label: ${best.shared.join(', ')}` : FIRST_ISSUE;
    out.push(
      base({
        key: `next-${l}`,
        kind: 'issue',
        relation: 'planner',
        role: 'planner',
        reason: 'offer-next',
        why: `${who} is free since #${p.number} merged · ${why}`,
        since: p.mergedAt,
        order: rank(issueInput(b.number, b.labels, p.mergedAt), []),
        person: who,
        issue: issueView(b.number, b.title, b.url, b.boardStatus),
      }),
    );
  }
  return out;
}
