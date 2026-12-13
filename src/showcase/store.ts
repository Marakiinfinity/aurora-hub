// The Showcase's entries and marks (#146, src/widgets/showcase.ts): kept in
// the Hub's database, written by the community managers and the planners.
// Nothing here reaches GitHub. An entry tells of merged PRs of the Hub's
// repository, each in one entry at most.

import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  issues,
  pullRequests,
  showcaseEntries,
  showcaseEntryPrs,
  showcaseHighlights,
  showcaseInTheWorks,
  showcasePrMarks,
  showcaseRoadmap,
} from '../db/schema.js';
import type {
  CommunityHighlight,
  EntryDraft,
  EntryRow,
  Mark,
  RoadmapDraft,
  RoadmapRow,
  WorksRow,
} from '../widgets/showcase.js';

export type EntryResult =
  | { id: number }
  | 'missing'
  | { notMerged: number[] }
  | { taken: number[] }
  /** Entries it was to fold together that are gone (deleted or folded meanwhile). */
  | { gone: number[] };

export async function loadEntries(db: Db): Promise<EntryRow[]> {
  const rows = await db.select().from(showcaseEntries).orderBy(asc(showcaseEntries.id));
  const links = await db.select().from(showcaseEntryPrs);
  const prsOf = new Map<number, number[]>();
  for (const l of links) prsOf.set(l.entryId, [...(prsOf.get(l.entryId) ?? []), l.prNumber]);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    blurb: r.blurb,
    held: r.held,
    prs: (prsOf.get(r.id) ?? []).sort((a, b) => a - b),
    updatedBy: r.updatedBy,
    updatedAt: new Date(r.updatedAt).toISOString(),
  }));
}

export async function loadMarks(db: Db): Promise<Map<number, Mark>> {
  const rows = await db
    .select({ prNumber: showcasePrMarks.prNumber, mark: showcasePrMarks.mark })
    .from(showcasePrMarks);
  return new Map(rows.map((r) => [r.prNumber, r.mark]));
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The numbers that aren't merged PRs of the repository. */
async function notMerged(tx: Tx, repoId: number, numbers: number[]): Promise<number[]> {
  const rows = await tx
    .select({ number: pullRequests.number })
    .from(pullRequests)
    .where(
      and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, numbers), eq(pullRequests.state, 'merged')),
    );
  const merged = new Set(rows.map((r) => r.number));
  return numbers.filter((n) => !merged.has(n));
}

/** The PRs another entry tells of already. */
async function takenBy(tx: Tx | Db, numbers: number[], self: number | null): Promise<number[]> {
  const rows = await tx
    .select({ prNumber: showcaseEntryPrs.prNumber })
    .from(showcaseEntryPrs)
    .where(
      self === null
        ? inArray(showcaseEntryPrs.prNumber, numbers)
        : and(inArray(showcaseEntryPrs.prNumber, numbers), ne(showcaseEntryPrs.entryId, self)),
    );
  return rows.map((r) => r.prNumber).sort((a, b) => a - b);
}

async function check(tx: Tx, repoId: number, d: EntryDraft, self: number | null) {
  const missing = await notMerged(tx, repoId, d.prs);
  if (missing.length) return { notMerged: missing };
  const taken = await takenBy(tx, d.prs, self);
  if (taken.length) return { taken };
  return null;
}

/**
 * Folds the entries `d.replaces` names into this one: they are deleted in
 * the same transaction, so their PRs are free for it. Throws to roll back
 * when one of them is gone: a fold is all or nothing.
 */
async function fold(tx: Tx, ids: number[]): Promise<{ gone: number[] } | null> {
  if (!ids.length) return null;
  const deleted = await tx
    .delete(showcaseEntries)
    .where(inArray(showcaseEntries.id, ids))
    .returning({ id: showcaseEntries.id });
  const there = new Set(deleted.map((r) => r.id));
  const gone = ids.filter((id) => !there.has(id));
  return gone.length ? { gone } : null;
}

class Rollback extends Error {
  constructor(readonly result: EntryResult) {
    super('rolled back');
  }
}

