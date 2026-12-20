// Work in progress: who is working on what. Three sources:
// - the team's open PRs, by author (outside contributors have their own
//   widget; PRs on hold or waiting for a slot are left out);
// - the board: issues with Status "In progress", by assignee (the agent rules
//   assign the issue to their human and set that Status when they take it);
// - the reporters some team members run on their PCs (opt-in): each Aurora
//   worktree there is a task, with its branch, last commit and last change.
// A task's PR is the open PR from its branch by the same person; its issues
// are those the PR closes or refers to. Epics are landmarks, not work: they have their own
// card (./epics.ts), and are never "in progress" or stale here. Pure: the
// browser only draws the result.

import type { AgentSession, WaitingFor } from '../db/schema.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { isEpic } from './epics.js';
import { isOutside, type MergedPr, type PrView, prView, type SnapshotPr } from './model.js';
import type { SnapshotBoardIssue } from './phase2.js';

/** A task changed within this is "active now". */
export const ACTIVE_MS = 15 * 60_000;
/** A reporter that hasn't reported for this long (it reports every minute) is "offline". */
export const OFFLINE_MS = 20 * 60_000;
/** A person's most recent tasks the card shows; the rest fold. */
export const TASKS_SHOWN = 5;
/** Their most recent PRs and issues after the tasks: twice as many for someone with no reporter, who has no tasks. */
export const GITHUB_SHOWN = 5;
export const GITHUB_SHOWN_NO_REPORTER = 10;
/** Commits on no remote this long after the last one are work at risk: the PC is all that holds them. */
export const UNPUSHED_RISK_MS = 2 * 3600_000;
/** Files left uncommitted this long are work at risk. */
export const UNCOMMITTED_RISK_MS = 24 * 3600_000;

/** Claude Code's hook on a PC, as its reporter tells it. */
export type HookState = 'on' | 'partial' | 'off';
/** A task's branch on the remote: set, deleted there (as after a merge), never pushed. */
export type Upstream = 'set' | 'gone' | 'none';

/** Work that only one PC holds, or that waits too long to be committed. */
export type TaskRisk =
  | { kind: 'unpushed'; commits: number; since: string | null }
  | { kind: 'uncommitted'; files: number; since: string | null };

/**
 * A session as the snapshot holds it: never its Remote Control id, its owner's
 * alone (src/work/links.ts); `never`, so a path that would carry it fails to compile.
 */
export type SnapshotSession = Omit<AgentSession, 'remote'> & { remote?: never };

export interface SnapshotAgentRow {
  login: string;
  machine: string;
  reportedAt: string;
  /** Claude Code sessions in the main checkout. */
  sessions?: SnapshotSession[];
  /** Claude Code's hook on that PC; null or absent from a script before version 10. */
  hook?: HookState | null;
  /** The agent rule files main changed since the main checkout left it. */
  rulesBehind?: string[] | null;
  task: {
    name: string;
    branch: string | null;
    lastCommitAt: string | null;
    lastCommit: string | null;
    lastChangeAt: string | null;
    agentAt: string | null;
    changedFiles: number | null;
    ahead: number | null;
    firstSeenAt: string;
    sessions?: SnapshotSession[];
    head?: string | null;
    parents?: string[];
    upstream?: Upstream | null;
    unpushed?: number | null;
    rulesBehind?: string[] | null;
  } | null;
}

/** A `## Review` comment, the latest per PR and author: a review that was posted. */
export interface ReviewPosted {
  pr: number;
  author: string;
  at: string;
  /**
   * That latest comment asks for changes (`## Maintainer review` or
   * `## Changes requested`, prs.ps1's headings): the next move is the
   * author's, then a re-review. Absent from rows built before it: false.
   */
  askedChanges?: boolean;
  /**
   * Posted by the PR's own author (the agents' workflow posts a `## Review`
   * on its own PR): not a review of someone else's, so a review duty doesn't
   * count it (src/domain/priorities.ts `weekCounts`). Absent: false.
   */
  own?: boolean;
}

