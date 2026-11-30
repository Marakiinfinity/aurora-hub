// A contributor's own work on Contribute, explained in their words: each
// open PR of theirs grouped by whose move it is, with its status in one
// plain sentence and a progress track; the description only when the check
// finds it incomplete; with a reporter (opt-in), the PR their agent is on,
// their waiting Claude sessions and their machines; their review slots.
// The PRs' places come from the work engine (./my-work.ts), so Contribute
// and Today never disagree. No team-only term: no lane, stage or profile.
// Pure, for the tests: the snapshot is the one the reader's access scopes.

import { DESCRIPTION_LABEL, descriptionProblems } from '../domain/pr-description.js';
import { byCreated, PR_SLOT_LIMIT } from '../domain/pr-slots.js';
import { isOutside, type PrView, type Snapshot, type SnapshotPr, slotItem } from './model.js';
import { buildMyWork, type ReasonCode, type TodaySession, type WorkItem } from './my-work.js';
import { OFFLINE_MS } from './work.js';

/** Whose move it is: theirs, the team's, a review slot's, or nobody's yet. */
export type PrGroup = 'you' | 'team' | 'line' | 'parked';
export const PR_GROUPS: readonly PrGroup[] = ['you', 'team', 'line', 'parked'];

/** The progress track's steps: Opened, Checks, Review, Ready, Merged. */
export const TRACK = ['Opened', 'Checks', 'Review', 'Ready', 'Merged'] as const;

export interface ExplainedPr {
  pr: PrView;
  group: PrGroup;
  reason: ReasonCode;
  /** The status in one sentence: `lead`, then the time `at` (when there is one), then `then`. */
  status: { lead: string; at: string | null; then: string };
  /** The steps done, and whose the next one is (null: nobody's yet, a draft or on hold). */
  track: { done: number; now: 'you' | 'team' | 'line' | null };
  /** The parts of the description the check finds missing, while it carries `needs-description`; null otherwise. */
  description: string[] | null;
  /** The machine where a task of theirs is on its branch: their agent is on it (a reporter's, opt-in). */
  agent: string | null;
  openedAt: string | null;
}

export interface YourMachine {
  machine: string;
  online: boolean;
  reportedAt: string;
  /** Their tasks on it (worktrees), by name. */
  tasks: string[];
  /** A Claude session is running a turn on it. */
  working: boolean;
}

export interface YourWork {
  prs: ExplainedPr[];
  /** Their Claude sessions waiting for them (a reporter's, opt-in), the oldest first. */
  sessions: (TodaySession & { since: string | null })[];
  /** Their machines with a reporter: empty without one. */
  machines: YourMachine[];
  /** Their review slots, when their PRs take them (an outside contributor's); null otherwise. */
  slots: { inReview: number; limit: number; waiting: number[] } | null;
  /** They have a merged PR: the first-time guide folds. Set by the route, which reads every merge. */
  merged: boolean;
  /** The repository on GitHub, for the guide's links; null before the first sync. */
  repo: { url: string; defaultBranch: string } | null;
}

const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
const hasLabel = (p: SnapshotPr, l: string) => p.labels.some((x) => x.toLowerCase() === l);
const names = (list: string[]) =>
  list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;

const GROUP: Partial<Record<ReasonCode, PrGroup>> = {
  'ci-failed': 'you',
  'changes-asked': 'you',
  conflict: 'you',
  'in-review': 'team',
  'runs-pending': 'team',
  'awaits-decision': 'team',
  ready: 'team',
  'merge-queue': 'team',
  slot: 'line',
  draft: 'parked',
  'on-hold': 'parked',
};

