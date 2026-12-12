// What people write on an issue from the Hub (#101, PR 6), queued for the
// write path (docs/writes.md, src/github/write-queue.ts): a comment as
// themselves (`reply`), and a planner's or maintainer's close or reopen, each
// after its comment, as the Viewer's "Reply and close" asks: a summary before
// a close, why before a reopen. A close or a reopen moves the board's Status
// too (Done, or back to Todo) with `writes.status` on. And a planner's QA:
// the board's QA field and the `qa-assigned` label, with `writes.status` on.

import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { githubWrites } from '../db/schema.js';
import type { QaAsk } from '../github/write-queue.js';
import type { CloseReason } from '../github/writes.js';

/** `login`'s own words on issue `number`, posted as them. */
export async function queueReply(db: Db, number: number, login: string, text: string): Promise<void> {
  await db.insert(githubWrites).values({ kind: 'reply', number, login, askedBy: login, asLogin: login, value: text });
}

/**
 * `login` closes issue `number` for `reason`, after `text` (the summary) is
 * posted as them. Both in one transaction, the close naming its comment
 * (`reply`), which the queue sends first and checks (src/github/write-queue.ts).
 */
export async function queueClose(
  db: Db,
  number: number,
  login: string,
  text: string,
  close: { reason: CloseReason; duplicateOf: number | null; board: boolean },
): Promise<void> {
  await db.transaction(async (tx) => {
    const [reply] = await tx
      .insert(githubWrites)
      .values({ kind: 'reply', number, login, askedBy: login, asLogin: login, value: text })
      .returning({ id: githubWrites.id });
    await tx
      .insert(githubWrites)
      .values({ kind: 'close', number, login, askedBy: login, value: JSON.stringify({ ...close, reply: reply?.id }) });
  });
}

/** `login` reopens issue `number`, after `text` (why) is posted as them. */
export async function queueReopen(db: Db, number: number, login: string, text: string, board: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const [reply] = await tx
      .insert(githubWrites)
      .values({ kind: 'reply', number, login, askedBy: login, asLogin: login, value: text })
      .returning({ id: githubWrites.id });
    await tx
      .insert(githubWrites)
      .values({ kind: 'reopen', number, login, askedBy: login, value: JSON.stringify({ board, reply: reply?.id }) });
  });
}

/**
 * A planner names issue `number`'s QA, `to` (null: none), from `from`, the
 * one the Hub shows them: the board's QA field and the `qa-assigned` label
 * (src/github/write-queue.ts). One still waiting on the issue is what they
 * saw: their pick follows it.
 */
export async function queueQa(
  db: Db,
  number: number,
  askedBy: string,
  to: string | null,
  from: string | null,
): Promise<void> {
  const ask: QaAsk = { to, from };
  await db.insert(githubWrites).values({
    kind: 'qa',
    number,
    login: to ?? from ?? askedBy,
    askedBy,
    value: JSON.stringify(ask),
  });
}

/** The QA the latest `qa` write still waiting on issue `number` names; undefined when none waits. */
export async function pendingQa(db: Db, number: number): Promise<{ to: string | null } | undefined> {
  const [w] = await db
    .select({ value: githubWrites.value })
    .from(githubWrites)
    .where(
      and(
        eq(githubWrites.kind, 'qa'),
        eq(githubWrites.number, number),
        inArray(githubWrites.state, ['queued', 'sending']),
      ),
    )
    .orderBy(desc(githubWrites.id))
    .limit(1);
  if (!w) return undefined;
  return { to: (JSON.parse(w.value ?? '{}') as Partial<QaAsk>).to ?? null };
}

/** The issues with a `qa` write waiting, and the QA each names: the QA page's rows say so. */
export async function pendingQas(db: Db): Promise<Map<number, string | null>> {
  const rows = await db
    .select({ number: githubWrites.number, value: githubWrites.value })
    .from(githubWrites)
    .where(and(eq(githubWrites.kind, 'qa'), inArray(githubWrites.state, ['queued', 'sending'])))
    .orderBy(asc(githubWrites.id));
  const out = new Map<number, string | null>();
  for (const r of rows)
    if (r.number !== null) out.set(r.number, (JSON.parse(r.value ?? '{}') as Partial<QaAsk>).to ?? null);
  return out;
}
