// Widget view models: pure functions from a snapshot of the database to what
// each widget shows. The browser only draws them (no business logic there).
//
// How they map to the aurora-tools PR panel (prs.ps1), for the one-week
// comparison: its MERGE QUEUE section is `queue`'s queued rows; WAITING ON
// THE AUTHOR is `waiting`; READY TO REVIEW / MERGE is `review`, plus the rows
// of `queue` not in the queue (verdict ✅), plus the rows of `decisions` not
// waiting. Unlike the panel, bots' PRs are left out everywhere.

import type { AwaitingRun } from '../db/schema.js';
import type { IssueClaim, IssueOffer } from '../domain/contribute.js';
import type { DraftKind } from '../domain/drafts.js';
import { askedForSteps, DESCRIPTION_LABEL, descriptionProblems } from '../domain/pr-description.js';
import { byCreated, PR_SLOT_LABEL, PR_SLOT_LIMIT, type SlotItem, type SlotPlan, slotPlan } from '../domain/pr-slots.js';
import { orderPrs, type PrState } from '../domain/pr-state.js';
import {
  areaEpicsOf,
  areasOf,
  entryName,
  type FocusItem,
  focusItems,
  type Highlight,
  highlightOf,
  highlightsFor,
  highlightsForAll,
  type LinkedIssue,
  NO_PRIORITIES,
  type ProfileEntry,
  prRankInput,
  type RankInput,
  type RankWhy,
  type ReviewRecord,
  type ReviewWeek,
  rankingEntries,
  reviewRoute,
  reviewsThisWeek,
  reviewWeek,
  sortRanked,
  type TeamPriorities,
} from '../domain/priorities.js';
import { type ClaimItem, claimedBy, claimRefusal } from '../domain/review-claims.js';
import type { QueueEvent } from '../domain/review-queue.js';
import type { FounderReview } from '../domain/team-reviews.js';
import type { Collision, CollisionSeen } from './collisions.js';
import { buildCrashes, type CrashesModel, type SnapshotCrash } from './crashes.js';
import { buildEpics, type EpicsModel, isEpic } from './epics.js';
import { humanDecisions, verdictNote } from './findings.js';
import type { LiveAgent } from './live-agents.js';
import { buildMergeQueue, type MergeQueueModel } from './merge-queue.js';
import { buildMyWork, type MyWork, type Stage, type WorkFor, type WorkItem } from './my-work.js';
import {
  type ActivityModel,
  type BoardModel,
  type BuildsModel,
  buildActivity,
  buildBoard,
  buildBuilds,
  buildMilestones,
  buildTasks,
  type MilestonesModel,
  type Phase2Snapshot,
  type TasksModel,
} from './phase2.js';
import { buildPulls, type PullsModel } from './pulls.js';
import { buildToday, type TodayModel } from './today.js';
import { buildWork, type ReviewPosted, type SnapshotAgentRow, type WorkModel } from './work.js';

/** OWNER, MEMBER and COLLABORATOR are the team: Test-PrSlotTeam in scripts/tools/pr-slots.ps1. */
export const TEAM_ASSOCIATIONS = ['OWNER', 'MEMBER', 'COLLABORATOR'];

export const SHARED_WIDGETS = [
  'decisions',
  'mergequeue',
  'queue',
  'waiting',
  'review',
  'outside',
  'builds',
  'milestones',
  'epics',
  'crashes',
  'tasks',
  'activity',
  'work',
  'pulls',
] as const;
/** Built for each signed-in user. */
export const PER_USER_WIDGETS = ['me', 'board', 'today'] as const;
export const WIDGETS = [...SHARED_WIDGETS, ...PER_USER_WIDGETS] as const;
export type PerUserWidgetId = (typeof PER_USER_WIDGETS)[number];
export type SharedWidgetId = (typeof SHARED_WIDGETS)[number];
export type WidgetId = (typeof WIDGETS)[number];

/** One open PR as the database holds it, with its computed state. */
export interface SnapshotPr {
  number: number;
  title: string;
  url: string;
  /** The description; null until the Hub has read it. */
  body?: string | null;
  author: string | null;
  authorAssociation: string | null;
  isBot: boolean;
  isDraft: boolean;
  additions: number | null;
  deletions: number | null;
  labels: string[];
  headSha: string | null;
  headRef: string | null;
  headRepoFullName: string | null;
  updatedAt: string;
  state: PrState;
  /** Runs on the head commit waiting for a maintainer's approval. */
  awaitingApproval: AwaitingRun[];
  /** Issues it closes on merge. */
  closesIssues: number[];
  /** Issues its description refers to (`Refs #n`, src/domain/issue-refs.ts): linked as those it closes are. */
  refsIssues?: number[];
  /** Its review claims (src/domain/review-claims.ts): who claimed it, its reviews and answers; null until read. */
  reviewClaim?: ClaimItem | null;
  /** Its reviews and its author's answers by the review queue's kinds (src/domain/review-queue.ts); null until read. */
  reviewEvents?: QueueEvent[] | null;
  /** Team members reviewing it now (their reporter and Claude hook): src/widgets/work.ts reviewersByPr. */
  reviewing?: string[];
  /** Its author's Claude sessions on it now, per PC (./live-agents.ts). */
  agents?: LiveAgent[];
  /** MERGEABLE, CONFLICTING or UNKNOWN. */
  mergeable?: string | null;
  /** Its founders' review (src/domain/team-reviews.ts): asked and waiting, approved, or never asked. */
  founderReview?: FounderReview;
  createdAt?: string | null;
  /** The comment the verdict was read from, when it is Warn or Fail. */
  review?: { id: number; body: string | null } | null;
  /** When its last review comment was posted (any verdict): the pipeline's clock (src/domain/pipeline.ts). */
  reviewedAt?: string | null;
  /** When changes were last asked for, if that is the last word. */
  askedAt?: string | null;
  /** An outside contributor's PR a maintainer started reviewing, for its review slot (./snapshot.ts). */
  slotReviewed?: boolean;
}

