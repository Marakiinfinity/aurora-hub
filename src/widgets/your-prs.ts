// A contributor's own work on Contribute, explained in their words: each
// open PR of theirs grouped by whose move it is, with its status in one
// plain sentence and a progress track (src/domain/plain-words.ts); the
// description only when the check finds it incomplete; with a reporter
// (opt-in), the PR their agent is on, their waiting Claude sessions and
// their machines; their review slots. Each PR is placed as their work places
// it (authorPlace, ./my-work.ts), so Contribute and Today never disagree.
// No team-only term: no lane, stage or profile. Pure, for the tests: the
// snapshot is the one the reader's access scopes.

import { placeOf } from '../domain/pipeline.js';
import { askedForSteps, DESCRIPTION_LABEL, descriptionProblems } from '../domain/pr-description.js';
import { byCreated, PR_SLOT_LIMIT } from '../domain/pr-slots.js';
import { WORKFLOW_LOGINS } from '../domain/pr-state.js';
import { isOutside, type PrView, prView, type Snapshot, type SnapshotPr, slotItem } from './model.js';
import { authorPlace, type ReasonCode, type TodaySession } from './my-work.js';
import { OFFLINE_MS, waitingSessions } from './work.js';

/** Whose move it is: theirs, the team's, a review slot's, or nobody's yet. */
export type PrGroup = 'you' | 'team' | 'line' | 'parked';
export const PR_GROUPS: readonly PrGroup[] = ['you', 'team', 'line', 'parked'];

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
  /**
   * They have contributed before: GitHub calls the author of one of their PRs
   * a contributor (or a member), or the route finds a merged PR of theirs.
   * The first-time guide folds.
   */
  merged: boolean;
  /** The repository on GitHub, for the guide's links; null before the first sync. */
  repo: { url: string; defaultBranch: string } | null;
}

const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();
const hasLabel = (p: SnapshotPr, l: string) => p.labels.some((x) => x.toLowerCase() === l);
const names = (list: string[]) =>
  list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
const after = (a: string | null | undefined, b: string) => !!a && Date.parse(a) > Date.parse(b);
/** GitHub's word for an author who has had a PR merged here before, or is in the organisation. */
const CONTRIBUTED = new Set(['CONTRIBUTOR', 'COLLABORATOR', 'MEMBER', 'OWNER']);

const GROUP: Partial<Record<ReasonCode, PrGroup>> = {
  'ci-failed': 'you',
  'changes-asked': 'you',
  conflict: 'you',
  'in-review': 'team',
  'runs-pending': 'team',
  'awaits-decision': 'team',
  'awaits-founder': 'team',
  ready: 'team',
  'merge-queue': 'team',
  slot: 'line',
  draft: 'parked',
  'on-hold': 'parked',
};

