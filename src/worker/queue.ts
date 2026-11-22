// The webhook queue: pending deliveries are claimed one at a time
// (FOR UPDATE SKIP LOCKED, so a second worker would never take the same one),
// handled in a transaction, and marked done. A failure retries up to 5 times.

import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { webhookDeliveries } from '../db/schema.js';
import { handlers } from '../webhooks/handlers.js';

const MAX_ATTEMPTS = 5;

export interface Processed {
  id: string;
  event: string;
  repoId: number | null;
  prs: number[];
}

/** Claims and handles one delivery; null when the queue is empty. */
export async function processOne(db: Db): Promise<Processed | null> {
  const claimed = await db.transaction(async (tx) => {
    const [next] = await tx
      .select({ id: webhookDeliveries.id })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.status, 'pending'))
      .orderBy(asc(webhookDeliveries.receivedAt))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next) return null;
    const [row] = await tx
      .update(webhookDeliveries)
      .set({ status: 'processing', attempts: sqlIncrement() })
      .where(eq(webhookDeliveries.id, next.id))
      .returning();
    return row;
  });
  if (!claimed) return null;

  const handler = handlers[claimed.event];
  try {
    // biome-ignore lint/suspicious/noExplicitAny: stored webhook JSON
    const prs = handler ? await db.transaction((tx) => handler(tx, claimed.payload as any)) : [];
    await db
      .update(webhookDeliveries)
      .set({ status: 'done', processedAt: new Date().toISOString(), error: null })
      .where(eq(webhookDeliveries.id, claimed.id));
    // biome-ignore lint/suspicious/noExplicitAny: stored webhook JSON
    const repoId = (claimed.payload as any)?.repository?.id ?? null;
    return { id: claimed.id, event: claimed.event, repoId, prs };
  } catch (e) {
    await db
      .update(webhookDeliveries)
      .set({ status: claimed.attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', error: String((e as Error).stack ?? e) })
      .where(eq(webhookDeliveries.id, claimed.id));
    throw e;
  }
}

function sqlIncrement() {
  return sql`${webhookDeliveries.attempts} + 1`;
}

/** After a crash, deliveries left mid-way go back to the queue. */
export async function requeueStale(db: Db) {
  await db.update(webhookDeliveries).set({ status: 'pending' }).where(eq(webhookDeliveries.status, 'processing'));
}

export class QueueWorker {
  private running = false;
  private wakeUp: (() => void) | null = null;
  private loop: Promise<void> | null = null;

  constructor(
    private db: Db,
    private onProcessed: (p: Processed) => Promise<void> | void = () => {},
    private log: (msg: string, err?: unknown) => void = () => {},
    private idleMs = 5000,
  ) {}

  start() {
    this.running = true;
    this.loop = this.run();
  }

  wake() {
    this.wakeUp?.();
  }

  async stop() {
    this.running = false;
    this.wake();
    await this.loop;
  }

  private async run() {
    await requeueStale(this.db);
    while (this.running) {
      let done: Processed | null = null;
      try {
        done = await processOne(this.db);
        if (done) await this.onProcessed(done);
      } catch (e) {
        this.log('webhook delivery failed', e);
      }
      if (!done && this.running) {
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.idleMs);
          this.wakeUp = () => {
            clearTimeout(t);
            resolve();
          };
        });
        this.wakeUp = null;
      }
    }
  }
}
