// Work in progress: who is working on what. Three sources:
// - the team's open PRs, by author (outside contributors have their own
//   widget; PRs on hold or waiting for a slot are left out);
// - the board: issues with Status "In progress", by assignee (the agent rules
//   assign the issue to their human and set that Status when they take it);
// - the reporters some team members run on their PCs (opt-in): each Aurora
//   worktree there is a task, with its branch, last commit and last change.
// A task's PR is the open PR from its branch by the same person; its issues
// are those the PR closes. Pure: the browser only draws the result.

import type { AgentSession } from '../db/schema.js';
import { isOutside, type PrView, prView, type SnapshotPr } from './model.js';
import type { SnapshotBoardIssue } from './phase2.js';

/** A task changed within this is "active now". */
export const ACTIVE_MS = 15 * 60_000;
/** A reporter that hasn't reported for this long (it reports every minute) is "offline". */
export const OFFLINE_MS = 20 * 60_000;

export interface SnapshotAgentRow {
  login: string;
  machine: string;
  reportedAt: string;
  /** Claude Code sessions in the main checkout. */
  sessions?: AgentSession[];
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
    sessions?: AgentSession[];
  } | null;
}

export interface WorkSnapshot {
  computedAt: string;
  prs: SnapshotPr[];
  board: SnapshotBoardIssue[];
  agents: SnapshotAgentRow[];
  staleDays: number;
}

export interface WorkIssue {
  number: number;
  title: string;
  url: string;
  updatedAt: string | null;
  /** No PR and no update for `staleDays`. */
  stale: boolean;
  pr: { number: number; url: string } | null;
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
  /** Its Claude Code sessions, working first. */
  sessions: AgentSession[];
  /** When its reporter last reported: older than `offlineMs` means the PC is off or the reporter stopped. */
  reportedAt: string;
  pr: PrView | null;
  /** Issues its PR closes. */
  issues: WorkIssue[];
}

export interface WorkPerson {
  login: string;
  tasks: WorkTask[];
  /** Their open PRs that none of their tasks shows, newest first. */
  prs: PrView[];
  /** In progress issues assigned to them that none of their tasks' PRs closes. */
  issues: WorkIssue[];
  /** Their reporters, one per PC; none when they don't run one. */
  machines: { machine: string; reportedAt: string }[];
  /** Claude Code sessions in their main checkout, by PC (not in a task's worktree). */
  mainSessions: { machine: string; reportedAt: string; sessions: AgentSession[] }[];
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

const newest = (...ts: (string | null)[]) =>
  ts.filter((t): t is string => !!t).reduce<string | null>((a, b) => (a && a > b ? a : b), null);

export function buildWork(s: WorkSnapshot): WorkModel {
  const now = Date.parse(s.computedAt);
  const staleBefore = now - s.staleDays * 86_400_000;
  const open = s.prs.filter((p) => !p.isBot);
  const prClosing = new Map<number, SnapshotPr>();
  for (const p of open) for (const n of p.closesIssues ?? []) if (!prClosing.has(n)) prClosing.set(n, p);
  const byNumber = new Map(s.board.map((i) => [i.number, i]));

  const issueView = (i: SnapshotBoardIssue): WorkIssue => {
    const pr = prClosing.get(i.number);
    return {
      number: i.number,
      title: i.title,
      url: i.url,
      updatedAt: i.updatedAt ?? null,
      stale: !pr && !!i.updatedAt && Date.parse(i.updatedAt) < staleBefore,
      pr: pr ? { number: pr.number, url: pr.url } : null,
    };
  };

  const people = new Map<string, WorkPerson>();
  const person = (login: string) => {
    const key = login.toLowerCase();
    let p = people.get(key);
    if (!p) {
      p = { login, tasks: [], prs: [], issues: [], machines: [], mainSessions: [] };
      people.set(key, p);
    }
    return p;
  };

  for (const row of s.agents) {
    const p = person(row.login);
    if (!p.machines.some((m) => m.machine === row.machine)) {
      p.machines.push({ machine: row.machine, reportedAt: row.reportedAt });
      if (row.sessions?.length)
        p.mainSessions.push({ machine: row.machine, reportedAt: row.reportedAt, sessions: bySession(row.sessions) });
    }
    const t = row.task;
    if (!t) continue;
    const login = row.login.toLowerCase();
    const pr = t.branch ? open.find((x) => x.headRef === t.branch && x.author?.toLowerCase() === login) : undefined;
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
      sessions: bySession(t.sessions ?? []),
      reportedAt: row.reportedAt,
      pr: pr ? prView(pr) : null,
      issues: (pr?.closesIssues ?? []).flatMap((n) => {
        const i = byNumber.get(n);
        return i ? [issueView(i)] : [];
      }),
    });
  }

  const shown = new Set<number>();
  for (const p of people.values()) for (const t of p.tasks) if (t.pr) shown.add(t.pr.number);
  for (const pr of open) {
    if (!pr.author || isOutside(pr) || pr.state.hidden || shown.has(pr.number)) continue;
    person(pr.author).prs.push(prView(pr));
  }

  const inProgress = s.board.filter((i) => i.boardStatus === 'In progress');
  for (const i of inProgress) {
    for (const a of i.assignees) {
      const p = person(a);
      // Shown under the task whose PR closes it, not twice.
      if (p.tasks.some((t) => t.issues.some((x) => x.number === i.number))) continue;
      p.issues.push(issueView(i));
    }
  }

  for (const p of people.values()) {
    p.tasks.sort((a, b) => (b.lastActivityAt ?? '').localeCompare(a.lastActivityAt ?? ''));
    p.prs.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    // Stale last: the ones worth a look stay on top.
    p.issues.sort((a, b) => Number(a.stale) - Number(b.stale) || (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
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
    waiting: waitingSessions(s.agents),
    people: ordered,
    unassigned: { total: nobody.length, stale: nobody.filter((i) => i.stale).length, oldest: nobody.slice(0, 10) },
    activeMs: ACTIVE_MS,
    offlineMs: OFFLINE_MS,
    staleDays: s.staleDays,
  };
}