export interface SnapshotIssue {
  number: number;
  title: string;
  url: string;
  assignees: string[];
  labels: string[];
  updatedAt: string;
  createdAt?: string | null;
  /** Who opened it: their own issue, for the access rules (src/access/access.ts). */
  author?: string | null;
  /** The board's Priority field and its rank, 0 most urgent. */
  priority?: string | null;
  priorityRank?: number | null;
  /** The organisation's issue type: an Epic is no work item (./epics.ts). */
  issueType?: string | null;
  /** Its milestone's number, and the epic it belongs to: what a Focus can name. */
  milestone?: number | null;
  epic?: number | null;
}

/** A PR merged lately, for the Control room's history (src/widgets/control-room.ts) and a contributor's next issue. */
/** A merged PR that closes or refers to an open issue someone holds (./snapshot.ts loadAssignedMerged). */
export interface AssignedMergedPr {
  number: number;
  title: string;
  url: string;
  author: string | null;
  labels: string[];
  /** The held issues it closes or refers to. */
  issues: number[];
  mergedAt: string;
}

export interface MergedPr {
  number: number;
  title: string;
  url: string;
  author: string | null;
  authorAssociation: string | null;
  isBot: boolean;
  labels: string[];
  /** The issues it closed or referred to (`Closes #n`, `Refs #n`). */
  issues: number[];
  createdAt: string | null;
  mergedAt: string;
  /** Its first review comment by someone else (`## Review`…), null when the Hub has none. */
  firstReviewAt: string | null;
  mergedBy: string | null;
  /** Its branch: the Agents page puts it on the PC whose task had it (src/work/lanes.ts). */
  headRef?: string | null;
}

/** An issue given to a QA (`qa-assigned`), as the Control room's history reads it. */
export interface QaIssue {
  number: number;
  qa: string | null;
  boardStatus: string | null;
  state: 'open' | 'closed';
  statusSince: string | null;
  qaCommentedAt: string | null;
  closedAt: string | null;
}

/** A bug (issue type Bug, or the `bug` label) opened or closed lately: the Control room's Bugs in vs out. */
export interface RecentBug {
  number: number;
  createdAt: string | null;
  closedAt: string | null;
  /** GitHub's: completed, not_planned, duplicate…; null while open or unknown. */
  stateReason: string | null;
}

export interface Snapshot extends Phase2Snapshot {
  prs: SnapshotPr[];
  issues: SnapshotIssue[];
  computedAt: string;
  /** The reporters and their tasks (Work in progress). */
  agents: SnapshotAgentRow[];
  /** The founders team's logins (hub.config.yaml `founders.team`): whose move a PR waiting on them is; none when unread. */
  founders?: string[];
  staleDays: number;
  /** hub.config.yaml `openPrDays`: when a task with commits and no PR asks "Open a PR?" (./my-work.ts); 3 when absent. */
  openPrDays?: number;
  /** Review comments posted lately, for "review posted" and "being reviewed by". */
  reviewsPosted?: ReviewPosted[];
  /**
   * The PRs each person reviewed this week, by lower-case login
   * (src/domain/priorities.ts `weekCounts`), from every review: counted
   * before access scopes `reviewsPosted` to the PRs a reader sees, so a
   * review duty counts the merged PRs too. Absent: counted from `reviewsPosted`.
   */
  reviewWeeks?: Record<string, number>;
  /** The Focus, reviews before new work, each person's Areas (src/domain/priorities.ts). */
  priorities?: TeamPriorities;
  /** Every open issue, bots' included: what a PR takes its Priority and labels from. */
  linkedIssues?: LinkedIssue[];
  /** Crash report issues, open and closed (./crashes.ts). */
  crashes?: SnapshotCrash[];
  /** The planners' offers (src/domain/contribute.ts). */
  offers?: IssueOffer[];
  /** The merged PRs naming an open issue someone holds: still that issue's PR (Contribute, quiet claims). */
  assignedMerged?: AssignedMergedPr[];
  /**
   * Each issue's latest QA report posted from the Hub, when it stands (#101,
   * PR 9b; src/qa/runs.ts standingReports): a Fail is the dev's to act on.
   */
  qaReports?: SnapshotQaReport[];
  /**
   * The QAs' standing Passes and the planners' word on each (#183, src/qa/closing.ts
   * loadClosing): the closing queue and its Control room card. Planners only, as `qaIssues`.
   */
  closing?: SnapshotClosing[];
  /** Agents' drafts waiting for their person (#101, PR 10; src/issues/drafts.ts): what and where, never their text. */
  drafts?: SnapshotDraft[];
  /** The claims counting as the assignment, already in `issues` and `board` as their assignees. */
  claims?: IssueClaim[];
  /** Each open issue's Claude sessions on it now, per PC (./live-agents.ts); an issue with none is absent. */
  issueAgents?: Record<number, LiveAgent[]>;
  /**
   * Each task's collisions with someone else's work (./collisions.ts): read
   * only for the reader's own tasks (their Today, My machines, the briefing).
   */
  collisions?: Collision[];
  /** The collisions people marked seen (./collisions.ts): server only, as the collisions. */
  collisionsSeen?: CollisionSeen[];
  /** Days after which the Hub releases a quiet claim (./quiet-claims.ts); null or absent when it doesn't (`writes.claims` off). */
  releaseDays?: number | null;
  /** The PRs merged in the last 60 days, or since the latest stable release if that is longer ago (snapshot.ts loadHistory). */
  mergedRecent?: MergedPr[];
  /** The stable releases (src/widgets/releases.ts stableReleases), the newest first: Waiting to ship. */
  stableReleases?: { tag: string; name: string | null; url: string | null; prerelease: boolean; publishedAt: string }[];
  /** The QA issues open, and those closed since mergedRecent starts. */
  qaIssues?: QaIssue[];
  /** Bugs opened or closed in the last 30 days. */
  recentBugs?: RecentBug[];
}

