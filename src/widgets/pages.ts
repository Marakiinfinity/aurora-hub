// The Hub's pages for a person, an epic and a milestone (/person/<login>,
// /epic/<n>, /milestone/<n>): pure functions of the latest snapshot and the
// few rows it doesn't hold (closed issues, someone's merges), which the
// routes in src/http/pages.ts read. Each gathers what the cards scatter: a
// person's work as their own Today has it (./my-work.ts), their epics and
// agents; an epic's or a milestone's issues by board column, with the PR
// that closes or refers to each.

import type { DraftView } from '../domain/drafts.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { type Age, LANES, type LaneId, placeOf } from '../domain/pipeline.js';
import { isEpic } from './epics.js';
import type { LiveAgent } from './live-agents.js';
import { type PrView, prView, type Snapshot, type SnapshotPr } from './model.js';
import { buildMyWork, type MyWork } from './my-work.js';
import { BOARD_STATUSES, isOverdue } from './phase2.js';
import { buildWork, type WorkPerson } from './work.js';

/** An issue as the database holds it: what the epic and milestone routes read. */
export interface PageIssueRow {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  assignees: string[];
  labels: string[];
  boardStatus: string | null;
  issueType: string | null;
  subTotal: number | null;
  subDone: number | null;
  updatedAt: string;
  closedAt: string | null;
}

/** An open PR with where it stands in the pipeline (the pipeline's lanes). */
export interface PlacedPr {
  pr: PrView;
  lane: LaneId;
  laneLabel: string;
  since: string | null;
  age: Age;
  why: string;
  /** On hold or waiting for a slot: out of the pipeline. */
  onHold: boolean;
}

export interface PageIssue {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  status: string | null;
  type: string | null;
  assignees: string[];
  labels: string[];
  updatedAt: string;
  closedAt: string | null;
  /** An epic's sub-issues. */
  sub: { total: number; done: number } | null;
  /** The open PR that closes it or refers to it (`Refs #n`). */
  pr: PlacedPr | null;
}

/** Issues under one board column, in the board's order. */
export interface IssueGroup {
  status: string;
  items: PageIssue[];
}

export interface PersonModel {
  login: string;
  /**
   * Their work as their own Today has it (./my-work.ts), from what the
   * reader may see: the same items in the same stages.
   */
  myWork: MyWork;
  /** Epics assigned to them: landmarks, not work. */
  epics: PageIssue[];
  /** Their agent tasks and sessions, when they run a reporter. */
  work: WorkPerson | null;
  /** Their latest merged PRs. */
  merged: { number: number; title: string; url: string; at: string }[];
  /**
   * When they last did something themselves, as far as the Hub sees it: a
   * commit to an open PR of theirs, a review comment, a report from their
   * reporter. Not a PR's update time: CI, bots and others move that.
   */
  lastActive: string | null;
}

/** One issue in full, for its side panel (`GET /api/issues/:number`). */
export interface IssueDetail {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  /** GitHub's close reason: completed, not_planned, duplicate. */
  stateReason: string | null;
  author: string | null;
  status: string | null;
  type: string | null;
  priority: string | null;
  labels: string[];
  /** On GitHub, or their claim (src/domain/contribute.ts). */
  assignees: string[];
  /** Taken by a claim in the Hub, not assigned on GitHub. */
  claimedBy: string | null;
  /** The board's QA field, when the reader sees QA work. */
  qa: string | null;
  milestone: { number: number; title: string } | null;
  epic: { number: number; title: string; url: string } | null;
  /** An epic's sub-issues: all, and the closed ones. */
  sub: { total: number; done: number } | null;
  createdAt: string | null;
  updatedAt: string;
  closedAt: string | null;
  /** The open PRs that close it, each where it stands, the furthest along first. */
  prs: PlacedPr[];
  /** The merged ones the reader sees, latest first. */
  merged: { number: number; title: string; url: string; at: string }[];
  /** What the reader may write on it from the Hub (src/http/issue-writes.ts): null when the Hub writes nothing on issues. */
  github?: IssueActions | null;
  /** A planner's QA picker (docs/writes.md, "A planner's QA"); null when they may not name one here. */
  qaPick?: QaPick | null;
  /**
   * Nobody holds it and the reader may claim it (src/http/take.ts): the panel's Claim and Start
   * on my PC. False for a token's read, and for one theirs already.
   */
  claimable?: boolean;
  /** The Claude sessions on it now, per PC (./live-agents.ts): open issues only. */
  agents: LiveAgent[];
}

/** Naming an issue's QA from the Hub: the board's QA field's options, and the pick still on its way to GitHub. */
export interface QaPick {
  /** The QA field's options, one per QA named as their login. */
  options: string[];
  /** The QA a pick waiting for GitHub names (null: none); undefined when none waits. */
  pending?: string | null;
}

