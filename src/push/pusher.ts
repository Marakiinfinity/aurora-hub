// Tells a person, on the devices where they turned it on, when something
// enters their Act now (src/widgets/my-work.ts) for a reason they picked in
// Settings (./reasons.ts): one of their Claude sessions waiting for them a
// few minutes (on by default), red CI, changes asked or a conflict on their
// PR, an issue to test, a decision as a maintainer. Runs on each widget
// snapshot (a reporter reports every minute, so a wait is seen within a
// minute or so of passing the mark); each item is announced once.

import { eq, inArray, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { pushSent, pushSubscriptions, users } from '../db/schema.js';
import { recordDelivery } from '../notify/notifier.js';
import type { Snapshot } from '../widgets/model.js';
import type { MyWork } from '../widgets/my-work.js';
import { OFFLINE_MS, type WaitingSession, waitingSessions } from '../widgets/work.js';
import { announced, choiceOf, reasonsOf } from './reasons.js';
import { type Vapid, vapidHeader } from './vapid.js';

/** Waiting this long earns a notification. */
export const WAIT_NOTIFY_MS = 3 * 60_000;

/** A mark unseen this long goes: what comes back after it is new again. */
const MARK_KEEP_MS = 2 * 86_400_000;

export interface PusherOptions {
  db: Db;
  vapid: Vapid;
  /** The Hub's address: the VAPID subject, so a push service knows whom to contact. */
  publicUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
  log?: (msg: string, extra?: unknown) => void;
  /** A push the service accepted (it then reaches the device). */
  info?: (msg: string, extra?: unknown) => void;
  /** A person's work from what they may see (WidgetService.work); without it, only waiting sessions are announced. */
  workOf?: (viewer: { id: number; login: string; roles: string[] }) => Promise<MyWork>;
}

/** The waits due a notification now: past the mark, from a reporter still reporting. */
export function dueWaits(waiting: WaitingSession[], now: Date): WaitingSession[] {
  const t = now.getTime();
  return waiting.filter(
    (w) => w.since && t - Date.parse(w.since) >= WAIT_NOTIFY_MS && t - Date.parse(w.reportedAt) < OFFLINE_MS,
  );
}

const waitKey = (w: WaitingSession) => `${w.login.toLowerCase()}/${w.machine}/${w.id}/${w.since}`;
/** An item in Act now, once per time it got there: red CI again after a fix is news again. */
export const actKey = (login: string, i: MyWork['items'][number]) =>
  `act:${login.toLowerCase()}/${i.key}/${i.reason}/${i.since ?? ''}`;
/** A reason someone chose has been looked at for them: what is there then was there before. */
const primedKey = (login: string, reason: string | undefined) => `primed:${login.toLowerCase()}/${reason ?? ''}`;

export class Pusher {
  private running: Promise<void> = Promise.resolve();

  constructor(private o: PusherOptions) {}

  onSnapshot(snap: Snapshot): Promise<void> {
    this.running = this.running.then(() => this.run(snap)).catch((err) => this.o.log?.('push failed', err));
    return this.running;
  }

  private async run(snap: Snapshot) {
    const now = this.o.now?.() ?? new Date();
    const subs = await this.o.db
      .select({
        id: pushSubscriptions.id,
        endpoint: pushSubscriptions.endpoint,
        userId: users.githubId,
        login: users.login,
        roles: users.roles,
        reasons: users.pushReasons,
      })
      .from(pushSubscriptions)
      .innerJoin(users, eq(users.githubId, pushSubscriptions.userId));
    const people = new Map<
      number,
      { id: number; login: string; roles: string[]; reasons: string[] | null; devices: typeof subs }
    >();
    for (const s of subs) {
      // By account, not login: a login given up and taken by someone else is two people.
      const p = people.get(s.userId) ?? {
        id: s.userId,
        login: s.login,
        roles: s.roles,
        reasons: s.reasons,
        devices: [],
      };
      p.devices.push(s);
      people.set(s.userId, p);
    }

    // What each person would be told of now: waits past the mark, and Act now
    // items by the reason that covers them. A reason's first look is silent
    // (its `primed` mark): what was there before it was chosen isn't news.
    const due = dueWaits(waitingSessions(snap.agents), now);
    const plans = new Map<number, { waits: string[]; items: { key: string; primed: string }[]; primed: string[] }>();
    for (const [id, p] of people) {
      // The marks stay keyed by login, as they always were.
      const l = p.login.toLowerCase();
      const reasons = reasonsOf(p.reasons);
      const waits = reasons.includes('session') ? due.filter((w) => w.login.toLowerCase() === l).map(waitKey) : [];
      const chosen = reasons.filter((r) => r !== 'session');
      const work = this.o.workOf && chosen.length ? await this.workOf(p) : [];
      const items = announced(work, reasons).map((i) => ({
        key: actKey(l, i),
        primed: primedKey(l, choiceOf(i.reason)),
      }));
      plans.set(id, { waits, items, primed: chosen.map((r) => primedKey(l, r)) });
    }
    const all = [
      ...new Set([...plans.values()].flatMap((x) => [...x.waits, ...x.items.map((i) => i.key), ...x.primed])),
    ];
    if (all.length) {
      const sent = new Set(
        (await this.o.db.select({ key: pushSent.key }).from(pushSent).where(inArray(pushSent.key, all))).map(
          (r) => r.key,
        ),
      );
      // Seen now, announced or not: an item still in Act now in two days isn't announced again.
      await this.o.db
        .insert(pushSent)
        .values(all.map((key) => ({ key, sentAt: now.toISOString() })))
        .onConflictDoUpdate({ target: pushSent.key, set: { sentAt: sql`excluded.sent_at` } });
      // One push per person and device: the service worker shows all of it.
      for (const [id, plan] of plans) {
        const news =
          plan.waits.some((k) => !sent.has(k)) || plan.items.some((i) => sent.has(i.primed) && !sent.has(i.key));
        if (news) for (const d of people.get(id)?.devices ?? []) await this.push(d, now);
      }
    }
    // Marks of what is gone, after the ones still there were refreshed: a Hub
    // down for days doesn't announce again what was there all along.
    await this.o.db.delete(pushSent).where(lt(pushSent.sentAt, new Date(now.getTime() - MARK_KEEP_MS).toISOString()));
  }

  /** Their Act now; nothing when it can't be built (the next snapshot tries again). */
  private async workOf(p: { id: number; login: string; roles: string[] }): Promise<MyWork['items']> {
    try {
      return (await this.o.workOf?.({ id: p.id, login: p.login, roles: p.roles }))?.items ?? [];
    } catch (err) {
      this.o.log?.('push: work not built', { login: p.login, err: String(err) });
      return [];
    }
  }

  /** A push to one person's devices, now: the Settings test button. */
  async test(userId: number): Promise<number> {
    const subs = await this.o.db
      .select({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, userId));
    const now = this.o.now?.() ?? new Date();
    for (const s of subs) await this.push(s, now);
    return subs.length;
  }

  private async push(s: { id: number; endpoint: string }, now: Date) {
    const f = this.o.fetch ?? fetch;
    try {
      const res = await f(s.endpoint, {
        method: 'POST',
        headers: {
          authorization: vapidHeader(this.o.vapid, s.endpoint, this.o.publicUrl, now),
          ttl: '3600',
          urgency: 'high',
          'content-length': '0',
        },
      });
      if (res.status === 404 || res.status === 410) {
        // The browser dropped it (notifications turned off, app removed).
        await this.o.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
      } else if (res.ok) {
        this.o.info?.('push sent', { status: res.status, host: new URL(s.endpoint).host });
        await recordDelivery(this.o.db, 'push', { lastOkAt: now.toISOString() });
        await this.o.db
          .update(pushSubscriptions)
          .set({ lastSentAt: now.toISOString() })
          .where(eq(pushSubscriptions.id, s.id));
      } else {
        this.o.log?.('push refused', { status: res.status, host: new URL(s.endpoint).host });
        await recordDelivery(this.o.db, 'push', {
          lastErrorAt: now.toISOString(),
          lastError: `HTTP ${res.status} from ${new URL(s.endpoint).host}`,
        });
      }
    } catch (err) {
      this.o.log?.('push failed', { host: new URL(s.endpoint).host, err: String(err) });
      await recordDelivery(this.o.db, 'push', { lastErrorAt: now.toISOString(), lastError: String(err) });
    }
  }
}

/** For one person: their sessions waiting right now, for the service worker's notification. */
export function myWaits(snapWaiting: WaitingSession[], login: string, now: Date): WaitingSession[] {
  const l = login.toLowerCase();
  return snapWaiting.filter(
    (w) => w.login.toLowerCase() === l && now.getTime() - Date.parse(w.reportedAt) < OFFLINE_MS,
  );
}