/** A PR as every widget shows it. */
export interface PrView {
  number: number;
  title: string;
  url: string;
  author: string | null;
  outside: boolean;
  draft: boolean;
  additions: number | null;
  deletions: number | null;
  labels: string[];
  updatedAt: string;
  status: PrState['status'];
  ci: { state: PrState['ci']['state']; label: string; since: string | null };
  queue: { state: PrState['queue']['state']; label: string; position: number; since: string | null };
  review: { state: PrState['review']['state']; label: string };
  waiting: PrState['waiting'];
  hidden: boolean;
  /** Team members reviewing it now. */
  reviewing: string[];
  /** Its author's Claude sessions working or waiting on it now, per PC. */
  agents: LiveAgent[];
  /** Its founders' review (src/domain/team-reviews.ts): waiting, approved, or never asked. */
  founderReview?: FounderReview;
  /** Its branch conflicts with the base: it needs a rebase. */
  conflicting: boolean;
}

export interface PrListModel {
  items: PrView[];
}
export interface DecisionsModel {
  /** `note`: the reason after the verdict; `decisions`: the Findings bullets for a human. */
  items: { pr: PrView; note: string | null; decisions: string[]; reviewUrl: string | null }[];
}
export interface OutsideModel {
  /** PRs whose head commit has runs waiting for approval, longest waiting first. */
  awaitingApproval: { pr: PrView; runs: AwaitingRun[]; since: string | null }[];
  /** PRs the description check labelled `needs-description`. */
  needsDescription: PrView[];
  /**
   * By PR number, the parts of those PRs' descriptions that the check's rules
   * (src/domain/pr-description.ts) still find missing: left out for a draft
   * (the check skips them) and while the description is not read yet. A field
   * of its own, so that a page from before it still reads needsDescription.
   */
  descriptionMissing: Record<number, string[]>;
  waitingForSlot: number;
  /**
   * The review slots (src/domain/pr-slots.ts) of the outside contributors
   * who have a PR waiting for one, are at the limit, or are owed something
   * by the Review slots workflow. Most in review first.
   */
  slots: SlotView[];
  /** Outside contributors' open PRs that are not hidden. */
  inReview: number;
}
export interface SlotView {
  author: string;
  /** Open PRs taking a slot: not a draft, not on hold, not waiting. */
  inReview: number;
  limit: number;
  /** Waiting for a slot, in the order they come back: the oldest first. */
  waiting: PrView[];
  /** What the Review slots workflow has yet to do, by its rules: empty when it has caught up. */
  pending: SlotPlan;
}

/** What orders a person's queue: the Focus in force (its items, by name), and whether their Areas do. */
export interface QueueFocus {
  team: string | null;
  areas: boolean;
}

/**
 * My queue: a compact summary of the signed-in person's work (./my-work.ts),
 * the same items as Today: how many in each stage, and the first ones to do.
 */
export interface MeModel {
  login: string;
  /** What orders the stages: the Focus, and whether your areas do. */
  focus: QueueFocus;
  counts: Record<Stage, number>;
  /** The first ME_TOP of Act now, then of Up next, in Today's order. */
  top: WorkItem[];
  /** Of the parked, what Focus only left out. */
  limited: number;
}

/** How many items My queue shows: the rest is on Today. */
export const ME_TOP = 5;

/** A row of the planners' preview: a PR to review or an issue. */
export type UpItem = { why: RankWhy } & ({ kind: 'pr'; pr: PrView } | { kind: 'issue'; issue: SnapshotIssue });

export type WidgetModel = { id: WidgetId; computedAt: string } & (
  | ({ id: 'decisions' } & DecisionsModel)
  | ({ id: 'queue' | 'waiting' | 'review' } & PrListModel)
  | ({ id: 'mergequeue' } & MergeQueueModel<PrView>)
  | ({ id: 'outside' } & OutsideModel)
  | ({ id: 'me' } & MeModel)
  | ({ id: 'builds' } & BuildsModel)
  | ({ id: 'board' } & BoardModel)
  | ({ id: 'milestones' } & MilestonesModel)
  | ({ id: 'epics' } & EpicsModel)
  | ({ id: 'crashes' } & CrashesModel)
  | ({ id: 'tasks' } & { tasks: TasksModel | null })
  | ({ id: 'activity' } & ActivityModel)
  | ({ id: 'work' } & WorkModel)
  | ({ id: 'pulls' } & PullsModel<PrView>)
  | ({ id: 'today' } & TodayModel)
);

