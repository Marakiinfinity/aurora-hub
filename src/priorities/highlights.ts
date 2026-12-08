// The issues and PRs the planners highlight (src/domain/priorities.ts
// `Highlight`): set and removed from the rows and the Team page, each change
// a line in the Team page's history; a highlight whose issue closed, or whose
// PR merged or closed, goes by itself. Nothing is written to GitHub.

import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { highlights, issues, pullRequests, queueLog } from '../db/schema.js';
import type { Highlight } from '../domain/priorities.js';
import { iso } from '../state/pr-state-store.js';

export async function loadHighlights(db: Db): Promise<Highlight[]> {
  const rows = await db.select().from(highlights).orderBy(asc(highlights.number));
  return rows.map((r) => ({ number: r.number, note: r.note, for: r.for, setBy: r.setBy, setAt: iso(r.setAt) }));
}

const whom = (people: string[]) => (people.length ? ` for ${people.join(', ')}` : '');

/** Highlights `number` (`people` lower case; none: everyone), or changes its note and people. */
export async function setHighlight(
  db: Db,
  number: number,
  note: string | null,
  people: string[],
  by: string,
): Promise<void> {
  const at = new Date().toISOString();
  await db.transaction(async (tx) => {
    const [before] = await tx.select().from(highlights).where(eq(highlights.number, number));
    await tx
      .insert(highlights)
      .values({ number, note, for: people, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: highlights.number, set: { note, for: people, setBy: by, setAt: at } });
    await tx
      .insert(queueLog)
      .values({ by, text: `${before ? 'changed the highlight of' : 'highlighted'} #${number}${whom(people)}` });
  });
}

/** Removes the highlight of `number`: false when there was none. */
export async function removeHighlight(db: Db, number: number, by: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const gone = await tx.delete(highlights).where(eq(highlights.number, number)).returning();
    if (!gone.length) return false;
    await tx.insert(queueLog).values({ by, text: `removed the highlight of #${number}` });
    return true;
  });
}

/**
 * Removes the highlights of issues closed and of PRs merged or closed, each
 * with a line in the history. Only what the tables say: a number neither
 * knows stays (an issue not synced yet).
 */
export async function dropSpentHighlights(db: Db, repoId: number): Promise<void> {
  const numbers = (await db.select({ number: highlights.number }).from(highlights)).map((h) => h.number);
  if (!numbers.length) return;
  const closedIssues = await db
    .select({ number: issues.number })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), inArray(issues.number, numbers), eq(issues.state, 'closed')));
  const donePrs = await db
    .select({ number: pullRequests.number, state: pullRequests.state })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, numbers), ne(pullRequests.state, 'open')));
  const spent = [
    ...closedIssues.map((i) => ({ number: i.number, why: 'closed' })),
    ...donePrs.map((p) => ({ number: p.number, why: p.state })),
  ];
  for (const s of spent)
    await db.transaction(async (tx) => {
      const gone = await tx.delete(highlights).where(eq(highlights.number, s.number)).returning();
      if (gone.length)
        await tx.insert(queueLog).values({ by: 'Hub', text: `#${s.number} ${s.why}: its highlight went with it` });
    });
}
