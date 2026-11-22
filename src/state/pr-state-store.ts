// Rebuilds each open PR's domain input from the raw tables, classifies it
// with src/domain/pr-state.ts and stores the result in pr_state.

import { and, asc, desc, eq, inArray, notInArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { checkRollups, mergeQueueEntries, prComments, prCommits, prState, pullRequests } from '../db/schema.js';
import { type CheckContext, classify, type PrInput, type PrState } from '../domain/pr-state.js';

/** JSON with sorted keys: jsonb gives keys back in its own order. */
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  );
}

/** Postgres text timestamps ("2026-11-20 10:00:00+00") to ISO 8601. */
export function iso(v: string): string;
export function iso(v: string | null): string | null;
export function iso(v: string | null): string | null {
  if (!v) return null;
  const d = new Date(/[+-]\d\d$/.test(v) ? `${v.replace(' ', 'T')}:00` : v.replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? v : d.toISOString();
}

export async function loadPrInput(db: Db, repoId: number, number: number): Promise<PrInput | null> {
  const [pr] = await db
    .select()
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, number)));
  if (!pr) return null;

  const [rollupRow] = pr.headSha
    ? await db
        .select()
        .from(checkRollups)
        .where(and(eq(checkRollups.repoId, repoId), eq(checkRollups.sha, pr.headSha)))
    : [];
  const [queue] = await db
    .select()
    .from(mergeQueueEntries)
    .where(and(eq(mergeQueueEntries.repoId, repoId), eq(mergeQueueEntries.prNumber, number)));
  const commits = await db
    .select()
    .from(prCommits)
    .where(and(eq(prCommits.repoId, repoId), eq(prCommits.prNumber, number)))
    .orderBy(asc(prCommits.position));
  // The last 10 comments, oldest first, as prs.ps1 reads them.
  const comments = (
    await db
      .select()
      .from(prComments)
      .where(and(eq(prComments.repoId, repoId), eq(prComments.prNumber, number)))
      .orderBy(desc(prComments.createdAt), desc(prComments.id))
      .limit(10)
  ).reverse();

  const contexts: CheckContext[] = (rollupRow?.contexts ?? []).map((c) =>
    c.kind === 'CheckRun'
      ? { kind: 'CheckRun', name: c.name, status: c.status, conclusion: c.conclusion, startedAt: c.startedAt }
      : { kind: 'StatusContext', context: c.context, state: c.state },
  );

  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    author: pr.authorLogin,
    isDraft: pr.isDraft,
    labels: pr.labels,
    rollup: rollupRow?.state ? { state: rollupRow.state, contexts } : null,
    // An entry from an `enqueued` webhook has no position until the refresh.
    mergeQueueEntry: queue
      ? { position: queue.position ?? 0, state: queue.state ?? '', enqueuedAt: iso(queue.enqueuedAt) ?? '' }
      : null,
    autoMergeRequested: pr.autoMerge,
    headCommittedAt: iso(pr.headCommittedAt),
    commits: commits.map((c) => ({ committedAt: iso(c.committedAt), parentCount: c.parentCount })),
    comments: comments.map((c) => ({ body: c.body, createdAt: iso(c.createdAt) })),
    reviewDecision: pr.reviewDecision,
    updatedAt: iso(pr.updatedAt),
  };
}

/**
 * Recomputes pr_state for the given PRs (all open ones when omitted) and
 * drops it for PRs that are no longer open. Returns the states that changed.
 */
export async function recomputePrStates(
  db: Db,
  repoId: number,
  hiddenLabels: string[],
  numbers?: number[],
): Promise<PrState[]> {
  const open = await db
    .select({ number: pullRequests.number })
    .from(pullRequests)
    .where(
      and(
        eq(pullRequests.repoId, repoId),
        eq(pullRequests.state, 'open'),
        numbers ? inArray(pullRequests.number, numbers.length ? numbers : [-1]) : undefined,
      ),
    );
  const openNumbers = open.map((r) => r.number);

  const changed: PrState[] = [];
  for (const n of openNumbers) {
    const input = await loadPrInput(db, repoId, n);
    if (!input) continue;
    const state = classify(input, hiddenLabels);
    const [before] = await db
      .select({ state: prState.state })
      .from(prState)
      .where(and(eq(prState.repoId, repoId), eq(prState.prNumber, n)));
    if (before && stableJson(before.state) === stableJson(state)) continue;
    await db
      .insert(prState)
      .values({ repoId, prNumber: n, state })
      .onConflictDoUpdate({
        target: [prState.repoId, prState.prNumber],
        set: { state, computedAt: new Date().toISOString() },
      });
    changed.push(state);
  }

  // Closed or merged since: their state goes.
  const closedScope = numbers ? numbers.filter((n) => !openNumbers.includes(n)) : null;
  if (closedScope === null) {
    await db
      .delete(prState)
      .where(
        and(eq(prState.repoId, repoId), openNumbers.length ? notInArray(prState.prNumber, openNumbers) : undefined),
      );
  } else if (closedScope.length) {
    await db.delete(prState).where(and(eq(prState.repoId, repoId), inArray(prState.prNumber, closedScope)));
  }
  return changed;
}
