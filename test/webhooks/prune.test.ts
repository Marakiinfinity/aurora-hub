// Handled webhook deliveries are pruned, each with its whole payload; what is
// still to do, and what a redelivery must be recognised against, stays.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { webhookDeliveries } from '../../src/db/schema.js';
import { pruneDeliveries } from '../../src/worker/queue.js';
import { testDb } from '../helpers/db.js';

const NOW = new Date('2026-11-27T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => close());

type Status = 'pending' | 'processing' | 'done' | 'failed';
const delivery = (id: string, status: Status, days: number) => ({
  id,
  event: 'check_run',
  payload: { big: 'x'.repeat(100) },
  status,
  receivedAt: daysAgo(days),
});

describe('pruning webhook deliveries', () => {
  it('drops handled ones after a week and failed ones after a month, never what is still to do', async () => {
    await db
      .insert(webhookDeliveries)
      .values([
        delivery('done-old', 'done', 8),
        delivery('done-recent', 'done', 6),
        delivery('failed-recent', 'failed', 8),
        delivery('failed-old', 'failed', 31),
        delivery('pending-old', 'pending', 40),
        delivery('processing-old', 'processing', 40),
      ]);
    expect(await pruneDeliveries(db, NOW)).toBe(2);
    const left = (await db.select({ id: webhookDeliveries.id }).from(webhookDeliveries)).map((r) => r.id).sort();
    expect(left).toEqual(['done-recent', 'failed-recent', 'pending-old', 'processing-old']);
    expect(await pruneDeliveries(db, NOW)).toBe(0);
  });

  it('keeps one exactly as old as the limit', async () => {
    await db.insert(webhookDeliveries).values([delivery('done-7d', 'done', 7), delivery('failed-30d', 'failed', 30)]);
    expect(await pruneDeliveries(db, NOW)).toBe(0);
  });

  it('works through more than one batch', async () => {
    const rows = Array.from({ length: 2500 }, (_, i) => delivery(`d${i}`, 'done', 10));
    for (let i = 0; i < rows.length; i += 500) await db.insert(webhookDeliveries).values(rows.slice(i, i + 500));
    await db.insert(webhookDeliveries).values(delivery('keep', 'done', 1));
    expect(await pruneDeliveries(db, NOW)).toBe(2500);
    expect((await db.select({ id: webhookDeliveries.id }).from(webhookDeliveries)).map((r) => r.id)).toEqual(['keep']);
  });
});
