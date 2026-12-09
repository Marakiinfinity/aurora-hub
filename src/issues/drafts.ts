// Agents' drafts in the database (src/db/schema.ts drafts; the rules in
// src/domain/drafts.ts): one per person and issue, a new one in its place,
// dropped once posted, discarded, or DRAFT_DAYS old.

import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { drafts, issues, qaRuns } from '../db/schema.js';
import { DRAFT_DAYS, type Draft, type DraftKind, type DraftView } from '../domain/drafts.js';
import { iso } from '../state/pr-state-store.js';

const lower = (login: string) => login.toLowerCase();
const oldest = (now: Date) => new Date(now.getTime() - DRAFT_DAYS * 86_400_000).toISOString();

const viewOf = (r: typeof drafts.$inferSelect): DraftView => ({
  kind: r.kind,
  text: r.text,
  reason: r.reason,
  duplicateOf: r.duplicateOf,
  verdict: r.verdict,
  via: r.via,
  at: iso(r.updatedAt),
});

/** Keeps their draft on the issue, in place of the one waiting (the owner's choice: one per issue). */
export async function saveDraft(
  db: Db,
  login: string,
  issue: number,
  d: Draft,
  via: 'agent' | 'page',
  now: Date = new Date(),
): Promise<DraftView> {
  const at = now.toISOString();
  // Old ones go as new ones come: nothing else reads them.
  await db.delete(drafts).where(lt(drafts.updatedAt, oldest(now)));
  const values = { ...d, via, updatedAt: at };
  const [row] = await db
    .insert(drafts)
    .values({ login: lower(login), issueNumber: issue, ...values, createdAt: at })
    .onConflictDoUpdate({ target: [drafts.login, drafts.issueNumber], set: values })
    .returning();
  return viewOf(row as typeof drafts.$inferSelect);
}

/** Their draft on the issue still waiting, of these kinds; null when none. */
export async function draftOn(
  db: Db,
  login: string,
  issue: number,
  kinds?: readonly DraftKind[],
  now: Date = new Date(),
): Promise<DraftView | null> {
  const [row] = await db
    .select()
    .from(drafts)
    .where(and(eq(drafts.login, lower(login)), eq(drafts.issueNumber, issue), gte(drafts.updatedAt, oldest(now))));
  return row && (!kinds || kinds.includes(row.kind)) ? viewOf(row) : null;
}

/** Drops their draft on the issue (of these kinds: one posted drops only its own kind). True when one was. */
export async function dropDraft(db: Db, login: string, issue: number, kinds?: readonly DraftKind[]): Promise<boolean> {
  const out = await db
    .delete(drafts)
    .where(
      and(
        eq(drafts.login, lower(login)),
        eq(drafts.issueNumber, issue),
        ...(kinds ? [inArray(drafts.kind, [...kinds])] : []),
      ),
    )
    .returning({ id: drafts.id });
  return out.length > 0;
}

/** Everyone's drafts still waiting, with their issue's title and address: what Today reads. */
export async function waitingDrafts(
  db: Db,
  repoId: number,
  now: Date = new Date(),
): Promise<{ login: string; number: number; kind: DraftKind; at: string; title: string; url: string }[]> {
  const rows = await db
    .select({
      login: drafts.login,
      number: drafts.issueNumber,
      kind: drafts.kind,
      at: drafts.updatedAt,
      title: issues.title,
      url: issues.url,
    })
    .from(drafts)
    .innerJoin(issues, and(eq(issues.repoId, repoId), eq(issues.number, drafts.issueNumber)))
    .where(
      and(
        gte(drafts.updatedAt, oldest(now)),
        // A report only while its test is under way: the test page is where it is posted.
        sql`(${drafts.kind} <> 'report' or exists (select 1 from ${qaRuns} r where r.issue_number = ${drafts.issueNumber} and r.login = ${drafts.login} and r.state = 'open'))`,
      ),
    );
  return rows.map((r) => ({ ...r, at: iso(r.at) }));
}
