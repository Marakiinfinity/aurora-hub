// Collisions (docs/reporter.md, "Collisions"): two people's work running
// into each other before a merge conflict tells them. A person's task
// collides with someone else's task on the same issue (./live-agents.ts
// taskTargets) or someone else's open PR naming it, and with someone else's
// task or open PR changing a file it changes too (the paths the desktop app
// reports and GitHub's list of a PR's files, but those every task edits,
// such as TASKS.md: IGNORED_FILES; the paths the desktop app reports are
// files main had when it left main). One person's own tasks never collide: a
// follow-up or a stacked PR is theirs to organize (the owner's choice); nor
// does being on the same epic, nor a PR untouched for IDLE_DAYS.
//
// Both people see it, and only what they share: the other's login, branch
// and PR, the shared issues and files; never the other's other files, and
// the files only for the team (./my-work.ts: a report token anyone may hold
// could name made-up files to learn which others change). The paths stay on
// the server: the snapshot's rows never carry them, only these collisions.
//
// A collision is one task and one other person; Today shows one item per
// task, every person it runs into together (./my-work.ts): a task changing
// files every translation PR changes would be a row per translator.
// Pure.

import { COLLISION_IGNORE } from '../domain/collision-ignore.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { isEpic } from './epics.js';
import { heldIssues, taskTargets } from './live-agents.js';
import type { MergedPr, Snapshot, SnapshotPr } from './model.js';
import { reviewedPr, type SnapshotAgentRow, upstreamOf } from './work.js';

/** A task idle this long (no commit, change or Claude event) collides with nothing: set aside, not in flight. */
export const IDLE_DAYS = 7;
/** The shared files named, at most; `pathCount` counts them all. */
export const MAX_SHARED = 20;

/** One person's task and someone else's work it runs into. */
export interface Collision {
  /** The task: its person, PC and worktree folder. */
  login: string;
  machine: string;
  task: string;
  /** The other person. */
  with: string;
  /** Their tasks in it: PC, folder and branch; `issue`: on a shared issue (else on shared files alone). */
  tasks: { machine: string; name: string; branch: string | null; issue: boolean }[];
  /** Their open PRs on a shared issue or changing a shared file. */
  prs: number[];
  /** Those of `prs` on a shared issue. */
  issuePrs: number[];
  /** The issues both are on. */
  issues: number[];
  /** The files both change, sorted, the first MAX_SHARED. */
  paths: string[];
  pathCount: number;
  /** Every shared file: the server's only (what Seen it keeps), never in a reader's item. */
  allPaths?: string[];
}

/** A task's collisions someone marked seen: what they held then, every shared file (`key`: its Today item's). */
export interface CollisionSeen {
  login: string;
  key: string;
  /** The people it ran into, in lower case. */
  logins: string[];
  issues: number[];
  prs: number[];
  paths: string[];
  pathCount: number;
  seenAt: string;
}

/** A task's collisions' Today item key: one item per task, whoever it runs into. */
export const collisionKey = (c: Pick<Collision, 'machine' | 'task'>) => `collision-${c.machine}-${c.task}`;

/** What a task's collisions hold together: whom, which issues, PRs and files (every shared file the server has). */
export function sharedOf(list: readonly Collision[]): Omit<CollisionSeen, 'login' | 'key' | 'seenAt'> {
  const union = <T>(pick: (c: Collision) => readonly T[]) => [...new Set(list.flatMap(pick))];
  const paths = union((c) => c.allPaths ?? c.paths).sort();
  return {
    logins: union((c) => [c.with.toLowerCase()]).sort(),
    issues: union((c) => c.issues).sort((x, y) => x - y),
    prs: union((c) => c.prs).sort((x, y) => x - y),
    paths,
    // Named past the first MAX_SHARED only on the server: the reader's count, the most any of them shares.
    pathCount: Math.max(paths.length, ...list.map((c) => c.pathCount), 0),
  };
}

/**
 * Whether a task's collisions hold nothing more than when they were seen: a
 * new person, shared issue, PR or file brings them back; ones that shrink
 * stay seen.
 */
export function stillSeen(list: readonly Collision[], seen: CollisionSeen | undefined): boolean {
  if (!seen) return false;
  const now = sharedOf(list);
  return (
    now.logins.every((l) => seen.logins.includes(l)) &&
    now.issues.every((n) => seen.issues.includes(n)) &&
    now.prs.every((n) => seen.prs.includes(n)) &&
    now.paths.every((p) => seen.paths.includes(p))
  );
}