export function buildYourWork(login: string, roles: readonly string[], snap: Snapshot): YourWork {
  const now = new Date(snap.computedAt);
  const work = buildMyWork(login, snap, { roles });
  const byNumber = new Map(snap.prs.map((p) => [p.number, p]));
  const mine = snap.prs.filter((p) => !p.isBot && same(p.author, login));

  // Their review slots, as the Review slots workflow counts them: open PRs that are not drafts nor on hold.
  const outside = mine.some(isOutside);
  const items = mine.map(slotItem).filter((i) => !i.draft && !i.onHold);
  const waiting = items
    .filter((i) => i.waiting)
    .sort(byCreated)
    .map((i) => i.number);
  const slots = outside ? { inReview: items.filter((i) => !i.waiting).length, limit: PR_SLOT_LIMIT, waiting } : null;

  // Their last review per PR, from their side: who reviewed it, and whether changes were asked.
  const lastReview = new Map<number, { author: string; at: string; askedChanges: boolean }>();
  for (const r of snap.reviewsPosted ?? []) {
    const seen = lastReview.get(r.pr);
    if (!seen || r.at > seen.at) lastReview.set(r.pr, { author: r.author, at: r.at, askedChanges: !!r.askedChanges });
  }

  const status = (item: WorkItem, p: SnapshotPr): ExplainedPr['status'] => {
    const s = (lead: string, at: string | null = null, then = '') => ({ lead, at, then });
    const review = lastReview.get(p.number);
    const reviewing = p.reviewing ?? [];
    switch (item.reason) {
      case 'ci-failed':
        return s(`Checks failed${p.state.ci.failedContext ? ` on ${p.state.ci.failedContext}` : ''}: push a fix`);
      case 'changes-asked':
        return review?.askedChanges
          ? s(`${review.author} asked for changes`, p.askedAt ?? review.at, ': push a fix, and it goes back to them')
          : s('Changes were asked', p.askedAt ?? null, ': push a fix, and it goes back for a review');
      case 'conflict':
        return s('It conflicts with the main branch: merge main into it, or rebase, and push');
      case 'in-review':
        if (reviewing.length) return s(`${names(reviewing)} ${reviewing.length > 1 ? 'are' : 'is'} reviewing it now`);
        // They answered the changes asked: the PR goes back to that reviewer.
        if (review?.askedChanges && (p.state.lastAuthoredCommitAt ?? '') > review.at)
          return s(`You answered the changes asked: back in ${review.author}'s queue`);
        if (p.state.ci.state === 'Run') return s('Its checks are running');
        return s('Waiting for a review');
      case 'runs-pending':
        return s('Its checks wait for a maintainer to let them run: nothing to do on your side');
      case 'awaits-decision':
        return s(
          `${review ? review.author : 'A reviewer'} reviewed it`,
          p.reviewedAt ?? review?.at ?? null,
          ': a maintainer looks at the remarks next',
        );
      case 'ready':
        return s(
          `Approved${review ? ` by ${review.author}` : ''}`,
          p.reviewedAt ?? review?.at ?? null,
          ': waiting to be merged',
        );
      case 'merge-queue':
        return s('In the merge queue: GitHub merges it once its checks pass');
      case 'slot': {
        const ahead = waiting.indexOf(p.number);
        return s(
          `Waiting for a review slot: ${ahead > 0 ? `${ahead} ahead of you` : 'next in line'}. It comes back on its own`,
        );
      }
      case 'draft':
        return s('A draft: mark it ready for review when it is done');
      default:
        return s('On hold');
    }
  };

  const track = (item: WorkItem, p: SnapshotPr): ExplainedPr['track'] => {
    switch (item.reason) {
      case 'ci-failed':
      case 'conflict':
        return { done: 1, now: 'you' };
      case 'runs-pending':
        return { done: 1, now: 'team' };
      case 'changes-asked':
        return { done: 2, now: 'you' };
      case 'in-review':
        return p.state.ci.state === 'Run' ? { done: 1, now: 'team' } : { done: 2, now: 'team' };
      case 'awaits-decision':
        return { done: 2, now: 'team' };
      case 'slot':
        return { done: 2, now: 'line' };
      case 'ready':
        return { done: 3, now: 'team' };
      case 'merge-queue':
        return { done: 4, now: 'team' };
      default:
        return { done: 1, now: null };
    }
  };

  const explained: ExplainedPr[] = [];
  for (const item of work.items) {
    if (item.kind !== 'pr' || item.relation !== 'author' || !item.pr) continue;
    const p = byNumber.get(item.pr.number);
    const group = GROUP[item.reason];
    if (!p || !group) continue;
    // The label is the check's word; its rules say what it is about (nothing once fixed, until the label goes).
    const missing =
      hasLabel(p, DESCRIPTION_LABEL) && !p.isDraft && p.body != null
        ? descriptionProblems(p.body).map((x) => x.part)
        : [];
    explained.push({
      pr: item.pr,
      group,
      reason: item.reason,
      status: status(item, p),
      track: track(item, p),
      description: missing.length ? missing : null,
      agent: item.tasks[0]?.machine ?? null,
      openedAt: p.createdAt ?? null,
    });
  }
  // Grouped, each group in the work engine's order.
  explained.sort((a, b) => PR_GROUPS.indexOf(a.group) - PR_GROUPS.indexOf(b.group));

  const sessions = work.items
    .filter((i) => i.kind === 'session' && i.session)
    .map((i) => ({ ...(i.session as TodaySession), since: i.since }));

  const machines = new Map<string, YourMachine>();
  for (const row of snap.agents) {
    if (!same(row.login, login)) continue;
    const m = machines.get(row.machine) ?? {
      machine: row.machine,
      online: false,
      reportedAt: row.reportedAt,
      tasks: [],
      working: false,
    };
    if (row.reportedAt > m.reportedAt) m.reportedAt = row.reportedAt;
    m.online = now.getTime() - Date.parse(m.reportedAt) < OFFLINE_MS;
    if (row.task) m.tasks.push(row.task.name);
    if ([...(row.sessions ?? []), ...(row.task?.sessions ?? [])].some((x) => x.state === 'working')) m.working = true;
    machines.set(row.machine, m);
  }

  return {
    prs: explained,
    sessions,
    machines: [...machines.values()].sort((a, b) => a.machine.localeCompare(b.machine)),
    slots,
    merged: false,
    repo: snap.repo
      ? { url: `https://github.com/${snap.repo.owner}/${snap.repo.name}`, defaultBranch: snap.repo.defaultBranch }
      : null,
  };
}
