// What a team member's reporter sends: the Aurora worktrees on one PC, each
// an agent's (or the person's) task. A report replaces the previous one of
// that PC: a worktree gone from the list is a finished task.
//
// PUT /api/work/report, with a `report` token:
//   {"machine":"desk","version":"1","tasks":[{"name":"avatar-gaze",
//    "branch":"feat/avatar-gaze","lastCommitAt":"…","lastCommit":"Add …",
//    "lastChangeAt":"…","agentAt":"…","changedFiles":3,"ahead":2,
//    "upstream":"set","unpushed":1,"rulesBehind":["AGENTS.md"],"paths":["src/hud.rs"],
//    "sessions":[{"id":"3f9a1c2e","state":"working","startedAt":"…","lastAt":"…",
//      "hub":[{"tool":"issue","number":904,"at":"…"}],
//      "status":{"text":"writing the tests","at":"…"}}]}],
//    "sessions":[…],   ← Claude Code sessions in the main checkout
//    "hook":"on","rulesBehind":[]}   ← the main checkout's
// upstream, unpushed, rulesBehind, paths, hub, status, remote and hook come
// from the desktop app and from hub-reporter.ps1 version 10; an older script
// sends none of them, which reads as unknown.

import { and, eq, getTableColumns, lt, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { type AgentSession, agentReporters, agentSpans, agentTasks, users } from '../db/schema.js';
import { OFFLINE_MS } from '../widgets/work.js';
import { recordSpan, sampleOf } from './lanes.js';
import { statusText } from './status.js';

export const MAX_TASKS = 100;
/** A reporter silent this long is forgotten with its tasks (the PC was retired, the reporter removed). */
export const FORGET_AFTER_MS = 14 * 86_400_000;

/** Control characters (a newline, a bell) become spaces. */
function printable(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    out += c < 0x20 || c === 0x7f ? ' ' : ch;
  }
  return out;
}

/** Printable text, trimmed and cut to `max` (a long commit subject is cut, not refused). */
const text = (max: number) =>
  z
    .string()
    .transform((s) => printable(s).trim())
    .transform((s) => (s.length > max ? `${s.slice(0, max - 1)}…` : s));

/** A PC's name as reports store it: the briefing's `machine` is read the same way. */
export const machineName = text(40).pipe(z.string().min(1));

const time = z
  .string()
  .max(40)
  .refine((s) => !Number.isNaN(Date.parse(s)), 'not a time')
  .nullish();

const count = z.number().int().min(0).max(1_000_000).nullish();

/**
 * A list cut to its first `max` items, not refused: a reporter whose limits
 * differ from the Hub's (an older or newer script, a PC with many worktrees)
 * still reports. Items past the cut are not checked. Reporters send tasks
 * most recent first, and from version 6 sessions not idle first.
 */
const firstOf = <T extends z.ZodType>(item: T, max: number) =>
  z.preprocess((v) => (Array.isArray(v) ? v.slice(0, max) : v), z.array(item));

export const MAX_SESSIONS = 20;
/** A session's Hub calls kept: the desktop app's MAX_HUB_CALLS. */
export const MAX_HUB_CALLS = 20;

/** A call to one of the Hub's MCP tools: a tool's name and the issue or PR it named. */
const hubCall = z.object({
  tool: z.string().regex(/^[a-z_]{1,30}$/),
  number: z.number().int().min(1).max(10_000_000).nullish(),
  at: z
    .string()
    .max(40)
    .refine((s) => !Number.isNaN(Date.parse(s)), 'not a time'),
});

/** A session's status, as its agent set it; an empty or unreadable one is none. */
const status = z
  .object({
    text: z.string().max(1000).transform(statusText).pipe(z.string().min(1)),
    at: z
      .string()
      .max(40)
      .refine((s) => !Number.isNaN(Date.parse(s)), 'not a time'),
  })
  .nullish()
  .catch(null);

/** A Remote Control session id, as Claude Code names it: `session_` and letters, digits, `_` or `-`. */
export const REMOTE_ID = /^session_[A-Za-z0-9_-]{1,100}$/;

const session = z.object({
  id: z.string().regex(/^[0-9a-f]{4,16}$/),
  state: z.enum(['working', 'waiting', 'idle']),
  startedAt: time,
  lastAt: time,
  pr: z.number().int().min(1).max(10_000_000).nullish(),
  // An unknown kind (a newer reporter) is no reason to refuse the report: it reads as unknown.
  waitingFor: z.enum(['permission', 'question', 'reply']).nullish().catch(null),
  // One call it can't read costs the list, never the report.
  hub: firstOf(hubCall, MAX_HUB_CALLS).nullish().catch(null),
  status,
  // While connected to Remote Control; anything else reads as none.
  remote: z.string().regex(REMOTE_ID).nullish().catch(null),
});
/** The agent rule files main changed since a checkout left it (src/widgets/work.ts). */
export const MAX_RULES = 10;
const rulesBehind = firstOf(text(200).pipe(z.string().min(1)), MAX_RULES)
  .nullish()
  .catch(null);