/** Not yet known (a row stored before the field existed) counts as the team, until the next reconcile. */
export const isOutside = (p: Pick<SnapshotPr, 'authorAssociation'>) =>
  !!p.authorAssociation && !TEAM_ASSOCIATIONS.includes(p.authorAssociation.toUpperCase());

export function prView(p: SnapshotPr): PrView {
  const s = p.state;
  return {
    number: p.number,
    title: p.title,
    url: p.url,
    author: p.author,
    outside: isOutside(p),
    draft: p.isDraft,
    additions: p.additions,
    deletions: p.deletions,
    labels: p.labels,
    updatedAt: p.updatedAt,
    status: s.status,
    ci: { state: s.ci.state, label: s.ci.label, since: s.ci.since },
    queue: { state: s.queue.state, label: s.queue.label, position: s.queue.position, since: s.queue.since },
    review: s.review,
    waiting: s.waiting,
    hidden: s.hidden,
    reviewing: p.reviewing ?? [],
    agents: p.agents ?? [],
    conflicting: p.mergeable === 'CONFLICTING',
    founderReview: p.founderReview ?? null,
  };
}

/** Bots are left out; the rest in panel order (queue, then not waiting, then waiting). */
function visible(prs: SnapshotPr[]): SnapshotPr[] {
  return orderPrs(prs.filter((p) => !p.isBot).map((p) => ({ input: p, state: p.state }))).map((r) => r.input);
}

const isDecision = (p: SnapshotPr) => p.state.review.state === 'Warn' || p.state.review.state === 'Fail';
const isQueue = (p: SnapshotPr) => !!p.state.queue.state || (p.state.review.state === 'Ok' && !p.state.waiting);
const isWaiting = (p: SnapshotPr) => !!p.state.waiting;
const isReview = (p: SnapshotPr) =>
  !p.state.waiting && !p.state.queue.state && (p.state.review.state === 'Pending' || p.state.review.state === 'Done');

function decisions(prs: SnapshotPr[]): DecisionsModel {
  return {
    items: prs.filter(isDecision).map((p) => ({
      pr: prView(p),
      note: verdictNote(p.review?.body),
      decisions: humanDecisions(p.review?.body),
      reviewUrl: p.review ? `${p.url}#issuecomment-${p.review.id}` : null,
    })),
  };
}

/** A PR as the review slot plan reads it (Get-PrSlotPlan's items). */
export function slotItem(p: SnapshotPr): SlotItem {
  const has = (l: string) => p.labels.some((x) => x.toLowerCase() === l);
  return {
    number: p.number,
    draft: p.isDraft,
    waiting: has(PR_SLOT_LABEL),
    onHold: has('on-hold'),
    // In the merge queue, or set to merge automatically.
    protected: p.state.queue.state !== '',
    // The workflow looks for a team member's review in the last 50 comments;
    // the Hub, for one by anyone but the author and the bots in the last 10.
    reviewed: p.slotReviewed ?? (p.state.review.state !== 'Pending' || p.state.changesAsked),
    // Never missing on GitHub; a row without it is read again at the reconcile.
    created: p.createdAt ?? p.updatedAt,
  };
}

/** Each outside contributor's slots, for those worth a line (OutsideModel.slots). */
function slots(theirs: SnapshotPr[]): SlotView[] {
  const byAuthor = new Map<string, SnapshotPr[]>();
  for (const p of theirs) if (p.author) byAuthor.set(p.author, [...(byAuthor.get(p.author) ?? []), p]);
  const out: SlotView[] = [];
  for (const [author, prs] of byAuthor) {
    const items = prs.map(slotItem);
    const pending = slotPlan(items);
    const active = items.filter((i) => !i.draft && !i.onHold);
    const inReview = active.filter((i) => !i.waiting).length;
    const waiting = active
      .filter((i) => i.waiting)
      .sort(byCreated)
      .map((i) => prs.find((p) => p.number === i.number) as SnapshotPr);
    const owed = pending.wait.length + pending.back.length + pending.unlabel.length;
    if (!waiting.length && inReview < PR_SLOT_LIMIT && !owed) continue;
    out.push({ author, inReview, limit: PR_SLOT_LIMIT, waiting: waiting.map(prView), pending });
  }
  return out.sort(
    (a, b) => b.inReview - a.inReview || b.waiting.length - a.waiting.length || a.author.localeCompare(b.author),
  );
}

function outside(all: SnapshotPr[]): OutsideModel {
  const humans = all.filter((p) => !p.isBot);
  const theirs = humans.filter(isOutside);
  const hasLabel = (p: SnapshotPr, l: string) => p.labels.some((x) => x.toLowerCase() === l);
  const shown = visible(theirs.filter((p) => hasLabel(p, DESCRIPTION_LABEL)));
  const since = (p: SnapshotPr) =>
    p.awaitingApproval
      .map((r) => r.createdAt)
      .filter((t): t is string => !!t)
      .sort()[0] ?? null;
  return {
    // Any PR, not only outside ones: whoever's run waits, a maintainer must
    // approve it. Hidden PRs (on hold, waiting for a slot) wait anyway.
    awaitingApproval: humans
      .filter((p) => p.awaitingApproval.length && !p.state.hidden)
      .map((p) => ({ pr: prView(p), runs: p.awaitingApproval, since: since(p) }))
      .sort((a, b) => (a.since ?? '').localeCompare(b.since ?? '')),
    needsDescription: shown.map(prView),
    // The label is the workflow's word; the rules only say what it is about,
    // and find nothing once the author has fixed it, until the label goes.
    descriptionMissing: Object.fromEntries(
      shown
        .filter((p) => !p.isDraft && p.body != null)
        .map((p) => [p.number, descriptionProblems(p.body, askedForSteps(p.createdAt)).map((x) => x.part)]),
    ),
    waitingForSlot: theirs.filter((p) => hasLabel(p, PR_SLOT_LABEL)).length,
    slots: slots(theirs),
    inReview: theirs.filter((p) => !p.state.hidden).length,
  };
}

