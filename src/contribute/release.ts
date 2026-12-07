// The release of a quiet claim (docs/writes.md): with `writes.claims` on,
// a claim nothing has moved on for QUIET_RELEASE_DAYS
// (src/widgets/quiet-claims.ts) is let go by the Hub itself, with a comment
// on the issue saying so, posted as the App, then what the claim wrote on
// GitHub undone (the assignment, the In progress).

import type { Db } from '../db/client.js';
import { QUIET_RELEASE_DAYS, QUIET_RELEASE_NOTE } from '../domain/contribute.js';
import { HUB } from '../github/write-queue.js';
import type { Snapshot } from '../widgets/model.js';
import { claimsToRelease } from '../widgets/quiet-claims.js';
import { type ClaimWrites, releaseClaim } from './store.js';

/** Releases the claims of `snap` quiet past their time; the issues they were on. */
export async function releaseQuietClaims(
  db: Db,
  snap: Snapshot,
  writes: ClaimWrites,
  now: Date = new Date(),
): Promise<number[]> {
  const released: number[] = [];
  for (const c of claimsToRelease(snap, now)) {
    const gone = await releaseClaim(db, c.number, HUB, true, {
      ...writes,
      // The claim the snapshot saw, not one made since.
      whose: c.login,
      note: QUIET_RELEASE_NOTE,
      why: `released ${c.login}'s claim of #${c.number}, quiet for ${QUIET_RELEASE_DAYS} days`,
    });
    if (gone) released.push(c.number);
  }
  return released;
}
