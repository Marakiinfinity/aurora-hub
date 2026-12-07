// What people write on an issue from the Hub (#101, PR 6), queued for the
// write path (docs/writes.md, src/github/write-queue.ts): a comment as
// themselves (`reply`), and a planner's or maintainer's close or reopen, each
// after its comment, as the Viewer's "Reply and close" asks: a summary before
// a close, why before a reopen. A close or a reopen moves the board's Status
// too (Done, or back to Todo) with `writes.status` on.

import type { Db } from '../db/client.js';
import { githubWrites } from '../db/schema.js';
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
