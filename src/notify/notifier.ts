// Runs the rules on each widget snapshot, stores the states they saw and
// posts the messages, one at a time. Nothing is sent before the first
// backfill is done; the first run after it only records the states (the
// team isn't told about everything that already happened).

import { eq, like, notInArray, sql } from 'drizzle-orm';
import type { NotificationRule } from '../config/config.js';
import type { Db } from '../db/client.js';
import { notifications, syncMeta } from '../db/schema.js';
import type { Snapshot } from '../widgets/model.js';
import { evaluate, type Message } from './rules.js';
import { type SendOptions, send } from './send.js';

export interface NotifierOptions extends SendOptions {
  db: Db;
  urls: string[];
  rules: NotificationRule[];
  hubUrl: string;
  now?: () => Date;
}

/** Merges a delivery result into sync_meta `key` (discord, push), for the status panel. */
export async function recordDelivery(db: Db, key: string, value: Record<string, unknown>) {
  try {
    const [row] = await db.select().from(syncMeta).where(eq(syncMeta.key, key));
    const merged = { ...((row?.value as Record<string, unknown> | null) ?? {}), ...value };
    await db
      .insert(syncMeta)
      .values({ key, value: merged })
      .onConflictDoUpdate({ target: syncMeta.key, set: { value: merged, updatedAt: sql`now()` } });
  } catch {
    // Only for display: never stops a send.
  }
}

export class Notifier {
  private chain: Promise<void> = Promise.resolve();
  private running: Promise<void> = Promise.resolve();

  constructor(private o: NotifierOptions) {}

  /** Called with each snapshot; runs one at a time, in order. */
  onSnapshot(snap: Snapshot): Promise<void> {
    this.running = this.running.then(() => this.run(snap)).catch((err) => this.o.log?.('notifier failed', err));
    return this.running;
  }

  private async run(snap: Snapshot) {
    if (!snap.repo) return;
    const [backfilled] = await this.o.db.select().from(syncMeta).where(eq(syncMeta.key, 'backfill'));
    if (!backfilled) return;
    const rows = await this.o.db.select().from(notifications);
    const before = new Map(rows.map((r) => [r.key, r.state]));
    const seeding = rows.length === 0;
    const { states, messages } = evaluate(snap, before, this.o.rules, this.o.now?.() ?? new Date());

    const changed = [...states].filter(([k, v]) => before.get(k) !== v);
    await this.o.db.transaction(async (tx) => {
      for (const [key, state] of changed) {
        await tx
          .insert(notifications)
          .values({ key, state })
          .onConflictDoUpdate({ target: notifications.key, set: { state, updatedAt: sql`now()` } });
      }
      // Closed PRs: their keys go (a reopened PR starts again).
      const open = [...states.keys()].filter((k) => k.startsWith('pr:'));
      await tx
        .delete(notifications)
        .where(
          open.length
            ? sql`${like(notifications.key, 'pr:%')} and ${notInArray(notifications.key, open)}`
            : like(notifications.key, 'pr:%'),
        );
    });
    if (seeding) {
      this.o.log?.('notifications: first states recorded, nothing sent', { keys: states.size });
      return;
    }
    for (const m of messages) this.post(m);
  }

  private post(m: Message) {
    // Sending never holds the snapshot work back.
    this.chain = this.chain.then(async () => {
      for (const url of this.o.urls) {
        const ok = await send(url, m, this.o.hubUrl, this.o);
        // For the Hub status panel: the last delivery that worked, and the last that didn't.
        const at = new Date().toISOString();
        await recordDelivery(this.o.db, 'discord', ok ? { lastOkAt: at } : { lastErrorAt: at, lastError: m.rule });
      }
    });
  }

  /** Resolves once every queued message was tried (tests, shutdown). */
  async idle() {
    await this.running;
    await this.chain;
  }
}