export function buildShared(id: SharedWidgetId, snap: Snapshot): WidgetModel {
  const prs = visible(snap.prs).filter((p) => !p.state.hidden);
  const base = { computedAt: snap.computedAt };
  switch (id) {
    case 'decisions':
      return { id, ...base, ...decisions(prs) };
    case 'mergequeue':
      return { id, ...base, ...buildMergeQueue(prs, snap.queueRuns, prView) };
    case 'queue':
      // The queued PRs have their own card (mergequeue): the ready ones only, not those a founder holds.
      return {
        id,
        ...base,
        items: prs.filter((p) => isQueue(p) && !p.state.queue.state && p.founderReview !== 'waiting').map(prView),
      };
    case 'waiting':
      return { id, ...base, items: prs.filter(isWaiting).map(prView) };
    case 'review':
      return { id, ...base, items: prs.filter(isReview).map(prView) };
    case 'outside':
      return { id, ...base, ...outside(snap.prs) };
    case 'builds':
      return { id, ...base, ...buildBuilds(snap, new Date(snap.computedAt)) };
    case 'milestones':
      return { id, ...base, ...buildMilestones(snap, new Date(snap.computedAt)) };
    case 'epics':
      return { id, ...base, ...buildEpics(snap.board) };
    case 'crashes':
      return {
        id,
        ...base,
        ...buildCrashes(
          snap.crashes ?? [],
          new Date(snap.computedAt),
          snap.linkedIssues && new Map(snap.linkedIssues.map((i) => [i.number, i.labels])),
        ),
      };
    case 'tasks':
      return { id, ...base, tasks: buildTasks(snap) };
    case 'activity':
      return { id, ...base, ...buildActivity(snap) };
    case 'work':
      return { id, ...base, ...buildWork(snap) };
    case 'pulls':
      // Held ones too: the page lists every open PR.
      return {
        id,
        ...base,
        ...buildPulls(
          snap.prs.filter((p) => !p.isBot),
          linkedIssues(snap),
          prView,
          new Date(snap.computedAt),
        ),
      };
  }
}

/** `who`: their login, and the roles of their sign-in teams and logins (the maintainer's work, the hats). */
export function buildPerUser(id: PerUserWidgetId, who: { login: string } & WorkFor, snap: Snapshot): WidgetModel {
  if (id === 'board') return { id, computedAt: snap.computedAt, ...buildBoard(who.login, snap) };
  if (id === 'today') return { id, computedAt: snap.computedAt, ...buildToday(who.login, snap, who) };
  return buildMe(who.login, snap, who);
}

/** How many PRs to review a person's work suggests (Today, My queue, a person's page). */
export const NEXT_COUNT = 10;

/**
 * The board Status of the issues My queue suggests: what is left to pick up.
 * In progress is already picked up (Work in progress shows it), and Waiting
 * Review is with the QA, not the developer.
 */
const QUEUE_STATUS = 'Todo';

/** The issues on the board in My queue's status, epics left out: they are landmarks, on the Epics card. */
const queueable = (snap: Snapshot) => {
  const todo = new Set(snap.board.filter((b) => b.boardStatus === QUEUE_STATUS).map((b) => b.number));
  return snap.issues.filter((i) => !isEpic(i) && todo.has(i.number));
};

/** A Focus item's name: a milestone's or an epic's title, from the snapshot. */
export function focusNames(snap: Pick<Snapshot, 'milestones' | 'board'>) {
  return (item: FocusItem): string | undefined =>
    'milestone' in item
      ? snap.milestones.find((m) => m.number === item.milestone)?.title
      : 'epic' in item
        ? snap.board.find((b) => b.number === item.epic)?.title
        : undefined;
}

/** The Focus in force in `snap`: none once it ended; the oldest open milestone when it follows one. */
export function focusInForce(snap: Pick<Snapshot, 'priorities' | 'milestones' | 'computedAt'>) {
  const p = snap.priorities ?? NO_PRIORITIES;
  return { items: focusItems(p.focus, snap.milestones, snap.computedAt), only: !!p.focus?.only };
}

/**
 * The entries ordering `login`'s queue: the PRs to review first with reviews
 * first (the team's switch, or their review duty: `reviewWeekOf`), the Focus
 * in force, then their Areas (labels, then epics).
 * `areas`, `areaEpics`: others than theirs (the planners' preview).
 */
export function queueEntries(
  login: string,
  snap: Snapshot,
  areas?: readonly string[],
  areaEpics?: readonly number[],
): ProfileEntry[] {
  const p = snap.priorities ?? NO_PRIORITIES;
  return rankingEntries(
    focusInForce(snap),
    reviewWeekOf(login, snap)?.first ?? p.reviewsFirst,
    areas ?? areasOf(p, login),
    focusNames(snap),
    areaEpics ?? areaEpicsOf(p, login),
  );
}

