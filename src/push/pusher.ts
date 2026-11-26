// Tells a person, on the devices where they turned it on, when one of their
// Claude sessions has been waiting for them a few minutes. Runs on each
// widget snapshot (a reporter reports every minute, so a wait is seen within
// a minute or so of passing the mark); each wait is announced once.

import { eq, inArray, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { pushSent, pushSubscriptions, users } from '../db/schema.js';
import { recordDelivery } from '../notify/notifier.js';
import type { Snapshot } from '../widgets/model.js';
import { OFFLINE_MS, type WaitingSession, waitingSessions } from '../widgets/work.js';
import { type Vapid, vapidHeader } from './vapid.js';

/** Waiting this long earns a notification. */
export const WAIT_NOTIFY_MS = 3 * 60_000;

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
}

/** The waits due a notification now: past the mark, from a reporter still reporting. */
export function dueWaits(waiting: WaitingSession[], now: Date): WaitingSession[] {
  const t = now.getTime();
  return waiting.filter(
    (w) => w.since && t - Date.parse(w.since) >= WAIT_NOTIFY_MS && t - Date.parse(w.reportedAt) < OFFLINE_MS,
  );
}

const waitKey = (w: WaitingSession) => `${w.login.toLowerCase()}/${w.machine}/${w.id}/${w.since}`;

export class Pusher {
  private running: Promise<void> = Promise.resolve();

  constructor(private o: PusherOptions) {}

  onSnapshot(snap: Snapshot): Promise<void> {
    this.running = this.running.then(() => this.run(snap)).catch((err) => this.o.log?.('push failed', err));
    return this.running;
  }

  private async run(snap: Snapshot) {
    const now = this.o.now?.() ?? new Date();
    const due = dueWaits(waitingSessions(snap.agents), now);
    // Old marks go: a wait is a few hours at most.
    await this.o.db.delete(pushSent).where(lt(pushSent.sentAt, new Date(now.getTime() - 2 * 86_400_000).toISOString()));
    if (!due.length) return;
    const keys = due.map(waitKey);
    const sent = new Set(
      (await this.o.db.select({ key: pushSent.key }).from(pushSent).where(inArray(pushSent.key, keys))).map(
        (r) => r.key,
      ),
    );
    const fresh = due.filter((w) => !sent.has(waitKey(w)));
    if (!fresh.length) return;
    await this.o.db
      .insert(pushSent)
      .values(fresh.map((w) => ({ key: waitKey(w), sentAt: now.toISOString() })))
      .onConflictDoNothing();
    // One push per person and device: the service worker shows all their waits.
    const logins = [...new Set(fresh.map((w) => w.login.toLowerCase()))];
    const subs = await this.o.db
      .select({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint, login: users.login })
      .from(pushSubscriptions)
      .innerJoin(users, eq(users.githubId, pushSubscriptions.userId));
    for (const s of subs.filter((x) => logins.includes(x.login.toLowerCase()))) await this.push(s, now);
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