export function buildYourWork(login: string, snap: Snapshot): YourWork {
  const now = new Date(snap.computedAt);
  const online = (reportedAt: string) => now.getTime() - Date.parse(reportedAt) < OFFLINE_MS;
  const mine = snap.prs.filter((p) => !p.isBot && same(p.author, login));

  // Their review slots, as the Review slots workflow counts them: open PRs that are not drafts nor on hold.
  const items = mine.map(slotItem).filter((i) => !i.draft && !i.onHold);
  const waiting = items
    .filter((i) => i.waiting)
    .sort(byCreated)
    .map((i) => i.number);
  const slots = mine.some(isOutside)
    ? { inReview: items.filter((i) => !i.waiting).length, limit: PR_SLOT_LIMIT, waiting }
    : null;

  // The last review per PR from someone else: not the author's own, not a bot's.
  const lastReview = new Map<number, { author: string; at: string; askedChanges: boolean }>();
  const authorOf = new Map(mine.map((p) => [p.number, p.author]));
  for (const r of snap.reviewsPosted ?? []) {
    if (
      !authorOf.has(r.pr) ||
      same(authorOf.get(r.pr), r.author) ||
      r.author.toLowerCase().endsWith('[bot]') ||
      // The PR description workflow's changes requested: its review comments count, it is no reviewer.
      WORKFLOW_LOGINS.includes(r.author.toLowerCase())
    )
      continue;
    const seen = lastReview.get(r.pr);
    if (!seen || after(r.at, seen.at))
      lastReview.set(r.pr, { author: r.author, at: r.at, askedChanges: !!r.askedChanges });
  }

  // Their agent is on a PR when a task of theirs, on a machine reporting now, is on its branch.
  const agentOn = new Map<string, string>();
  for (const row of snap.agents)
    if (same(row.login, login) && row.task?.branch && online(row.reportedAt) && !agentOn.has(row.task.branch))
      agentOn.set(row.task.branch, row.machine);

  const status = (reason: ReasonCode, p: SnapshotPr): ExplainedPr['status'] => {
    const s = (lead: string, at: string | null = null, then = '') => ({ lead, at, then });
    const review = lastReview.get(p.number);
    const reviewing = p.reviewing ?? [];
    switch (reason) {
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
        if (review?.askedChanges && after(p.state.lastAuthoredCommitAt, review.at))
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
      case 'awaits-founder':
        return s(
          `Approved${review ? ` by ${review.author}` : ''}`,
          p.reviewedAt ?? review?.at ?? null,
          ': a founder approves it on GitHub next',
        );
      case 'ready':
        return s(
          `Approved${review ? ` by ${review.author}` : ''}`,
          p.reviewedAt ?? review?.at ?? null,
          ': waiting to be merged',
        );
      case 'merge-queue':
        if (p.state.queue.state === 'Blocked') return s('Stuck in the merge queue: a maintainer looks into it');
        if (p.state.queue.state === 'Auto') return s('Set to merge on its own once GitHub allows it');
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

  // The steps done of Opened, Checks, Review, Ready, Merged, and whose the next one is.
  const track = (reason: ReasonCode, p: SnapshotPr): ExplainedPr['track'] => {
    const checked = p.state.ci.state === 'Ok' ? 2 : 1;
    switch (reason) {
      case 'ci-failed':
        return { done: 1, now: 'you' };
      case 'conflict':
        return { done: checked, now: 'you' };
      case 'runs-pending':
        return { done: 1, now: 'team' };
      case 'changes-asked':
        return { done: 2, now: 'you' };
      case 'in-review':
        return p.state.ci.state === 'Run' ? { done: 1, now: 'team' } : { done: 2, now: 'team' };
      case 'awaits-decision':
        return { done: 2, now: 'team' };
      // Reviewed: a founder's approval is left before the merge.
      case 'awaits-founder':
        return { done: 3, now: 'team' };
      case 'slot':
        return { done: checked, now: 'line' };
      // Approved: what is left is the merge.
      case 'ready':
      case 'merge-queue':
        return { done: 4, now: 'team' };
      default:
        return { done: 1, now: null };
    }
  };

  const explained = mine.map((p) => {
    const { reason } = authorPlace(p, now);
    // The label is the check's word; its rules say what it is about (nothing once fixed, until the label goes).
    const missing =
      hasLabel(p, DESCRIPTION_LABEL) && !p.isDraft && p.body != null
        ? descriptionProblems(p.body, askedForSteps(p.createdAt)).map((x) => x.part)
        : [];
    return {
      pr: prView(p),
      group: GROUP[reason] ?? 'team',
      reason,
      status: status(reason, p),
      track: track(reason, p),
      description: missing.length ? missing : null,
      agent: p.headRef ? (agentOn.get(p.headRef) ?? null) : null,
      openedAt: p.createdAt ?? null,
      // Within a group, the longest waiting first; in line, in the order they come back.
      order: reason === 'slot' ? String(waiting.indexOf(p.number)).padStart(4, '0') : (placeOf(p, now).since ?? ''),
    };
  });
  explained.sort(
    (a, b) =>
      PR_GROUPS.indexOf(a.group) - PR_GROUPS.indexOf(b.group) ||
      a.order.localeCompare(b.order) ||
      a.pr.number - b.pr.number,
  );

  // Their Claude sessions waiting for them, on a machine reporting now, the oldest first.
  const prTitle = new Map(snap.prs.map((p) => [p.number, p.title]));
  const sessions = waitingSessions(snap.agents)
    .filter((w) => same(w.login, login) && online(w.reportedAt))
    .sort((a, b) => (a.since ?? '').localeCompare(b.since ?? ''))
    .map((w) => ({
      machine: w.machine,
      task: w.task,
      waitingFor: w.waitingFor,
      startedAt: w.startedAt,
      pr: w.pr && prTitle.has(w.pr) ? { number: w.pr, title: prTitle.get(w.pr) as string } : null,
      since: w.since,
    }));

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
    if (after(row.reportedAt, m.reportedAt)) m.reportedAt = row.reportedAt;
    m.online = online(m.reportedAt);
    if (row.task) m.tasks.push(row.task.name);
    if ([...(row.sessions ?? []), ...(row.task?.sessions ?? [])].some((x) => x.state === 'working')) m.working = true;
    machines.set(row.machine, m);
  }
  // A machine gone quiet runs nothing now.
  for (const m of machines.values()) if (!m.online) m.working = false;

  return {
    prs: explained.map(({ order: _, ...e }) => e),
    sessions,
    machines: [...machines.values()].sort((a, b) => a.machine.localeCompare(b.machine)),
    slots,
    merged: mine.some((p) => CONTRIBUTED.has((p.authorAssociation ?? '').toUpperCase())),
    repo: snap.repo
      ? { url: `https://github.com/${snap.repo.owner}/${snap.repo.name}`, defaultBranch: snap.repo.defaultBranch }
      : null,
  };
}
