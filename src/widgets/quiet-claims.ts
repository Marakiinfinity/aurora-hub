// Claims gone quiet (docs/dashboard.md, docs/writes.md): nothing has moved
// on the issue since the claim (its last update, the claim itself, a merged
// PR naming it, or the claimer's own task on it moving on their reporter:
// ./live-agents.ts), no open PR names it, and it isn't an epic, waiting for
// its test or its reporter (a `Refs #n` PR merged: the claimer's turn is
// over until they answer), or Done.
// Planners are told once one is quiet for staleDays (my-work's
// claim-quiet); with `writes.claims` on, the Hub releases it once quiet for
// QUIET_RELEASE_DAYS, and the claimer sees when on Contribute.

import type { IssueClaim } from '../domain/contribute.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { TO_TEST } from '../domain/qa-runs.js';
import { FOR_REPORTER } from '../domain/reporter.js';
import { isEpic } from './epics.js';
import { heldIssues, taskActivityByIssue } from './live-agents.js';
import type { Snapshot } from './model.js';

const DAY_MS = 86_400_000;

export interface ClaimActivity {
  claim: IssueClaim;
  /** When anything last moved on it: its issue's last update, the claim, a PR naming it merging, or the claimer's task on it, the latest. */
  since: string;
  /** When the Hub releases it if nothing moves: null when it doesn't release claims. */
  releaseAt: string | null;
}

/** Each claim that can go quiet, with when it last moved; its quiet time is the reader's to measure. */
export function claimActivity(snap: Snapshot): ClaimActivity[] {
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const boardOf = new Map(snap.board.map((b) => [b.number, b]));
  const closing = new Set(snap.prs.filter((p) => !p.isBot).flatMap(linkedIssues));
  // A `Refs #n` PR merged leaves its issue open: its merge is the claim moving.
  const mergedAt = new Map<number, string>();
  for (const p of snap.assignedMerged ?? [])
    for (const n of p.issues) if ((mergedAt.get(n) ?? '') < p.mergedAt) mergedAt.set(n, p.mergedAt);
  const tasks = taskActivityByIssue({
    ...snap,
    issueNumbers: new Set(snap.issues.map((i) => i.number)),
    held: heldIssues(snap.issues, snap.claims),
  });
  const out: ClaimActivity[] = [];
  for (const c of snap.claims ?? []) {
    const b = boardOf.get(c.number);
    const i = issueOf.get(c.number);
    if (
      !i ||
      isEpic(i) ||
      closing.has(c.number) ||
      (b && (b.boardStatus === TO_TEST || b.boardStatus === FOR_REPORTER || b.boardStatus === 'Done'))
    )
      continue;
    const worked = tasks.get(c.number)?.get(c.login.toLowerCase());
    const since = [b?.updatedAt ?? i.updatedAt, mergedAt.get(c.number), worked].reduce<string>(
      (a, t) => (t && Date.parse(t) > Date.parse(a) ? t : a),
      c.at,
    );
    const releaseAt = snap.releaseDays ? new Date(Date.parse(since) + snap.releaseDays * DAY_MS).toISOString() : null;
    out.push({ claim: c, since, releaseAt });
  }
  return out;
}

/** The claims the Hub releases now: quiet past their release time. */
export function claimsToRelease(snap: Snapshot, now: Date): IssueClaim[] {
  return claimActivity(snap)
    .filter((a) => a.releaseAt && Date.parse(a.releaseAt) <= now.getTime())
    .map((a) => a.claim);
}