const linkedIssues = (snap: Snapshot) =>
  new Map<number, LinkedIssue>(
    (snap.linkedIssues ?? snap.issues).map((i) => [
      i.number,
      {
        number: i.number,
        priority: i.priority ?? null,
        priorityRank: i.priorityRank ?? null,
        labels: i.labels,
        milestone: i.milestone ?? null,
        epic: i.epic ?? null,
      },
    ]),
  );

/**
 * Where a PR to review goes once planners name reviewers (src/domain/priorities.ts
 * `reviewRoute`), for `login`. Its days alone count from when it was opened, so a
 * new commit doesn't give it back to its reviewer of record.
 */
export function routeOf(login: string, p: SnapshotPr, snap: Snapshot) {
  return reviewRoute(
    login,
    p.author,
    p.createdAt ?? p.updatedAt,
    snap.priorities?.reviewers,
    new Date(snap.computedAt),
    cappedReviewers(snap),
  );
}

/**
 * `login`'s review week against their duty (src/domain/priorities.ts
 * `reviewWeek`): the PRs they reviewed since Monday 00:00 UTC. Null without a duty.
 */
export function reviewWeekOf(login: string, snap: Snapshot): ReviewWeek | null {
  const duty = snap.priorities?.reviewDuty?.[login.toLowerCase()];
  return duty ? reviewWeek(duty, weekDone(login, snap)) : null;
}

/** The PRs `login` reviewed this week (Snapshot `reviewWeeks`). */
export function weekDone(login: string, snap: Pick<Snapshot, 'reviewWeeks' | 'reviewsPosted' | 'computedAt'>) {
  return snap.reviewWeeks
    ? (snap.reviewWeeks[login.toLowerCase()] ?? 0)
    : reviewsThisWeek(login, snap.reviewsPosted ?? [], new Date(snap.computedAt));
}

/** The reviewers at their weekly cap ("up to", reached): a contributor's PR they hold goes to every reviewer. */
export function cappedReviewers(snap: Snapshot): ReadonlySet<string> {
  return new Set(Object.keys(snap.priorities?.reviewDuty ?? {}).filter((l) => reviewWeekOf(l, snap)?.left === 0));
}

/** The issues and PRs highlighted for `login` by name (not for everyone). */
export const namedFor = (login: string, snap: Pick<Snapshot, 'priorities'>) =>
  new Set((snap.priorities?.highlights ?? []).filter((h) => h.for.includes(login.toLowerCase())).map((h) => h.number));

/** What reviewers being named holds back from `login`'s PRs to review. */
export interface ReviewHold {
  /** Not a reviewer while some are named: how many PRs would have been suggested to them. */
  quiet: number;
  /** A reviewer's: the PRs waiting for another reviewer of record, until when. */
  held: { number: number; title: string; url: string; record: ReviewRecord }[];
}

/** The PRs ready for `login`'s review that the reviewers named keep from them, and why. */
export function reviewHold(login: string, snap: Snapshot): ReviewHold {
  const out: ReviewHold = { quiet: 0, held: [] };
  if (!Object.keys(snap.priorities?.reviewers ?? {}).length) return out;
  const me = login.toLowerCase();
  const reviewer = Object.hasOwn(snap.priorities?.reviewers ?? {}, me);
  const named = namedFor(me, snap);
  for (const p of reviewable(me, snap, undefined, false)) {
    const r = routeOf(me, p, snap);
    if (r.suggest || named.has(p.number)) continue;
    if (!reviewer) out.quiet++;
    else if (r.record) out.held.push({ number: p.number, title: p.title, url: p.url, record: r.record });
  }
  out.held.sort((a, b) => a.record.until.localeCompare(b.record.until) || a.number - b.number);
  return out;
}

/**
 * The PRs ready for a review by `login`: not theirs, not drafts, nobody on
 * them, no conflict, not reviewed since, not in `exclude`; once planners
 * name reviewers, only those routed to them (`routed`, routeOf).
 */
function reviewable(login: string, snap: Snapshot, exclude?: ReadonlySet<number>, routed = true): SnapshotPr[] {
  // A PR highlighted for them by name is theirs to review, whomever the routing would give it; so is
  // one they claimed (#101, PR 11a): nobody else is offered it.
  const named = namedFor(login, snap);
  const now = new Date(snap.computedAt);
  const theirs = (p: SnapshotPr) => !!login && !!p.reviewClaim && claimedBy(p.reviewClaim, login);
  const mineSince = (p: SnapshotPr) =>
    (snap.reviewsPosted ?? []).some(
      (r) => r.pr === p.number && r.author.toLowerCase() === login && r.at >= p.updatedAt,
    );
  return visible(snap.prs).filter(
    (p) =>
      !p.state.hidden &&
      !p.isDraft &&
      isReview(p) &&
      p.author?.toLowerCase() !== login &&
      !(p.reviewing ?? []).length &&
      p.mergeable !== 'CONFLICTING' &&
      !mineSince(p) &&
      // Claimed by another reviewer, or a re-review held for its previous one (#101, PR 11a):
      // never offered, as review-claim.ps1 -Claim would refuse it. Not for the planners' preview
      // (no login): it has no reviewer to refuse.
      !(login && p.reviewClaim && claimRefusal(p.reviewClaim, login, now)) &&
      !exclude?.has(p.number) &&
      (!routed || named.has(p.number) || theirs(p) || routeOf(login, p, snap).suggest),
  );
}

/**
 * What ranks a PR in queue order: the Priority and labels it takes from the
 * issues it closes or refers to (Today shares it). `review`: it is ready for the person's
 * review, so it matches the "PR review" entry.
 */