export interface WorkSnapshot {
  computedAt: string;
  prs: SnapshotPr[];
  board: SnapshotBoardIssue[];
  agents: SnapshotAgentRow[];
  staleDays: number;
  reviewsPosted?: ReviewPosted[];
  mergedRecent?: MergedPr[];
}

/** What a session or a task is reviewing, and whether that person's review is on GitHub since. */
export interface Reviewing {
  number: number;
  title: string;
  url: string;
  /** Their `## Review` comment, posted after the work started; null until then. */
  postedAt: string | null;
}

/** A session as the card shows it. */
export interface WorkSession extends AgentSession {
  reviewing: Reviewing | null;
}

export interface WorkIssue {
  number: number;
  title: string;
  url: string;
  updatedAt: string | null;
  /** No PR and no update for `staleDays`. */
  stale: boolean;
  pr: { number: number; url: string } | null;
  /** The epic it belongs to: where it sits in the plan. */
  epic: { number: number; title: string; url: string } | null;
}

export interface WorkTask {
  name: string;
  branch: string | null;
  machine: string;
  startedAt: string;
  /** Newest of the last commit, the last file change and the last agent event. */
  lastActivityAt: string | null;
  agentAt: string | null;
  lastCommit: string | null;
  lastCommitAt: string | null;
  changedFiles: number | null;
  ahead: number | null;
  /** Its Claude Code sessions, waiting first. */
  sessions: WorkSession[];
  /** Someone else's PR this worktree holds: a review checkout. */
  review: (PrView & { postedAt: string | null }) | null;
  /** When its reporter last reported: older than `offlineMs` means the PC is off or the reporter stopped. */
  reportedAt: string;
  pr: PrView | null;
  /** Issues its PR closes or refers to (`Refs #n`). */
  issues: WorkIssue[];
  /** Its branch on the remote; null from a reporter that doesn't tell (the script). */
  upstream: Upstream | null;
  /** Commits on no remote-tracking branch at all; null when unknown or its remote branch is gone. */
  unpushed: number | null;
  /** The agent rule files main changed since it left main: merge main. Null when unknown. */
  rulesBehind: string[] | null;
  /** Work at risk on it (./work.ts taskRisks). */
  risks: TaskRisk[];
}

/** A PC that reports, with what its reporter tells of its setup (null: not told). */
export interface WorkMachine {
  machine: string;
  reportedAt: string;
  hook: HookState | null;
  /** The agent rule files main changed since the main checkout left it. */
  rulesBehind: string[] | null;
}

/** One of a person's open PRs or In progress issues, in one list newest first. */
export type WorkGithubItem = { kind: 'pr'; pr: PrView } | { kind: 'issue'; issue: WorkIssue };

export interface WorkPerson {
  login: string;
  tasks: WorkTask[];
  /** Their open PRs that none of their tasks shows, newest first. */
  prs: PrView[];
  /** In progress issues assigned to them that none of their tasks' PRs closes or refers to. */
  issues: WorkIssue[];
  /** Their reporters, one per PC; none when they don't run one. */
  machines: WorkMachine[];
  /** Claude Code sessions in their main checkout, by PC (not in a task's worktree). */
  mainSessions: { machine: string; reportedAt: string; sessions: WorkSession[] }[];
  /** `prs` and `issues` together, the latest update first. */
  github: WorkGithubItem[];
  /** How many of their tasks and of `github` the card shows before it folds the rest. */
  shown: { tasks: number; github: number };
}

/** A Claude session blocked on its human, for the "Needs you" strip and the push notifications. */
export interface WaitingSession {
  login: string;
  machine: string;
  /** Its task (worktree name), or null in the main checkout. */
  task: string | null;
  id: string;
  /** Waiting since: its last event. */
  since: string | null;
  /** Its reporter's last report: an offline reporter's sessions aren't current. */
  reportedAt: string;
  /** A tool use to approve, a question or a reply; null from a reporter that doesn't tell. */
  waitingFor: WaitingFor | null;
  /** The PR it last ran `gh pr` on, to tell one session from another. */
  pr: number | null;
  startedAt: string | null;
}

