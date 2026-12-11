// Live agents (docs/reporter.md, "Live agents"): the Claude sessions working
// or waiting right now on each open PR and issue, from the reporters. A task
// is on its PR (the open PR from its branch by the same person) and the
// issues that PR closes or refers to; before any PR, on the issue its branch
// ends with (`fix/screen-sleep-5698`, a habit of the Viewer's agents, no
// rule), and on an issue its person holds (assigned or claimed) that one of
// its sessions read or drafted on through the Hub's MCP tools. A review checkout is someone reviewing, which `reviewing` already
// says. Each PC's newest status line its agents set (`set_status`) goes with
// it. Pure: the snapshot computes it once, for every reader.

import type { AgentStatus } from '../db/schema.js';
import { linkedIssues } from '../domain/issue-refs.js';
import type { SnapshotPr } from './model.js';
import { OFFLINE_MS, reviewedPr, type SnapshotAgentRow } from './work.js';

/** One person's PC with sessions on it now. */
export interface LiveAgent {
  login: string;
  machine: string;
  /** Its sessions working, and waiting for their person. */
  working: number;
  waiting: number;
  /**
   * The newest status line one of those sessions' agents set (`set_status`),
   * in the agent's words: shown to whoever sees the marker (the owner's
   * choice), never to another agent (the MCP tools take it out, src/http/mcp.ts
   * `withoutStatus`; the briefing never reads it).
   */
  status?: AgentStatus;
}

export interface LiveAgentsSnapshot {
  computedAt: string;
  prs: SnapshotPr[];
  agents: SnapshotAgentRow[];
  /** The open issues: a branch's trailing number names one only when it is one of them. */
  issueNumbers: ReadonlySet<number>;
  /** Who holds each open issue (lower-case logins: assignees and the claim), from heldIssues. */
  held?: ReadonlyMap<number, ReadonlySet<string>>;
}

/** Who holds each open issue: its assignees and its claimer, lower-case. */
export function heldIssues(
  issues: readonly { number: number; assignees?: readonly string[] }[],
  claims: readonly { number: number; login: string }[] = [],
): Map<number, Set<string>> {
  const out = new Map<number, Set<string>>();
  const add = (n: number, login: string) => {
    const set = out.get(n) ?? new Set<string>();
    set.add(login.toLowerCase());
    out.set(n, set);
  };
  for (const i of issues) for (const a of i.assignees ?? []) add(i.number, a);
  for (const c of claims) add(c.number, c.login);
  return out;
}

/** The Hub's tools that say a session works on an issue: reading it, drafting on it. */
const ON_ISSUE = new Set(['issue', 'draft']);

/**
 * The issue a task's branch ends with: `fix/screen-sleep-5698` is #5698.
 * After a word, not a number: `bump-rust-1-100` and `hud-v2-2` name none.
 */
export function branchIssue(branch: string | null | undefined): number | null {
  // A word that starts and ends with a letter, then the number.
  const m = /(?:^|[/-])(?:[a-z]|[a-z][a-z0-9]*[a-z])-(\d{1,7})$/i.exec(branch ?? '');
  return m ? Number(m[1]) : null;
}

type Task = NonNullable<SnapshotAgentRow['task']>;

/** The PR and issues a person's task is on (never someone else's PR: that is a review). */
export function taskTargets(
  t: Task,
  login: string,
  open: SnapshotPr[],
  issueNumbers: ReadonlySet<number>,
  held?: ReadonlyMap<number, ReadonlySet<string>>,
): { pr: number | null; issues: number[]; hub?: { issue: number; at: string } } {
  const l = login.toLowerCase();
  // Their own PR: by its branch, or by its head commit when checked out under another name.
  const pr = open.find(
    (p) =>
      p.author?.toLowerCase() === l &&
      ((!!t.branch && p.headRef === t.branch) || (!!t.head && !!p.headSha && p.headSha === t.head)),
  );
  if (!pr && reviewedPr(t, login, open)) return { pr: null, issues: [] };
  const issues = new Set(pr ? linkedIssues(pr) : []);
  const n = branchIssue(t.branch);
  if (n != null && issueNumbers.has(n)) issues.add(n);
  if (pr || issues.size) return { pr: pr?.number ?? null, issues: [...issues] };
  // Nothing else names its issue: the one they hold its sessions read or drafted on last. An
  // issue looked up on the way (someone else's, or before the last) names nothing.
  const last = (t.sessions ?? [])
    .flatMap((x) => x.hub ?? [])
    .filter((c) => c.number != null && ON_ISSUE.has(c.tool) && held?.get(c.number)?.has(l))
    .sort((a, b) => b.at.localeCompare(a.at))[0];
  return last?.number != null
    ? { pr: null, issues: [last.number], hub: { issue: last.number, at: last.at } }
    : { pr: null, issues: [] };
}