export function prRankInputOf(
  snap: Snapshot,
  review = false,
  linked = linkedIssues(snap),
  lit: ReadonlyMap<number, Highlight> = NO_HIGHLIGHTS,
): (p: SnapshotPr) => RankInput {
  return (p) => {
    const input = prRankInput({ ...p, createdAt: p.createdAt ?? null }, linked, review);
    const highlight = highlightOf(lit, p.number);
    return highlight ? { ...input, highlight } : input;
  };
}

/** No highlight: the order as before. */
const NO_HIGHLIGHTS: ReadonlyMap<number, Highlight> = new Map();

/** An issue's milestone and epic, as a Focus item can match them. */
export const issuePlace = (i: Pick<SnapshotIssue, 'milestone' | 'epic'> | undefined) => ({
  milestones: typeof i?.milestone === 'number' ? [i.milestone] : [],
  epics: typeof i?.epic === 'number' ? [i.epic] : [],
});

const issueInput = (i: SnapshotIssue, lit: ReadonlyMap<number, Highlight> = NO_HIGHLIGHTS): RankInput => {
  const highlight = highlightOf(lit, i.number);
  return {
    priority: i.priority ?? null,
    priorityRank: i.priorityRank ?? null,
    labels: i.labels,
    ...issuePlace(i),
    since: i.createdAt ?? i.updatedAt,
    ...(highlight ? { highlight } : {}),
  };
};

/**
 * PRs ready for a review in queue order for `entries`, each with what placed
 * it; the limits' leftovers counted. `lit`: the highlights that lift them.
 */
export function rankPrs(
  prs: SnapshotPr[],
  snap: Snapshot,
  entries: ProfileEntry[],
  linked = linkedIssues(snap),
  lit: ReadonlyMap<number, Highlight> = NO_HIGHLIGHTS,
) {
  return sortRanked(prs, prRankInputOf(snap, true, linked, lit), entries);
}

/** Issues in queue order for `entries`, each with what placed it; the limits' leftovers counted. */
export function rankIssues(
  items: SnapshotIssue[],
  entries: ProfileEntry[],
  claimed = new Set<number>(),
  lit: ReadonlyMap<number, Highlight> = NO_HIGHLIGHTS,
) {
  // By number first: the sort is stable, so equal keys keep one order between recomputes.
  return sortRanked(
    [...items].sort((a, b) => a.number - b.number),
    (i) => issueInput(i, lit),
    entries,
    (i) => claimed.has(i.number),
  );
}

/**
 * One list of PRs to review (the first `prCount` of `prs` in queue order)
 * and issues, in queue order for `entries`, with how many the limits left
 * out: the issues, and the PRs that would have had a place without them.
 */
function upNext(
  prs: SnapshotPr[],
  issues: SnapshotIssue[],
  snap: Snapshot,
  entries: ProfileEntry[],
  prCount: number,
  claimed = new Set<number>(),
): { up: UpItem[]; limited: number } {
  const linked = linkedIssues(snap);
  // Nobody's own list: the highlights for everyone lift it.
  const lit = highlightsForAll(snap.priorities);
  const rankedPrs = rankPrs(prs, snap, entries, linked, lit);
  const rankedIssues = rankIssues(issues, entries, claimed, lit);
  type Row = { kind: 'pr'; pr: SnapshotPr } | { kind: 'issue'; issue: SnapshotIssue };
  const rows: Row[] = [
    ...rankedPrs.items.slice(0, prCount).map(({ item }) => ({ kind: 'pr' as const, pr: item })),
    ...rankedIssues.items.map(({ item }) => ({ kind: 'issue' as const, issue: item })),
  ];
  const toReview = prRankInputOf(snap, true, linked, lit);
  const merged = sortRanked(
    rows,
    (r) => (r.kind === 'pr' ? toReview(r.pr) : issueInput(r.issue, lit)),
    entries,
    (r) => r.kind === 'issue' && claimed.has(r.issue.number),
  );
  return {
    up: merged.items.map(
      ({ item, why }): UpItem =>
        item.kind === 'pr' ? { kind: 'pr', pr: prView(item.pr), why } : { kind: 'issue', issue: item.issue, why },
    ),
    limited: rankedIssues.limited + Math.min(prs.length, prCount) - Math.min(rankedPrs.items.length, prCount),
  };
}

/** What orders `login`'s queue, as My queue, Today and the Control room name it. */
export function focusView(login: string, snap: Snapshot): QueueFocus {
  const { items } = focusInForce(snap);
  const names = focusNames(snap);
  const team = items.map((i) => entryName({ ...i, hard: false, name: names(i) })).join(', ');
  const p = snap.priorities ?? NO_PRIORITIES;
  return { team: team || null, areas: areasOf(p, login).length > 0 || areaEpicsOf(p, login).length > 0 };
}

/**
 * How many rows the planners' preview shows: room for nine issues after the
 * PRs, so it still shows how an edit orders the issues when PR review is first.
 */
export const PREVIEW_COUNT = NEXT_COUNT + 9;

/**
 * The order `entries` gives, for the Team page: the PRs ready for a
 * review (anyone's, as many as My queue suggests) and the board's Todo
 * issues, in one list as My queue shows them, with how many the limits leave
 * out.
 */
export function previewQueue(snap: Snapshot, entries: ProfileEntry[]) {
  // Anyone's PRs: not routed, or named reviewers would empty the preview of PRs.
  const { up, limited } = upNext(reviewable('', snap, undefined, false), queueable(snap), snap, entries, NEXT_COUNT);
  return { up: up.slice(0, PREVIEW_COUNT), limited };
}

