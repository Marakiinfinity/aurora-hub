// The releases' plans (src/showcase/plan.ts), kept in the Hub's database:
// an editor's suggestion asked for, and the plan accepted. Nothing here
// reaches GitHub.

import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { showcaseReleasePlans } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import type { ReleasePlan, StoredPlan } from '../widgets/showcase.js';

export async function loadPlans(db: Db): Promise<Map<string, StoredPlan>> {
  const rows = await db.select().from(showcaseReleasePlans);
  return new Map(
    rows.map((r) => [
      r.release,
      {
        suggestion: r.suggestion ?? null,
        suggestedBy: r.suggestedBy,
        suggestedAt: r.suggestedAt ? iso(r.suggestedAt) : null,
        accepted: r.accepted ?? null,
        acceptedBy: r.acceptedBy,
        acceptedAt: r.acceptedAt ? iso(r.acceptedAt) : null,
      },
    ]),
  );
}

/** Keeps a release's new suggestion; the plan accepted, if any, stays as it is. */
export async function saveSuggestion(db: Db, release: string, plan: ReleasePlan, by: string, now = new Date()) {
  const row = { suggestion: plan, suggestedBy: by.toLowerCase(), suggestedAt: now.toISOString() };
  await db
    .insert(showcaseReleasePlans)
    .values({ release, ...row })
    .onConflictDoUpdate({ target: showcaseReleasePlans.release, set: row });
}

/**
 * Accepts a release's suggestion, the one the editor read (`suggestedAt`),
 * with the headline as they wrote it: its highlights and order become
 * everyone's. 'none' with no suggestion; 'changed' when another was asked
 * for meanwhile.
 */
export async function acceptPlan(
  db: Db,
  release: string,
  headline: string,
  suggestedAt: string,
  by: string,
  now = new Date(),
): Promise<true | 'none' | 'changed'> {
  const [row] = await db.select().from(showcaseReleasePlans).where(eq(showcaseReleasePlans.release, release));
  if (!row?.suggestion || !row.suggestedAt) return 'none';
  if (iso(row.suggestedAt) !== suggestedAt) return 'changed';
  await db
    .update(showcaseReleasePlans)
    .set({
      accepted: { headline, highlights: row.suggestion.highlights, order: row.suggestion.order },
      acceptedBy: by.toLowerCase(),
      acceptedAt: now.toISOString(),
    })
    .where(eq(showcaseReleasePlans.release, release));
  return true;
}

/** Dismisses a release's suggestion, the plan accepted kept. False with none. */
export async function dismissSuggestion(db: Db, release: string) {
  const [row] = await db.select().from(showcaseReleasePlans).where(eq(showcaseReleasePlans.release, release));
  if (!row?.suggestion) return false;
  if (!row.accepted) return dropPlan(db, release);
  await db
    .update(showcaseReleasePlans)
    .set({ suggestion: null, suggestedBy: null, suggestedAt: null })
    .where(eq(showcaseReleasePlans.release, release));
  return true;
}

/** Drops a release's plan, suggested and accepted: back to the newest merge first. False with none. */
export async function dropPlan(db: Db, release: string) {
  const gone = await db
    .delete(showcaseReleasePlans)
    .where(eq(showcaseReleasePlans.release, release))
    .returning({ release: showcaseReleasePlans.release });
  return gone.length > 0;
}