/** Postgres's unique violation: another editor saved one of these PRs between the check and the insert. */
const UNIQUE_VIOLATION = '23505';
const codeOf = (e: unknown): unknown => {
  const err = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return err?.code ?? err?.cause?.code;
};

/**
 * Runs `work` in a transaction that a result other than `{id}` rolls back: a
 * fold undone with it. Two editors saving the same PR at once both pass the
 * check; the second's insert breaks the key, and is answered as taken.
 */
async function inTx(db: Db, prs: number[], work: (tx: Tx) => Promise<EntryResult>): Promise<EntryResult> {
  try {
    return await db.transaction(async (tx) => {
      const r = await work(tx);
      if (typeof r === 'object' && 'id' in r) return r;
      throw new Rollback(r);
    });
  } catch (e) {
    if (e instanceof Rollback) return e.result;
    if (codeOf(e) === UNIQUE_VIOLATION) return { taken: (await takenBy(db, prs, null)).filter(Boolean) };
    throw e;
  }
}

export async function createEntry(db: Db, repoId: number, d: EntryDraft, by: string): Promise<EntryResult> {
  const who = by.toLowerCase();
  return inTx(db, d.prs, async (tx) => {
    const gone = await fold(tx, d.replaces);
    if (gone) return gone;
    const bad = await check(tx, repoId, d, null);
    if (bad) return bad;
    const [row] = await tx
      .insert(showcaseEntries)
      .values({ kind: d.kind, title: d.title, blurb: d.blurb, held: d.held, createdBy: who, updatedBy: who })
      .returning({ id: showcaseEntries.id });
    await tx.insert(showcaseEntryPrs).values(d.prs.map((n) => ({ prNumber: n, entryId: row.id })));
    // Told of now: a mark it had no longer says anything.
    await tx.delete(showcasePrMarks).where(inArray(showcasePrMarks.prNumber, d.prs));
    return { id: row.id };
  });
}

export async function editEntry(db: Db, repoId: number, id: number, d: EntryDraft, by: string): Promise<EntryResult> {
  return inTx(db, d.prs, async (tx) => {
    // Locked: deleted meanwhile, it is missing, not a broken insert.
    const [had] = await tx
      .select({ id: showcaseEntries.id })
      .from(showcaseEntries)
      .where(eq(showcaseEntries.id, id))
      .for('update');
    if (!had) return 'missing';
    const gone = await fold(
      tx,
      d.replaces.filter((r) => r !== id),
    );
    if (gone) return gone;
    const bad = await check(tx, repoId, d, id);
    if (bad) return bad;
    await tx
      .update(showcaseEntries)
      .set({
        kind: d.kind,
        title: d.title,
        blurb: d.blurb,
        held: d.held,
        updatedBy: by.toLowerCase(),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(showcaseEntries.id, id));
    // A PR taken out gets its auto entry back.
    await tx.delete(showcaseEntryPrs).where(eq(showcaseEntryPrs.entryId, id));
    await tx.insert(showcaseEntryPrs).values(d.prs.map((n) => ({ prNumber: n, entryId: id })));
    await tx.delete(showcasePrMarks).where(inArray(showcasePrMarks.prNumber, d.prs));
    return { id };
  });
}

/** Its PRs go back to To write. */
export async function deleteEntry(db: Db, id: number): Promise<boolean> {
  const gone = await db.delete(showcaseEntries).where(eq(showcaseEntries.id, id)).returning({ id: showcaseEntries.id });
  return gone.length > 0;
}

/**
 * Hides a merged PR, shows one its type leaves out, or (null) lets its type
 * decide again. A PR an entry tells of has no mark: take it out of the entry first.
 */
export async function markPr(
  db: Db,
  repoId: number,
  number: number,
  mark: Mark | null,
  by: string,
): Promise<'done' | 'missing' | 'told'> {
  return db.transaction(async (tx) => {
    if ((await notMerged(tx, repoId, [number])).length) return 'missing';
    if ((await takenBy(tx, [number], null)).length) return 'told';
    if (mark === null) await tx.delete(showcasePrMarks).where(eq(showcasePrMarks.prNumber, number));
    else
      await tx
        .insert(showcasePrMarks)
        .values({ prNumber: number, mark, by: by.toLowerCase() })
        .onConflictDoUpdate({
          target: showcasePrMarks.prNumber,
          set: { mark, by: by.toLowerCase(), at: new Date().toISOString() },
        });
    return 'done';
  });
}

/** The roadmap as kept. */
export async function loadRoadmap(db: Db): Promise<RoadmapRow[]> {
  const rows = await db.select().from(showcaseRoadmap).orderBy(asc(showcaseRoadmap.addedAt));
  return rows.map((r) => ({
    issue: r.issueNumber,
    kind: r.kind,
    title: r.title,
    blurb: r.blurb,
    addedAt: new Date(r.addedAt).toISOString(),
    updatedBy: r.updatedBy,
    updatedAt: new Date(r.updatedAt).toISOString(),
  }));
}

/**
 * Puts an open issue of the repository on the roadmap, in these words.
 * One already on it (shipped too) is `exists`: its words change by
 * changeRoadmap, never by a second add.
 */
export async function addRoadmap(
  db: Db,
  repoId: number,
  issue: number,
  d: RoadmapDraft,
  by: string,
): Promise<'added' | 'exists' | 'missing' | 'closed'> {
  const who = by.toLowerCase();
  const [row] = await db
    .select({ state: issues.state })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), eq(issues.number, issue)));
  if (!row) return 'missing';
  if (row.state !== 'open') return 'closed';
  // Two editors adding it at once: the second is told it is there, its words not saved.
  const added = await db
    .insert(showcaseRoadmap)
    .values({ issueNumber: issue, kind: d.kind, title: d.title, blurb: d.blurb, addedBy: who, updatedBy: who })
    .onConflictDoNothing()
    .returning({ issue: showcaseRoadmap.issueNumber });
  return added.length ? 'added' : 'exists';
}