/** What someone may write on an issue from the Hub; `needs` says why they can't when the Hub could. */
export interface IssueActions {
  comment: boolean;
  close: boolean;
  reopen: boolean;
  /** `grant`: they haven't let the Hub comment as them (Settings). */
  needs: 'grant' | null;
  /** Why it can't be closed from the Hub, for a planner or a maintainer: an epic, an open PR naming it. */
  noClose: string | null;
  /** Their agent's draft waiting on it (#101, PR 10): a comment, a close or a reopen, for them to post or discard. */
  draft: DraftView | null;
}

export function buildIssueDetail(
  i: Omit<IssueDetail, 'prs' | 'merged' | 'epic' | 'milestone' | 'sub' | 'agents'> & {
    parentNumber: number | null;
    milestoneNumber: number | null;
    subTotal: number | null;
    subDone: number | null;
  },
  snap: Snapshot,
  merged: IssueDetail['merged'],
  milestoneTitle: string | null,
  now: Date,
): IssueDetail {
  const order = LANES.map((l) => l.id);
  const prs = snap.prs
    .filter((p) => !p.isBot && linkedIssues(p).includes(i.number))
    .map((p) => placed(p, now))
    .sort((a, b) => Number(a.onHold) - Number(b.onHold) || order.indexOf(b.lane) - order.indexOf(a.lane));
  const parent = i.parentNumber != null ? snap.board.find((b) => b.number === i.parentNumber) : undefined;
  const { parentNumber: _, milestoneNumber, subTotal, subDone, ...rest } = i;
  return {
    ...rest,
    milestone:
      milestoneNumber != null ? { number: milestoneNumber, title: milestoneTitle ?? `#${milestoneNumber}` } : null,
    epic: parent && isEpic(parent) ? { number: parent.number, title: parent.title, url: parent.url } : null,
    sub: subTotal ? { total: subTotal, done: subDone ?? 0 } : null,
    prs,
    merged: [...merged].sort((a, b) => b.at.localeCompare(a.at)),
    agents: rest.state === 'open' ? (snap.issueAgents?.[rest.number] ?? []) : [],
  };
}

export interface EpicPageModel {
  epic: PageIssue;
  /** Open sub-issues by board column. */
  open: IssueGroup[];
  /** Closed ones, latest first. */
  closed: PageIssue[];
  /** Who has its open sub-issues. */
  people: { login: string; open: number }[];
  /** Its open sub-issues the reader may claim here (src/access/access.ts `epicOpenIn`). */
  claimable: number[];
}

export interface MilestonePageModel {
  milestone: {
    number: number;
    title: string;
    url: string;
    state: 'open' | 'closed';
    dueOn: string | null;
    overdue: boolean;
    open: number;
    closed: number;
  };
  open: IssueGroup[];
  closed: PageIssue[];
  /** Epics with issues in it. */
  epics: PageIssue[];
  people: { login: string; open: number }[];
}

/** Closed issues listed at most; the counts say how many there are. */
export const CLOSED_LIMIT = 20;
const NOT_ON_BOARD = 'Not on the board';

const laneLabel = (id: LaneId) => LANES.find((l) => l.id === id)?.label ?? id;
const same = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

export function placed(p: SnapshotPr, now: Date): PlacedPr {
  const place = placeOf(p, now);
  return { pr: prView(p), ...place, laneLabel: laneLabel(place.lane), onHold: p.state.hidden };
}

/** The open PR (not a bot's) that closes or refers to each issue: the furthest along if several do. */
function closers(snap: Snapshot, now: Date): Map<number, PlacedPr> {
  const order = LANES.map((l) => l.id);
  const out = new Map<number, PlacedPr>();
  for (const p of snap.prs.filter((x) => !x.isBot))
    for (const n of linkedIssues(p)) {
      const here = placed(p, now);
      const there = out.get(n);
      // An active PR before one on hold, then the furthest along.
      const ahead =
        !there ||
        Number(there.onHold) - Number(here.onHold) > 0 ||
        (here.onHold === there.onHold && order.indexOf(here.lane) > order.indexOf(there.lane));
      if (ahead) out.set(n, here);
    }
  return out;
}

function issueView(i: PageIssueRow, prs: Map<number, PlacedPr>): PageIssue {
  return {
    number: i.number,
    title: i.title,
    url: i.url,
    state: i.state,
    status: i.boardStatus,
    type: i.issueType,
    assignees: i.assignees,
    labels: i.labels,
    updatedAt: i.updatedAt,
    closedAt: i.closedAt,
    sub: i.subTotal ? { total: i.subTotal, done: i.subDone ?? 0 } : null,
    pr: i.state === 'open' ? (prs.get(i.number) ?? null) : null,
  };
}

/** By board column, in the board's order; then unknown columns, then none. */
export function byStatus(items: PageIssue[]): IssueGroup[] {
  const groups = new Map<string, PageIssue[]>();
  for (const i of items) {
    const key = i.status ?? NOT_ON_BOARD;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  }
  const rank = (s: string) => {
    const k = BOARD_STATUSES.indexOf(s);
    return k >= 0 ? k : s === NOT_ON_BOARD ? 1000 : 500;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([status, list]) => ({ status, items: list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) }));
}