/**
 * For `login` (lower case): the PRs to review next, in queue order, within
 * the limits, and the ones the limits took a place from: those that would
 * have been suggested without them. Today and a person's page share it.
 * `exclude`: PRs that are theirs to review elsewhere (a re-review) or wait
 * on their author: they take no place. A review duty of "up to" N a week
 * keeps what is left of N (`reviewWeekOf`), none at the cap; a PR the
 * planners highlight for them by name still shows, and takes no place.
 */
export function nextReviews(
  login: string,
  snap: Snapshot,
  entries = queueEntries(login, snap),
  exclude?: ReadonlySet<number>,
) {
  const all = reviewable(login, snap, exclude);
  const linked = linkedIssues(snap);
  const lit = highlightsFor(login, snap.priorities);
  const left = reviewWeekOf(login, snap)?.left ?? null;
  const named = left === null ? new Set<number>() : namedFor(login, snap);
  let room = left ?? NEXT_COUNT;
  const claimed = (p: SnapshotPr) => !!p.reviewClaim && claimedBy(p.reviewClaim, login);
  const mine = new Set(all.filter(claimed).map((p) => p.number));
  const fits = (n: number) => {
    // Named for them, or claimed by them: theirs whatever the week's cap.
    if (named.has(n) || mine.has(n)) return true;
    if (room <= 0) return false;
    room--;
    return true;
  };
  // The reviews they claimed come first, the planners' order kept for the rest (the owner's choice).
  const firstClaimed = <T extends { item: SnapshotPr }>(list: T[]) => [
    ...list.filter(({ item }) => mine.has(item.number)),
    ...list.filter(({ item }) => !mine.has(item.number)),
  ];
  const items = firstClaimed(rankPrs(all, snap, entries, linked, lit).items)
    .slice(0, NEXT_COUNT)
    .filter(({ item }) => fits(item.number));
  const kept = new Set(items.map(({ item }) => item.number));
  // The same order with every limit made a priority: a superset, in the same keys.
  // Past the weekly cap, none: the cap leaves them out, not the limits.
  const soft = entries.map((e) => ({ ...e, hard: false }));
  const leftOut = firstClaimed(rankPrs(all, snap, soft, linked, lit).items)
    .slice(0, NEXT_COUNT)
    .flatMap(({ item }) => (kept.has(item.number) || named.has(item.number) ? [] : [item]))
    .slice(0, left === null ? NEXT_COUNT : room);
  return { items, leftOut };
}

/** For `login` (lower case): the PRs to review next, in queue order, within the limits. */
export function nextToReview(login: string, snap: Snapshot, entries = queueEntries(login, snap)) {
  return nextReviews(login, snap, entries).items;
}

/** My queue, from the person's work: the counts and the first items of Act now and Up next. */
export function buildMe(login: string, snap: Snapshot, who: WorkFor = {}): WidgetModel {
  return { id: 'me', computedAt: snap.computedAt, ...meOf(buildMyWork(login, snap, who)) };
}

/** My queue from a person's work already built. */
export function meOf(work: MyWork): MeModel {
  const first = (stage: Stage) => work.items.filter((i) => i.stage === stage);
  return {
    login: work.login,
    focus: work.focus,
    counts: work.counts,
    top: [...first('act'), ...first('next')].slice(0, ME_TOP),
    limited: work.items.filter((i) => i.limited).length,
  };
}

/** Every open PR, bots left out: the visible ones in panel order, then the hidden ones. */
export function allPrs(snap: Snapshot): PrView[] {
  const humans = snap.prs.filter((p) => !p.isBot);
  return [...visible(humans), ...humans.filter((p) => p.state.hidden)].map(prView);
}

/** A QA's report on an issue, as Today reads it. */
export interface SnapshotQaReport {
  number: number;
  verdict: 'pass' | 'fail';
  /** The tester. */
  login: string;
  /** When it was posted from the Hub. */
  at: string;
  /** Its comment on GitHub. */
  url: string | null;
  /** When the Hub moved the board after it (a Fail's Todo): a later move is someone's. */
  movedAt: string | null;
}

/** An issue's latest standing Pass from the Hub, and what a planner made of it (#183). */
export interface SnapshotClosing {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  /** Its board Status; null off the board. */
  status: string | null;
  epic: boolean;
  /** The tester. */
  qa: string;
  /** The Pass's run (qa_runs), and its report's comment write: what an Accept closes after. */
  run: number;
  reportWrite: number;
  /** Its comment's write done: what the App's close follows. One read back from GitHub alone needs a planner's note first. */
  reportPosted: boolean;
  reportedAt: string;
  reportUrl: string | null;
  build: string;
  environment: string;
  /** The merged PRs that close or refer to it, and whether an open one still does. */
  merged: number[];
  openPr: boolean;
  /** The planners' word: null while it waits. */
  closing: 'accepted' | 'retest' | 'back' | null;
  closingBy: string | null;
  closingAt: string | null;
  /** The write the word queued: the close or Done, or the reason's comment. */
  closingWrite: number | null;
  /** An Accept or a Back to dev GitHub didn't take (cancelled, skipped or failed), with why: it waits again. */
  closingFailed: string | null;
}

/** An agent's draft waiting, as Today reads it. */
export interface SnapshotDraft {
  login: string;
  number: number;
  kind: DraftKind;
  at: string;
  title: string;
  url: string;
}