/** Every open PR's and issue's live agents, the most sessions first. */
export function liveAgents(s: LiveAgentsSnapshot): { prs: Map<number, LiveAgent[]>; issues: Map<number, LiveAgent[]> } {
  const now = Date.parse(s.computedAt);
  const open = s.prs.filter((p) => !p.isBot);
  const prs = new Map<number, LiveAgent[]>();
  const issues = new Map<number, LiveAgent[]>();
  const add = (
    into: Map<number, LiveAgent[]>,
    n: number,
    login: string,
    machine: string,
    working: number,
    waiting: number,
    status: AgentStatus | undefined,
  ) => {
    const list = into.get(n) ?? [];
    const same = list.find((a) => a.login.toLowerCase() === login.toLowerCase() && a.machine === machine);
    if (same) {
      same.working += working;
      same.waiting += waiting;
      if (status && (!same.status || status.at > same.status.at)) same.status = status;
    } else list.push({ login, machine, working, waiting, ...(status ? { status } : {}) });
    into.set(n, list);
  };
  for (const row of s.agents ?? []) {
    // An offline PC's sessions are their last known state, not live.
    if (!row.task || now - Date.parse(row.reportedAt) >= OFFLINE_MS) continue;
    const { pr, issues: on } = taskTargets(row.task, row.login, open, s.issueNumbers, s.held);
    // A session that last ran `gh pr` on another PR is reviewing that one (reviewersByPr), not working on this.
    const sessions = (row.task.sessions ?? []).filter((x) => !x.pr || x.pr === pr);
    const working = sessions.filter((x) => x.state === 'working').length;
    const waiting = sessions.filter((x) => x.state === 'waiting').length;
    if (!working && !waiting) continue;
    // An idle session's status is about work that stopped.
    const status = sessions
      .filter((x) => x.state !== 'idle' && x.status)
      .map((x) => x.status as AgentStatus)
      .sort((a, b) => b.at.localeCompare(a.at))[0];
    if (pr != null) add(prs, pr, row.login, row.machine, working, waiting, status);
    for (const n of on) add(issues, n, row.login, row.machine, working, waiting, status);
  }
  const order = (a: LiveAgent, b: LiveAgent) =>
    b.working + b.waiting - (a.working + a.waiting) || a.login.localeCompare(b.login);
  for (const m of [prs, issues]) for (const list of m.values()) list.sort(order);
  return { prs, issues };
}

/**
 * When each person's tasks on each issue last moved (a change, a commit, a
 * Claude event), by issue then lower-case login: a claim whose claimer's
 * agent is on it isn't quiet (./quiet-claims.ts). Any task of theirs, live
 * or not, offline or not: activity that happened counts.
 */
export function taskActivityByIssue(s: LiveAgentsSnapshot): Map<number, Map<string, string>> {
  const open = s.prs.filter((p) => !p.isBot);
  const out = new Map<number, Map<string, string>>();
  for (const row of s.agents ?? []) {
    const t = row.task;
    if (!t) continue;
    const last = [t.lastChangeAt, t.lastCommitAt, t.agentAt, ...(t.sessions ?? []).map((x) => x.lastAt)]
      .filter((x): x is string => !!x)
      .sort()
      .at(-1);
    if (!last) continue;
    const login = row.login.toLowerCase();
    for (const n of taskTargets(t, row.login, open, s.issueNumbers, s.held).issues) {
      const by = out.get(n) ?? new Map<string, string>();
      if ((by.get(login) ?? '') < last) by.set(login, last);
      out.set(n, by);
    }
  }
  return out;
}
