// A session's briefing (docs/reporter.md, "Briefing"): for each task of one
// PC, where its PR and issues stand on the Hub, in lines the reporter's
// hook (the desktop app's or hub-reporter.ps1's) adds to Claude's context when a session starts (and the new ones at
// each prompt). Only the Hub's own words: a number, a subject and the next
// step of the person's work item (./widgets/agent-today.ts NEXT_STEP), a
// login, and the plain paths of files a collision shares (./widgets/collisions.ts);
// never a title, a comment or any other text from GitHub, which anyone may
// write and Claude would read. Pure.

import { NEXT_STEP } from '../widgets/agent-today.js';
import { peopleWords, sharedOf } from '../widgets/collisions.js';
import { heldIssues, taskTargets } from '../widgets/live-agents.js';
import type { Snapshot } from '../widgets/model.js';
import type { MyWork, WorkItem } from '../widgets/my-work.js';

/** A briefing's lines at most: the first, in the work's order (act first). */
export const MAX_LINES = 10;

export interface BriefingTask {
  /** The worktree's folder name, as the report sent it. */
  name: string;
  lines: string[];
}

export interface Briefing {
  at: string;
  tasks: BriefingTask[];
}

/**
 * The person's own work on the task: never a maintainer's merge, a planner's
 * triage or a review of someone else's, which are their human's to decide
 * and which a line in Claude's context might pass for an order.
 */
const OWN = new Set<WorkItem['relation']>(['author', 'assignee', 'claimer', 'qa']);

/** A GitHub login, or nothing: the only name a line carries. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A path a line may name: plain, no space (another person's PC sent it). */
const PLAIN_PATH = /^[A-Za-z0-9._+@\-/]{1,200}$/;
/** The shared files a line names, at most. */
const LINE_PATHS = 5;

/**
 * "This task: bo is on #904 too, and changes src/hud.rs too: agree …": whom
 * the task runs into, everyone in one line ("bo, cy and 29 others change …").
 */
function collisionLine(i: WorkItem): string | null {
  const list = (i.collisions ?? []).filter((c) => LOGIN.test(c.with));
  if (!list.length) return null;
  const one = list.length === 1;
  const { issues, paths, pathCount } = sharedOf(list);
  const named = paths.filter((p) => PLAIN_PATH.test(p)).slice(0, LINE_PATHS);
  const more = pathCount - named.length;
  const on = issues.length ? `${one ? 'is' : 'are'} on ${issues.map((n) => `#${n}`).join(', ')} too` : null;
  const files = named.length
    ? `${one ? 'changes' : 'change'} ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''} too`
    : pathCount
      ? `${one ? 'changes' : 'change'} ${pathCount} of the same files`
      : null;
  if (!on && !files) return null;
  return `This task: ${peopleWords(list.map((c) => c.with))} ${[on, files].filter(Boolean).join(', and ')}: agree with your human on who changes what before going on`;
}

function line(i: WorkItem): string | null {
  // The session item is the session itself: it knows it waits.
  if (i.kind === 'session' || !OWN.has(i.relation)) return null;
  if (i.reason === 'collision') return collisionLine(i);
  const subject = i.pr ? `PR #${i.pr.number}` : i.issue ? `Issue #${i.issue.number}` : 'This task';
  const by = i.reason === 'qa-failed' && i.report?.by && LOGIN.test(i.report.by) ? ` (tested by ${i.report.by})` : '';
  return `${subject}: ${NEXT_STEP[i.reason]}${by}`;
}

/**
 * The briefing of `login`'s tasks on `machine`: each with the lines of their
 * work items on its PR, its PR's issues, or the issue its branch names
 * (./widgets/live-agents.ts taskTargets), and the items about the task itself.
 */
export function buildBriefing(work: MyWork, snap: Snapshot, login: string, machine: string): Briefing {
  const l = login.toLowerCase();
  const open = snap.prs.filter((p) => !p.isBot);
  const issueNumbers = new Set(snap.issues.map((i) => i.number));
  const held = heldIssues(snap.issues, snap.claims);
  const tasks: BriefingTask[] = [];
  for (const row of snap.agents) {
    const t = row.task;
    if (!t || row.login.toLowerCase() !== l || row.machine !== machine) continue;
    // Its PR, that PR's issues, the issue its branch names, or one they hold its sessions read on the Hub.
    const { pr, issues } = taskTargets(t, row.login, open, issueNumbers, held);
    const on = (i: WorkItem) =>
      (pr != null && i.pr?.number === pr) ||
      (!!i.issue && issues.includes(i.issue.number)) ||
      i.tasks.some((x) => x.machine === machine && x.name === t.name);
    const lines: string[] = [];
    for (const i of work.items) {
      if (!on(i)) continue;
      const text = line(i);
      if (text && !lines.includes(text)) lines.push(text);
      if (lines.length >= MAX_LINES) break;
    }
    tasks.push({ name: t.name, lines });
  }
  return { at: snap.computedAt, tasks };
}