/** Every session waiting for its human, the longest waiting first. */
export function waitingSessions(agents: SnapshotAgentRow[]): WaitingSession[] {
  const out: WaitingSession[] = [];
  const seen = new Set<string>();
  for (const row of agents) {
    const add = (sessions: AgentSession[] | undefined, task: string | null) => {
      for (const x of sessions ?? []) {
        const key = `${row.login}/${row.machine}/${x.id}`;
        if (x.state !== 'waiting' || seen.has(key)) continue;
        seen.add(key);
        out.push({
          login: row.login,
          machine: row.machine,
          task,
          id: x.id,
          since: x.lastAt,
          reportedAt: row.reportedAt,
          waitingFor: x.waitingFor ?? null,
          pr: x.pr ?? null,
          startedAt: x.startedAt,
        });
      }
    };
    add(row.sessions, null);
    if (row.task) add(row.task.sessions, row.task.name);
  }
  return out.sort((a, b) => (a.since ?? '').localeCompare(b.since ?? ''));
}

export interface WorkModel {
  /** Claude sessions waiting for their human, across the team. */
  waiting: WaitingSession[];
  people: WorkPerson[];
  /** In progress with nobody assigned: for a board cleanup. */
  unassigned: { total: number; stale: number; oldest: WorkIssue[] };
  activeMs: number;
  offlineMs: number;
  staleDays: number;
}