/** A task's changed paths kept: the desktop app's MAX_PATHS. */
export const MAX_PATHS = 300;
/**
 * A repository path as collisions compare it: relative, no `..`, printable
 * and plain (letters, digits, `._-+@/`, spaces, brackets). Another reads as
 * no path: it collides with nothing.
 */
export const PATH = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._+@\-/ ()[\]]{1,300}$/;
const paths = z
  .preprocess(
    (v) => (Array.isArray(v) ? v.filter((p) => typeof p === 'string' && PATH.test(p)).slice(0, MAX_PATHS) : v),
    z.array(z.string()),
  )
  .nullish()
  .catch(null);

/** A commit id (SHA-1, or SHA-256 for such repositories). */
const sha = z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/);
const sessions = firstOf(session, MAX_SESSIONS).nullish();

const task = z.object({
  name: text(100).pipe(z.string().min(1)),
  branch: text(200).nullish(),
  lastCommitAt: time,
  lastCommit: text(200).nullish(),
  lastChangeAt: time,
  agentAt: time,
  changedFiles: count,
  ahead: count,
  head: sha.nullish(),
  parents: z.array(sha).max(4).nullish(),
  // Unknown when absent (a script before version 10).
  upstream: z.enum(['set', 'gone', 'none']).nullish().catch(null),
  unpushed: count,
  rulesBehind,
  paths,
  sessions,
});

export const reportSchema = z.object({
  machine: machineName,
  version: text(20).nullish(),
  tasks: firstOf(task, MAX_TASKS),
  sessions,
  hook: z.enum(['on', 'partial', 'off']).nullish().catch(null),
  rulesBehind,
});

export type Report = z.infer<typeof reportSchema>;

/** A time from the reporter's clock, kept no later than the Hub's (a PC clock ahead would read "active" forever). */
function clamp(t: string | null | undefined, now: Date): string | null {
  if (!t) return null;
  return new Date(Math.min(Date.parse(t), now.getTime())).toISOString();
}

function sessionRows(list: z.infer<typeof sessions>, now: Date): AgentSession[] {
  return (list ?? []).map((x) => ({
    id: x.id,
    state: x.state,
    startedAt: clamp(x.startedAt, now),
    lastAt: clamp(x.lastAt, now),
    pr: x.pr ?? null,
    // Only a waiting session waits for something.
    waitingFor: x.state === 'waiting' ? (x.waitingFor ?? null) : null,
    ...(x.hub?.length
      ? {
          hub: x.hub.map((c) => ({
            tool: c.tool,
            number: c.number ?? null,
            at: clamp(c.at, now) as string,
          })),
        }
      : {}),
    ...(x.status ? { status: { text: x.status.text, at: clamp(x.status.at, now) as string } } : {}),
    ...(x.remote ? { remote: x.remote } : {}),
  }));
}

/** Replaces what `userId`'s reporter on `report.machine` last sent. */
export async function storeReport(db: Db, userId: number, report: Report, now: Date) {
  const at = now.toISOString();
  // Two worktrees can't share a folder name; a duplicate in the list keeps the first.
  const seen = new Set<string>();
  const tasks = report.tasks.filter((t) => !seen.has(t.name) && seen.add(t.name));
  const reporter = {
    version: report.version ?? null,
    sessions: sessionRows(report.sessions, now),
    hook: report.hook ?? null,
    rulesBehind: report.rulesBehind ?? null,
    reportedAt: at,
  };
  await db.transaction(async (tx) => {
    await tx
      .insert(agentReporters)
      .values({
        userId,
        machine: report.machine,
        firstSeenAt: at,
        ...reporter,
      })
      .onConflictDoUpdate({ target: [agentReporters.userId, agentReporters.machine], set: reporter });
    const mine = and(eq(agentTasks.userId, userId), eq(agentTasks.machine, report.machine));
    await tx.delete(agentTasks).where(
      tasks.length
        ? and(
            mine,
            notInArray(
              agentTasks.name,
              tasks.map((t) => t.name),
            ),
          )
        : mine,
    );
    const places: Parameters<typeof sampleOf>[1] = [];
    for (const t of tasks) {
      const row = {
        branch: t.branch ?? null,
        lastCommitAt: clamp(t.lastCommitAt, now),
        lastCommit: t.lastCommit ?? null,
        lastChangeAt: clamp(t.lastChangeAt, now),
        agentAt: clamp(t.agentAt, now),
        changedFiles: t.changedFiles ?? null,
        ahead: t.ahead ?? null,
        sessions: sessionRows(t.sessions, now),
        head: t.head ?? null,
        parents: t.parents ?? [],
        upstream: t.upstream ?? null,
        // A branch deleted on the remote has its squashed commits on no remote: not counted.
        unpushed: t.upstream === 'set' || t.upstream === 'none' ? (t.unpushed ?? null) : null,
        rulesBehind: t.rulesBehind ?? null,
        paths: t.paths ?? null,
      };
      await tx
        .insert(agentTasks)
        .values({ userId, machine: report.machine, name: t.name, firstSeenAt: at, ...row })
        .onConflictDoUpdate({ target: [agentTasks.userId, agentTasks.machine, agentTasks.name], set: row });
      places.push({ name: t.name, branch: row.branch, sessions: row.sessions });
    }
    // The Agents page's lanes (./lanes.ts): the PC's state now, kept 14 days.
    await recordSpan(tx, userId, report.machine, sampleOf(reporter.sessions, places), now);
  });
  return tasks.length;
}