/** Changes the words of an item on the roadmap, whatever its issue's state. */
export async function changeRoadmap(db: Db, issue: number, d: RoadmapDraft, by: string): Promise<boolean> {
  const changed = await db
    .update(showcaseRoadmap)
    .set({
      kind: d.kind,
      title: d.title,
      blurb: d.blurb,
      updatedBy: by.toLowerCase(),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(showcaseRoadmap.issueNumber, issue))
    .returning({ issue: showcaseRoadmap.issueNumber });
  return changed.length > 0;
}

/** Takes an issue off the roadmap. A shipped item's entry goes back to its PRs' auto words. */
export async function deleteRoadmap(db: Db, issue: number): Promise<boolean> {
  const gone = await db
    .delete(showcaseRoadmap)
    .where(eq(showcaseRoadmap.issueNumber, issue))
    .returning({ issue: showcaseRoadmap.issueNumber });
  return gone.length > 0;
}

/** The planners' highlights for the community managers, as kept: one past its release stays, unshown. */
export async function loadCommunityHighlights(db: Db): Promise<CommunityHighlight[]> {
  const rows = await db.select().from(showcaseHighlights);
  return rows.map((r) => ({
    number: r.number,
    note: r.note,
    setBy: r.setBy,
    setAt: new Date(r.setAt).toISOString(),
    writtenBy: r.writtenBy,
    writtenAt: r.writtenAt ? new Date(r.writtenAt).toISOString() : null,
  }));
}

/**
 * Highlights an entry or a roadmap item for the community managers, kept by
 * `number`, with this note: the planner and the time are the latest change's.
 * `others`, the entry's other numbers (highlightTargets), lose theirs, so an
 * entry is highlighted once. Marked written, it stays so with the same note
 * (kept by another number too); a new note is a new ask, back in the To do.
 */
export async function setCommunityHighlight(
  db: Db,
  number: number,
  others: readonly number[],
  note: string,
  by: string,
): Promise<void> {
  const setBy = by.toLowerCase();
  const setAt = new Date().toISOString();
  await db.transaction(async (tx) => {
    const all = [...new Set([number, ...others])];
    const was = await tx
      .select({
        note: showcaseHighlights.note,
        writtenBy: showcaseHighlights.writtenBy,
        writtenAt: showcaseHighlights.writtenAt,
      })
      .from(showcaseHighlights)
      .where(inArray(showcaseHighlights.number, all));
    const written = was.find((w) => w.writtenBy && w.note === note);
    const writtenBy = written?.writtenBy ?? null;
    const writtenAt = written?.writtenAt ?? null;
    const rest = all.filter((n) => n !== number);
    if (rest.length) await tx.delete(showcaseHighlights).where(inArray(showcaseHighlights.number, rest));
    await tx
      .insert(showcaseHighlights)
      .values({ number, note, setBy, setAt, writtenBy, writtenAt })
      .onConflictDoUpdate({ target: showcaseHighlights.number, set: { note, setBy, setAt, writtenBy, writtenAt } });
  });
}

/**
 * Marks the highlight kept by any of these numbers written (`by`), or not
 * written (null): false when there was none.
 */
export async function markHighlightWritten(db: Db, numbers: readonly number[], by: string | null): Promise<boolean> {
  if (!numbers.length) return false;
  const done = await db
    .update(showcaseHighlights)
    .set(
      by ? { writtenBy: by.toLowerCase(), writtenAt: new Date().toISOString() } : { writtenBy: null, writtenAt: null },
    )
    .where(inArray(showcaseHighlights.number, [...numbers]))
    .returning({ number: showcaseHighlights.number });
  return done.length > 0;
}

/** Removes the highlight kept by any of these numbers: false when there was none. */
export async function removeCommunityHighlight(db: Db, numbers: readonly number[]): Promise<boolean> {
  if (!numbers.length) return false;
  const gone = await db
    .delete(showcaseHighlights)
    .where(inArray(showcaseHighlights.number, [...numbers]))
    .returning({ number: showcaseHighlights.number });
  return gone.length > 0;
}

/** In the works as kept. */
export async function loadWorks(db: Db): Promise<WorksRow[]> {
  const rows = await db.select().from(showcaseInTheWorks).orderBy(asc(showcaseInTheWorks.addedAt));
  return rows.map((r) => ({
    pr: r.prNumber,
    kind: r.kind,
    title: r.title,
    blurb: r.blurb,
    addedAt: new Date(r.addedAt).toISOString(),
    updatedBy: r.updatedBy,
    updatedAt: new Date(r.updatedAt).toISOString(),
  }));
}

/**
 * Puts an open PR of the repository In the works, in these words. One
 * there already is `exists`: its words change by changeWorks.
 */
export async function addWorks(
  db: Db,
  repoId: number,
  pr: number,
  d: RoadmapDraft,
  by: string,
): Promise<'added' | 'exists' | 'missing' | 'closed' | 'merged'> {
  const who = by.toLowerCase();
  const [row] = await db
    .select({ state: pullRequests.state })
    .from(pullRequests)
    .where(and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, pr)));
  if (!row) return 'missing';
  if (row.state === 'merged') return 'merged';
  if (row.state !== 'open') return 'closed';
  // Two editors adding it at once: the second is told it is there, its words not saved.
  const added = await db
    .insert(showcaseInTheWorks)
    .values({ prNumber: pr, kind: d.kind, title: d.title, blurb: d.blurb, addedBy: who, updatedBy: who })
    .onConflictDoNothing()
    .returning({ pr: showcaseInTheWorks.prNumber });
  return added.length ? 'added' : 'exists';
}

/** Changes the words of an item In the works, whatever its PR's state: a merged one's entry takes them. */
export async function changeWorks(db: Db, pr: number, d: RoadmapDraft, by: string): Promise<boolean> {
  const changed = await db
    .update(showcaseInTheWorks)
    .set({
      kind: d.kind,
      title: d.title,
      blurb: d.blurb,
      updatedBy: by.toLowerCase(),
      updatedAt: new Date().toISOString(),
    })
    .where(eq(showcaseInTheWorks.prNumber, pr))
    .returning({ pr: showcaseInTheWorks.prNumber });
  return changed.length > 0;
}

/** Takes a PR out of In the works. A merged one's entry goes back to its PR's auto words. */
export async function deleteWorks(db: Db, pr: number): Promise<boolean> {
  const gone = await db
    .delete(showcaseInTheWorks)
    .where(eq(showcaseInTheWorks.prNumber, pr))
    .returning({ pr: showcaseInTheWorks.prNumber });
  return gone.length > 0;
}