const STATE_ORDER = { waiting: 0, working: 1, idle: 2 } as const;
/** Waiting for its human first (it's blocked), then working, then idle; newest first within each. */
const bySession = (list: AgentSession[]) =>
  [...list].sort(
    (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || (b.lastAt ?? '').localeCompare(a.lastAt ?? ''),
  );

const githubAt = (x: WorkGithubItem) => (x.kind === 'pr' ? x.pr.updatedAt : (x.issue.updatedAt ?? ''));

const newest = (...ts: (string | null)[]) =>
  ts.filter((t): t is string => !!t).reduce<string | null>((a, b) => (a && a > b ? a : b), null);

/** A task counts as reviewing for a day after its last activity; a session for two hours. */
const TASK_REVIEW_MS = 24 * 3600_000;
const SESSION_REVIEW_MS = 2 * 3600_000;

/** A review branch's PR number: `review/4058`, `pr-4058`, `heads/review/4058`. */
export function reviewBranchPr(branch: string | null | undefined): number | null {
  const m = /(?:^|\/)(?:review|pr)[/-]?(\d+)(?:$|[/-])/i.exec(branch ?? '');
  return m ? Number(m[1]) : null;
}

/**
 * Whether a merged PR of the same person came from a task's branch, with no commit on it since: its
 * work is done. One open from it again, or a later commit, is new work on the same branch.
 */
export function mergedTask(
  task: NonNullable<SnapshotAgentRow['task']>,
  login: string,
  open: readonly SnapshotPr[],
  merged: readonly MergedPr[] | undefined,
): boolean {
  if (!task.branch) return false;
  const l = login.toLowerCase();
  const from = (p: { headRef?: string | null; author: string | null }) =>
    p.headRef === task.branch && p.author?.toLowerCase() === l;
  if (open.some(from)) return false;
  const last = task.lastCommitAt ? Date.parse(task.lastCommitAt) : Number.NaN;
  return (merged ?? []).some((p) => from(p) && !(Date.parse(p.mergedAt) < last));
}

/**
 * A task's remote branch as the Hub reads it. A clone that fetches main alone (`--single-branch`)
 * keeps no remote-tracking branch for it: its reporter tells `set` with no count, and still does
 * once GitHub deleted the branch after its merge. So a task of that kind whose work merged
 * (`mergedTask`) is gone as a pruned one would be (docs/reporter.md).
 */
export function upstreamOf(
  task: NonNullable<SnapshotAgentRow['task']>,
  login: string,
  open: readonly SnapshotPr[],
  merged: readonly MergedPr[] | undefined,
): Upstream | null {
  const upstream = task.upstream ?? null;
  if (upstream !== 'set' || task.unpushed != null) return upstream;
  return mergedTask(task, login, open, merged) ? 'gone' : upstream;
}

/** Someone else's open PR a task's worktree holds: by its branch name, or its commits. */
export function reviewedPr(
  task: NonNullable<SnapshotAgentRow['task']>,
  login: string,
  open: SnapshotPr[],
): SnapshotPr | undefined {
  const l = login.toLowerCase();
  const theirs = (p: SnapshotPr) => p.author?.toLowerCase() !== l;
  const n = reviewBranchPr(task.branch);
  const byName = n != null ? open.find((p) => p.number === n && theirs(p)) : undefined;
  if (byName) return byName;
  const shas = [task.head, ...(task.parents ?? [])].filter((x): x is string => !!x);
  if (!shas.length) return undefined;
  return open.find((p) => !!p.headSha && shas.includes(p.headSha) && theirs(p));
}

/** When `login` posted a review of PR `pr` after `since`, or null. */
function postedSince(posted: ReviewPosted[] | undefined, pr: number, login: string, since: string | null) {
  const l = login.toLowerCase();
  const r = (posted ?? []).find((x) => x.pr === pr && x.author.toLowerCase() === l);
  return r && (!since || r.at >= since) ? r.at : null;
}

function sessionView(x: AgentSession, login: string, s: WorkSnapshot): WorkSession {
  const pr = x.pr ? s.prs.find((p) => p.number === x.pr) : undefined;
  return {
    ...x,
    reviewing: pr
      ? {
          number: pr.number,
          title: pr.title,
          url: pr.url,
          postedAt: postedSince(s.reviewsPosted, pr.number, login, x.startedAt),
        }
      : null,
  };
}

/**
 * Who is reviewing each open PR now: a recent review checkout or session,
 * whose review isn't posted yet. For the PR cards' "being reviewed by".
 */
export function reviewersByPr(s: WorkSnapshot): Map<number, string[]> {
  const now = Date.parse(s.computedAt);
  const out = new Map<number, string[]>();
  const add = (pr: number, login: string) => {
    const list = out.get(pr) ?? [];
    if (!list.some((x) => x.toLowerCase() === login.toLowerCase())) list.push(login);
    out.set(pr, list);
  };
  const open = s.prs.filter((p) => !p.isBot);
  for (const row of s.agents) {
    if (now - Date.parse(row.reportedAt) >= OFFLINE_MS) continue;
    const sessions = [...(row.sessions ?? []), ...(row.task?.sessions ?? [])];
    for (const x of sessions) {
      if (!x.pr || !x.lastAt || now - Date.parse(x.lastAt) >= SESSION_REVIEW_MS) continue;
      const pr = open.find((p) => p.number === x.pr);
      if (
        pr &&
        pr.author?.toLowerCase() !== row.login.toLowerCase() &&
        !postedSince(s.reviewsPosted, pr.number, row.login, x.startedAt)
      )
        add(pr.number, row.login);
    }
    const t = row.task;
    if (!t) continue;
    const last = newest(t.lastChangeAt, t.lastCommitAt, t.agentAt, ...(t.sessions ?? []).map((x) => x.lastAt));
    if (!last || now - Date.parse(last) >= TASK_REVIEW_MS) continue;
    const pr = reviewedPr(t, row.login, open);
    if (pr && !postedSince(s.reviewsPosted, pr.number, row.login, t.firstSeenAt)) add(pr.number, row.login);
  }
  return out;
}

/**
 * A task's work at risk: commits on no remote `UNPUSHED_RISK_MS` after the
 * last one (a PC that dies takes them), uncommitted files untouched for
 * `UNCOMMITTED_RISK_MS`. `unpushed` is the task's, as buildWork counts it;
 * buildWork asks only for the tasks whose reporter tells their remote branch.
 */
export function taskRisks(
  t: { unpushed: number | null; lastCommitAt: string | null; changedFiles: number | null; lastChangeAt: string | null },
  now: number,
): TaskRisk[] {
  const older = (at: string | null, ms: number) => !at || now - Date.parse(at) >= ms;
  const risks: TaskRisk[] = [];
  if (t.unpushed && older(t.lastCommitAt, UNPUSHED_RISK_MS))
    risks.push({ kind: 'unpushed', commits: t.unpushed, since: t.lastCommitAt });
  if (t.changedFiles && t.lastChangeAt && older(t.lastChangeAt, UNCOMMITTED_RISK_MS))
    risks.push({ kind: 'uncommitted', files: t.changedFiles, since: t.lastChangeAt });
  return risks;
}

export function buildWork(s: WorkSnapshot): WorkModel {
  const now = Date.parse(s.computedAt);
  const staleBefore = now - s.staleDays * 86_400_000;
  const open = s.prs.filter((p) => !p.isBot);
  const prClosing = new Map<number, SnapshotPr>();
  for (const p of open) for (const n of linkedIssues(p)) if (!prClosing.has(n)) prClosing.set(n, p);
  const byNumber = new Map(s.board.map((i) => [i.number, i]));

  const issueView = (i: SnapshotBoardIssue): WorkIssue => {
    const pr = prClosing.get(i.number);
    const parent = i.parentNumber != null ? byNumber.get(i.parentNumber) : undefined;
    const epic = parent && isEpic(parent) ? parent : undefined;
    return {
      number: i.number,
      title: i.title,
      url: i.url,
      updatedAt: i.updatedAt ?? null,
      stale: !pr && !!i.updatedAt && Date.parse(i.updatedAt) < staleBefore,
      pr: pr ? { number: pr.number, url: pr.url } : null,
      epic: epic ? { number: epic.number, title: epic.title, url: epic.url } : null,
    };
  };

  const people = new Map<string, WorkPerson>();
  const person = (login: string) => {
    const key = login.toLowerCase();
    let p = people.get(key);
    if (!p) {
      p = {
        login,
        tasks: [],
        prs: [],
        issues: [],
        machines: [],
        mainSessions: [],
        github: [],
        shown: { tasks: TASKS_SHOWN, github: GITHUB_SHOWN },
      };
      people.set(key, p);
    }
    return p;
  };

  for (const row of s.agents) {
    const p = person(row.login);
    if (!p.machines.some((m) => m.machine === row.machine)) {
      p.machines.push({
        machine: row.machine,
        reportedAt: row.reportedAt,
        hook: row.hook ?? null,
        rulesBehind: row.rulesBehind ?? null,
      });
      if (row.sessions?.length)
        p.mainSessions.push({
          machine: row.machine,
          reportedAt: row.reportedAt,
          sessions: bySession(row.sessions).map((x) => sessionView(x, row.login, s)),
        });
    }
    const t = row.task;
    if (!t) continue;
    const login = row.login.toLowerCase();
    const pr = t.branch ? open.find((x) => x.headRef === t.branch && x.author?.toLowerCase() === login) : undefined;
    const review = (() => {
      const r = pr ? undefined : reviewedPr(t, row.login, open);
      return r ? { ...prView(r), postedAt: postedSince(s.reviewsPosted, r.number, row.login, t.firstSeenAt) } : null;
    })();
    const upstream = upstreamOf(t, row.login, open, s.mergedRecent);
    const unpushed = upstream === 'set' || upstream === 'none' ? (t.unpushed ?? null) : null;
    p.tasks.push({
      name: t.name,
      branch: t.branch,
      machine: row.machine,
      startedAt: t.firstSeenAt,
      lastActivityAt: newest(t.lastChangeAt, t.lastCommitAt, t.agentAt, ...(t.sessions ?? []).map((x) => x.lastAt)),
      agentAt: t.agentAt,
      lastCommit: t.lastCommit,
      lastCommitAt: t.lastCommitAt,
      changedFiles: t.changedFiles,
      ahead: t.ahead,
      sessions: bySession(t.sessions ?? []).map((x) => sessionView(x, row.login, s)),
      review,
      reportedAt: row.reportedAt,
      pr: pr ? prView(pr) : null,
      issues: (pr ? linkedIssues(pr) : []).flatMap((n) => {
        const i = byNumber.get(n);
        return i && !isEpic(i) ? [issueView(i)] : [];
      }),
      upstream,
      unpushed,
      rulesBehind: t.rulesBehind ?? null,
      // A review checkout holds someone else's commits: none of them is this person's to push. And
      // a script before version 10 tells no remote branch: its report calls nothing at risk.
      risks: review || !upstream ? [] : taskRisks({ ...t, unpushed }, now),
    });
  }

  const shown = new Set<number>();
  for (const p of people.values()) for (const t of p.tasks) if (t.pr) shown.add(t.pr.number);
  for (const pr of open) {
    if (!pr.author || isOutside(pr) || pr.state.hidden || shown.has(pr.number)) continue;
    person(pr.author).prs.push(prView(pr));
  }

  const inProgress = s.board.filter((i) => i.boardStatus === 'In progress' && !isEpic(i));
  for (const i of inProgress) {
    for (const a of i.assignees) {
      const p = person(a);
      // Shown under the task whose PR closes or refers to it, not twice.
      if (p.tasks.some((t) => t.issues.some((x) => x.number === i.number))) continue;
      p.issues.push(issueView(i));
    }
  }

  for (const p of people.values()) {
    p.tasks.sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''));
    p.prs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // Stale last, for whoever reads the list; the card reads `github` below.
    p.issues.sort((a, b) => Number(a.stale) - Number(b.stale) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    // The card reads the latest first, whichever kind: a stale issue sinks on its own.
    p.github = [
      ...p.prs.map((pr): WorkGithubItem => ({ kind: 'pr', pr })),
      ...p.issues.map((issue): WorkGithubItem => ({ kind: 'issue', issue })),
    ].sort((a, b) => githubAt(b).localeCompare(githubAt(a)));
    // No reporter: their GitHub work takes the room tasks would have.
    if (!p.machines.length) p.shown.github = GITHUB_SHOWN_NO_REPORTER;
  }
  // Live tasks first (a reporter sees work as it happens), then the latest PR or issue update.
  const lastTask = (p: WorkPerson) =>
    newest(p.tasks[0]?.lastActivityAt ?? null, ...p.mainSessions.flatMap((m) => m.sessions.map((x) => x.lastAt))) ?? '';
  const lastUpdate = (p: WorkPerson) => newest(p.prs[0]?.updatedAt ?? null, ...p.issues.map((i) => i.updatedAt)) ?? '';
  const ordered = [...people.values()]
    .filter((p) => p.tasks.length || p.prs.length || p.issues.length || p.machines.length)
    .sort(
      (a, b) =>
        lastTask(b).localeCompare(lastTask(a)) ||
        lastUpdate(b).localeCompare(lastUpdate(a)) ||
        a.login.localeCompare(b.login),
    );

  const nobody = inProgress
    .filter((i) => i.assignees.length === 0)
    .map(issueView)
    .sort((a, b) => (a.updatedAt ?? '').localeCompare(b.updatedAt ?? ''));
  return {
    // A session's PR only when they may see it, as on a session's own line.
    waiting: waitingSessions(s.agents).map((w) =>
      w.pr && !s.prs.some((p) => p.number === w.pr) ? { ...w, pr: null } : w,
    ),
    people: ordered,
    unassigned: { total: nobody.length, stale: nobody.filter((i) => i.stale).length, oldest: nobody.slice(0, 10) },
    activeMs: ACTIVE_MS,
    offlineMs: OFFLINE_MS,
    staleDays: s.staleDays,
  };
}