function people(items: PageIssue[]): { login: string; open: number }[] {
  const n = new Map<string, number>();
  for (const i of items) for (const a of i.assignees) n.set(a, (n.get(a) ?? 0) + 1);
  return [...n.entries()]
    .map(([login, open]) => ({ login, open }))
    .sort((a, b) => b.open - a.open || a.login.localeCompare(b.login));
}

const closedFirst = (a: PageIssue, b: PageIssue) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '');

/** `roles`: theirs, as they last signed in (none when they never did). */
export function buildPerson(
  login: string,
  snap: Snapshot,
  merged: { number: number; title: string; url: string; at: string }[],
  now: Date,
  roles: string[] = [],
): PersonModel {
  const humans = snap.prs.filter((p) => !p.isBot);
  const prsByIssue = closers(snap, now);
  const epics = snap.board
    .filter((i) => isEpic(i) && i.assignees.some((a) => same(a, login)))
    .map((i) =>
      issueView(
        {
          ...i,
          state: 'open',
          boardStatus: i.boardStatus,
          issueType: i.issueType ?? null,
          subTotal: i.subTotal ?? null,
          subDone: i.subDone ?? null,
          updatedAt: i.updatedAt ?? i.createdAt ?? snap.computedAt,
          closedAt: null,
        },
        prsByIssue,
      ),
    );
  const work = buildWork(snap).people.find((p) => same(p.login, login)) ?? null;
  const theirOwn = [
    ...humans.filter((p) => same(p.author, login)).map((p) => p.state.lastAuthoredCommitAt),
    ...(snap.reviewsPosted ?? []).filter((r) => same(r.author, login)).map((r) => r.at),
    ...(work?.machines.map((m) => m.reportedAt) ?? []),
  ]
    .filter((t): t is string => !!t)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  // Their login as GitHub writes it, from wherever it shows.
  const named =
    humans.find((p) => same(p.author, login))?.author ??
    snap.board.flatMap((i) => i.assignees).find((a) => same(a, login));
  const shown = work?.login ?? named ?? login;
  return {
    login: shown,
    // Read by anyone: their collisions stay theirs.
    myWork: buildMyWork(shown, snap, { roles, others: true }),
    epics,
    work,
    merged,
    lastActive: theirOwn.at(-1) ?? null,
  };
}

/** `claimable`: the open issues the reader may claim from the page (src/access/access.ts `epicOpenIn`). */
export function buildEpic(
  epic: PageIssueRow,
  subs: PageIssueRow[],
  snap: Snapshot,
  now: Date,
  claimable: ReadonlySet<number> = new Set(),
): EpicPageModel {
  const prs = closers(snap, now);
  const items = subs.map((i) => issueView(i, prs));
  const open = items.filter((i) => i.state === 'open');
  return {
    epic: issueView(epic, prs),
    open: byStatus(open),
    closed: items
      .filter((i) => i.state === 'closed')
      .sort(closedFirst)
      .slice(0, CLOSED_LIMIT),
    people: people(open),
    claimable: open.filter((i) => claimable.has(i.number)).map((i) => i.number),
  };
}

export function buildMilestone(
  m: {
    number: number;
    title: string;
    url: string;
    state: 'open' | 'closed';
    dueOn: string | null;
    openIssues: number;
    closedIssues: number;
  },
  issues: PageIssueRow[],
  snap: Snapshot,
  now: Date,
): MilestonePageModel {
  const prs = closers(snap, now);
  const items = issues.map((i) => issueView(i, prs));
  const work = items.filter((i) => !isEpic({ issueType: i.type }));
  const open = work.filter((i) => i.state === 'open');
  return {
    milestone: {
      number: m.number,
      title: m.title,
      url: m.url,
      state: m.state,
      dueOn: m.dueOn,
      overdue: isOverdue(m, now),
      open: m.openIssues,
      closed: m.closedIssues,
    },
    open: byStatus(open),
    closed: work
      .filter((i) => i.state === 'closed')
      .sort(closedFirst)
      .slice(0, CLOSED_LIMIT),
    epics: items.filter((i) => isEpic({ issueType: i.type })),
    people: people(open),
  };
}

/**
 * Someone's work as a reader who is neither a planner nor them sees it: the
 * priority system is the planners' alone (the owner's decision), so their
 * areas, the entry that placed each item and that Focus only parked it are
 * left out. The board's Priority stays (GitHub's own field), and so does the
 * Focus everyone's Today names.
 */
export function withoutPriorities(work: MyWork): MyWork {
  return {
    ...work,
    focus: { team: work.focus.team, areas: false },
    items: work.items.map((i) => ({
      ...i,
      rank: i.rank ? { priority: i.rank.priority, label: null, review: false } : null,
      limited: false,
    })),
  };
}