/**
 * A collision as its person may read it: never every shared file; and for
 * someone outside the team (files: false), the shared issues alone, with
 * the tasks and PRs on them: a report token anyone may hold could name
 * made-up files to learn which others change (the owner's choice). Null when
 * nothing is left for them.
 */
export function forReader(c: Collision, files: boolean): Collision | null {
  const { allPaths: _, ...shown } = c;
  if (files) return shown.issues.length || shown.prs.length || shown.pathCount ? shown : null;
  if (!shown.issues.length) return null;
  return {
    ...shown,
    tasks: shown.tasks.filter((t) => t.issue),
    prs: shown.issuePrs,
    paths: [],
    pathCount: 0,
  };
}

/** A task's changed paths, by `login\nmachine\nname` (lower-case login). */
export type TaskPaths = ReadonlyMap<string, readonly string[]>;

export const pathKey = (login: string, machine: string, name: string) => `${login.toLowerCase()}\n${machine}\n${name}`;

interface Active {
  login: string;
  machine: string;
  name: string;
  branch: string | null;
  pr: number | null;
  issues: Set<number>;
  paths: Set<string>;
}

const latest = (times: (string | null | undefined)[]) =>
  Math.max(...times.map((t) => (t ? Date.parse(t) : Number.NaN)).filter((t) => !Number.isNaN(t)), 0);

/** The tasks still in flight: not a review checkout, not merged (branch gone), moved in the last IDLE_DAYS. */
function activeTasks(
  agents: readonly SnapshotAgentRow[],
  open: SnapshotPr[],
  issueNumbers: ReadonlySet<number>,
  held: ReadonlyMap<number, ReadonlySet<string>>,
  paths: TaskPaths,
  epics: ReadonlySet<number>,
  now: number,
  merged: readonly MergedPr[] | undefined,
): Active[] {
  const out: Active[] = [];
  for (const row of agents) {
    const t = row.task;
    if (!t || upstreamOf(t, row.login, open, merged) === 'gone' || reviewedPr(t, row.login, open)) continue;
    // When it was first seen only when nothing else is known: a PC reporting anew would make every old worktree new.
    const moved =
      latest([t.lastCommitAt, t.lastChangeAt, t.agentAt, ...(t.sessions ?? []).map((s) => s.lastAt)]) ||
      latest([t.firstSeenAt]);
    if (now - moved > IDLE_DAYS * 86_400_000) continue;
    const on = taskTargets(t, row.login, open, issueNumbers, held);
    // An epic gathers many people's work by design: being on one is no collision.
    const issues = on.issues.filter((n) => !epics.has(n));
    out.push({
      login: row.login,
      machine: row.machine,
      name: t.name,
      branch: t.branch,
      pr: on.pr,
      issues: new Set(issues),
      paths: new Set(paths.get(pathKey(row.login, row.machine, t.name)) ?? []),
    });
  }
  return out;
}

/** Files nearly every task edits (hub.config.yaml `collisions.ignore`): sharing one is no collision. */
export const IGNORED_FILES: readonly string[] = COLLISION_IGNORE;

/**
 * Whether a file is one the team edits in every task: an entry with no `/`
 * names a file of that name anywhere (`TASKS.md`), one with a `/` that path.
 */
export function ignoredFile(path: string, ignore: readonly string[]): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return ignore.some((i) => (i.includes('/') ? i === path : i === name));
}

export interface CollisionSources {
  /** The open PRs' changed files, by number (GitHub's: src/sync/store.ts). */
  prFiles?: ReadonlyMap<number, readonly string[]>;
  /** Files that never collide (IGNORED_FILES by default). */
  ignore?: readonly string[];
}