/** Forgets the reporters (and their tasks) silent for two weeks. */
export async function forgetSilentReporters(db: Db, now: Date) {
  const before = new Date(now.getTime() - FORGET_AFTER_MS).toISOString();
  const gone = await db
    .delete(agentReporters)
    .where(lt(agentReporters.reportedAt, before))
    .returning({ machine: agentReporters.machine });
  return gone.length;
}

/** Thrown in forgetMachine's transaction to undo it: the PC still reports for one of the accounts. */
class StillReporting extends Error {}

/**
 * Forgets one PC at once, as two weeks of silence would (above), with its
 * Agents lane: a PC retired or reinstalled under another name need not wait.
 * Only an offline one: a report token is its person's, not the PC's, so a PC
 * still reporting would come back at its next report.
 *
 * `userIds` are the accounts its person's login names: one, or several when
 * an account renamed keeps a login someone else has since (the Agents page
 * shows their PCs as one person's). The PC of all of them or of none: one
 * still reporting leaves every account's as it was.
 */
export async function forgetMachine(
  db: Db,
  userIds: number[],
  machine: string,
  now: Date,
): Promise<'forgotten' | 'online' | 'unknown'> {
  // Offline in the delete itself: a report that lands between a check and the delete can't be lost.
  const offlineBefore = new Date(now.getTime() - OFFLINE_MS).toISOString();
  try {
    return await db.transaction(async (tx): Promise<'forgotten' | 'unknown'> => {
      let forgotten = false;
      for (const userId of userIds) {
        const pc = and(eq(agentReporters.userId, userId), eq(agentReporters.machine, machine));
        // Its tasks go with it (agent_tasks' foreign key).
        const reporters = await tx
          .delete(agentReporters)
          .where(and(pc, lt(agentReporters.reportedAt, offlineBefore)))
          .returning({ machine: agentReporters.machine });
        if (!reporters.length) {
          const [still] = await tx.select({ machine: agentReporters.machine }).from(agentReporters).where(pc);
          if (still) throw new StillReporting();
        }
        // With its row deleted, a report of this PC waits on that row (storeReport's upsert) until this
        // commits: every span goes, a later one from a clock gone back included. With no row to wait on,
        // only the spans ended before it went offline: a report landing now keeps its new sample.
        const thisPc = and(eq(agentSpans.userId, userId), eq(agentSpans.machine, machine));
        const spans = await tx
          .delete(agentSpans)
          .where(reporters.length ? thisPc : and(thisPc, lt(agentSpans.untilAt, offlineBefore)))
          .returning({ id: agentSpans.id });
        if (reporters.length || spans.length) forgotten = true;
      }
      return forgotten ? 'forgotten' : 'unknown';
    });
  } catch (err) {
    if (err instanceof StillReporting) return 'online';
    throw err;
  }
}

const { paths: _paths, ...taskColumns } = getTableColumns(agentTasks);

/** The tasks' changed paths, by person, PC and task: collisions read them, nothing else (src/widgets/collisions.ts). */
export async function loadTaskPaths(db: Db) {
  return db
    .select({ login: users.login, machine: agentTasks.machine, name: agentTasks.name, paths: agentTasks.paths })
    .from(agentTasks)
    .innerJoin(users, eq(users.githubId, agentTasks.userId))
    .where(sql`jsonb_array_length(coalesce(${agentTasks.paths}, '[]'::jsonb)) > 0`);
}

/**
 * For the snapshot: each reporter with its owner's login, and its tasks (none: a row with `task` null).
 * Raw: its sessions' Remote Control ids are still there, for loadAgentRows to take out.
 */
export async function loadAgentTasks(db: Db) {
  return db
    .select({
      login: users.login,
      machine: agentReporters.machine,
      reportedAt: agentReporters.reportedAt,
      sessions: agentReporters.sessions,
      hook: agentReporters.hook,
      rulesBehind: agentReporters.rulesBehind,
      // Its changed paths never: collisions alone read them (loadTaskPaths).
      task: taskColumns,
    })
    .from(agentReporters)
    .innerJoin(users, eq(users.githubId, agentReporters.userId))
    .leftJoin(
      agentTasks,
      and(eq(agentTasks.userId, agentReporters.userId), eq(agentTasks.machine, agentReporters.machine)),
    );
}