/** Every task's collisions, each task's by the other person's login, then by task. */
export function findCollisions(
  snap: Pick<Snapshot, 'computedAt' | 'prs' | 'issues' | 'claims' | 'agents' | 'mergedRecent'>,
  paths: TaskPaths,
  sources: CollisionSources = {},
): Collision[] {
  const ignore = sources.ignore ?? IGNORED_FILES;
  const kept = (list: readonly string[] | undefined) => (list ?? []).filter((p) => !ignoredFile(p, ignore));
  const open = snap.prs.filter((p) => !p.isBot);
  const issueNumbers = new Set(snap.issues.map((i) => i.number));
  const held = heldIssues(snap.issues, snap.claims);
  const now = Date.parse(snap.computedAt);
  const epics = new Set(snap.issues.filter(isEpic).map((i) => i.number));
  const tasks = activeTasks(snap.agents ?? [], open, issueNumbers, held, paths, epics, now, snap.mergedRecent).map(
    (t) => ({
      ...t,
      paths: new Set(kept([...t.paths])),
    }),
  );
  // Someone else's PR counts while it moves, as a task does: one left open for months names an issue, nothing more.
  const livePrs = open.filter((p) => now - Date.parse(p.updatedAt) <= IDLE_DAYS * 86_400_000);
  const found = new Map<string, Collision & { shared: Set<string> }>();
  const entry = (a: Active, other: string) => {
    const key = `${pathKey(a.login, a.machine, a.name)}\n${other.toLowerCase()}`;
    let c = found.get(key);
    if (!c) {
      c = {
        login: a.login,
        machine: a.machine,
        task: a.name,
        with: other,
        tasks: [],
        prs: [],
        issuePrs: [],
        issues: [],
        paths: [],
        pathCount: 0,
        shared: new Set(),
      };
      found.set(key, c);
    }
    return c;
  };
  const addIssues = (c: Collision, list: number[]) => {
    for (const n of list) if (!c.issues.includes(n)) c.issues.push(n);
  };
  for (const a of tasks) {
    for (const b of tasks) {
      if (a.login.toLowerCase() === b.login.toLowerCase()) continue;
      const issues = [...a.issues].filter((n) => b.issues.has(n));
      const shared = [...a.paths].filter((p) => b.paths.has(p));
      if (!issues.length && !shared.length) continue;
      const c = entry(a, b.login);
      c.tasks.push({ machine: b.machine, name: b.name, branch: b.branch, issue: issues.length > 0 });
      addIssues(c, issues);
      for (const p of shared) c.shared.add(p);
    }
    // Someone else's open PR on one of its issues or changing one of its files, whether or not a task of theirs is reported.
    for (const p of livePrs) {
      if (!p.author || p.author.toLowerCase() === a.login.toLowerCase()) continue;
      const issues = linkedIssues(p).filter((n) => a.issues.has(n));
      const shared = kept(sources.prFiles?.get(p.number)).filter((f) => a.paths.has(f));
      if (!issues.length && !shared.length) continue;
      const c = entry(a, p.author);
      if (!c.prs.includes(p.number)) c.prs.push(p.number);
      if (issues.length && !c.issuePrs.includes(p.number)) c.issuePrs.push(p.number);
      addIssues(c, issues);
      for (const f of shared) c.shared.add(f);
    }
  }
  return [...found.values()]
    .map(({ shared, ...c }) => {
      const all = [...shared].sort();
      return {
        ...c,
        issues: c.issues.sort((x, y) => x - y),
        prs: c.prs.sort((x, y) => x - y),
        issuePrs: c.issuePrs.sort((x, y) => x - y),
        paths: all.slice(0, MAX_SHARED),
        pathCount: all.length,
        allPaths: all,
      };
    })
    .sort(
      (x, y) =>
        x.login.localeCompare(y.login) ||
        x.machine.localeCompare(y.machine) ||
        x.task.localeCompare(y.task) ||
        x.with.localeCompare(y.with),
    );
}

/** "bo", "bo and cy", "bo, cy and 3 others": the people a task runs into, the first two named. */
export function peopleWords(logins: readonly string[]): string {
  if (logins.length <= 2) return logins.join(' and ');
  const rest = logins.length - 2;
  return `${logins.slice(0, 2).join(', ')} and ${rest} other${rest === 1 ? '' : 's'}`;
}

/**
 * "bo is on #904 too, and changes src/hud.rs, src/ui.rs +1 too": a task's
 * collisions in a few words, everyone it runs into in one line ("bo, cy and
 * 29 others change …"); "bo has PR #47 on the same work" when what they
 * share is one the reader may not see. Shared files counted across them all.
 */
export function collisionWords(list: readonly Collision[]): string {
  const one = list.length === 1;
  const who = peopleWords(list.map((c) => c.with));
  const { issues, prs, paths, pathCount } = sharedOf(list);
  const on = issues.length ? `${one ? 'is' : 'are'} on ${issues.map((n) => `#${n}`).join(', ')} too` : null;
  const shown = paths.slice(0, 2);
  const more = pathCount - shown.length;
  const files = pathCount
    ? `${one ? 'changes' : 'change'} ${shown.join(', ')}${more > 0 ? ` +${more}` : ''} too`
    : null;
  if (!on && !files) return `${who} ${one ? 'has' : 'have'} ${prs.map((n) => `PR #${n}`).join(', ')} on the same work`;
  return `${who} ${[on, files].filter(Boolean).join(', and ')}`;
}
