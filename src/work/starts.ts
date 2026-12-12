// Start work from the Hub (C3): a person asks one of their PCs to start a
// task on an issue; the desktop app asks them there (the owner's rule: the
// Hub may act on a PC, each action confirmed on it), makes the task's
// worktree with the Viewer's scripts/new-task.ps1 and starts a Claude
// session in the background on it (`claude --bg`), then says how it went.
// Once started, the Hub claims the issue for them, as Claim does.
//
// Held in this process's memory only, as the asks are (./asks.ts): a request
// waits an hour for its PC, and the outcome stays an hour to be read. A PC is
// offered while its tray asks for its requests (every few seconds with
// "Let me start tasks from the Hub" ticked): the PC must be on, the app
// running, for anyone to confirm there. One Hub process (docker-compose.yml).

import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { machineName } from './report.js';

/** How long a request waits for its PC, and an outcome stays to be read. */
export const START_WINDOW_MS = 60 * 60_000;
/** A PC whose tray hasn't asked for its requests for this long isn't offered. */
export const START_FRESH_MS = 30_000;
/** At most so many requests waiting a person, and kept per person. */
const WAITING_MAX = 5;
const KEPT_MAX = 20;

export type StartKind = 'feat' | 'fix';
export type StartState = 'asked' | 'started' | 'refused' | 'failed';

/** What the PC is asked to start. */
export interface StartOrder {
  id: string;
  number: number;
  title: string;
  url: string;
  /** The task's name for new-task.ps1 (its folder ../work/<name>, its branch <kind>/<name>). */
  name: string;
  kind: StartKind;
}

export interface Start extends StartOrder {
  machine: string;
  state: StartState;
  at: string;
  /** Why it failed, in the PC's words. */
  error?: string;
  /** The background session's short id (`claude attach <id>`). */
  agent?: string;
  /** Why the Hub couldn't claim it once started (someone else's meanwhile). */
  claim?: string;
}

interface Held extends Start {
  userId: number;
  since: number;
  settledAt?: number;
}

/**
 * A task's name from the issue's title: lowercase words and digits joined by dashes, as the Viewer's
 * Get-TaskSlug keeps them (so new-task.ps1 takes it as it is), accents off, at most 40 characters
 * of words, ending in the issue's number.
 */
export function taskName(title: string, n: number): string {
  const words = title
    .toLowerCase()
    .normalize('NFKD')
    // Accents off their letters: é is e.
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .split('-')
    .filter(Boolean);
  let name = '';
  for (const w of words) {
    const next = name ? `${name}-${w}` : w;
    if (next.length > 40) break;
    name = next;
  }
  // A branch ending in -<number> links the task to its issue (src/work/report.ts).
  return name ? `${name}-${n}` : `issue-${n}`;
}

/** A bug is fixed; anything else is a feature. */
export const taskKind = (issueType: string | null | undefined, labels: string[]): StartKind =>
  issueType?.toLowerCase() === 'bug' || labels.some((l) => l.toLowerCase() === 'bug') ? 'fix' : 'feat';

/** The PC's answer. */
export const settleBody = z.object({
  machine: machineName,
  state: z.enum(['started', 'refused', 'failed']),
  /** Cut to one line of 500 characters here: a long one is no reason to lose the answer. */
  error: z.string().max(10_000).optional(),
  agent: z
    .string()
    .regex(/^[0-9a-f]{8}$/)
    .optional(),
});
export type Settle = z.infer<typeof settleBody>;

const oneLine = (s: string, max: number) =>
  [...s]
    .map((ch) => (/\p{Cc}|\p{Cf}/u.test(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

export class StartStore {
  private starts: Held[] = [];
  /** When each PC's tray last asked: `${userId}\n${machine}`. */
  private polled = new Map<string, number>();

  private prune(now: number) {
    this.starts = this.starts.filter((s) => now - (s.settledAt ?? s.since) < START_WINDOW_MS);
    for (const [k, at] of this.polled) if (now - at > START_FRESH_MS) this.polled.delete(k);
  }

  /** A person's PCs whose tray asks for requests now. */
  pcs(userId: number, now: number): string[] {
    this.prune(now);
    return [...this.polled.keys()]
      .filter((k) => k.startsWith(`${userId}\n`))
      .map((k) => k.slice(String(userId).length + 1))
      .sort();
  }

  /** A person's requests, the latest first. */
  of(userId: number, now: number): Start[] {
    this.prune(now);
    return this.starts
      .filter((s) => s.userId === userId)
      .sort((a, b) => b.since - a.since)
      .map(({ userId: _, since: __, settledAt: ___, ...s }) => s);
  }

  /** Asks the PC; the same issue already waiting on it is that request. Null over the limit. */
  ask(userId: number, machine: string, order: Omit<StartOrder, 'id'>, now: number): Start | null {
    this.prune(now);
    const mine = this.starts.filter((s) => s.userId === userId);
    const same = mine.find((s) => s.state === 'asked' && s.machine === machine && s.number === order.number);
    if (same) return this.of(userId, now).find((s) => s.id === same.id) ?? null;
    if (mine.filter((s) => s.state === 'asked').length >= WAITING_MAX) return null;
    const held: Held = {
      ...order,
      title: oneLine(order.title, 200),
      id: randomBytes(16).toString('hex'),
      machine,
      state: 'asked',
      at: new Date(now).toISOString(),
      userId,
      since: now,
    };
    this.starts.push(held);
    // The oldest outcomes go first.
    const kept = this.starts.filter((s) => s.userId === userId);
    if (kept.length > KEPT_MAX) {
      const drop = new Set(kept.slice(0, kept.length - KEPT_MAX).filter((s) => s.state !== 'asked'));
      this.starts = this.starts.filter((s) => !drop.has(s));
    }
    const { userId: _, since: __, ...out } = held;
    return out;
  }

  /** The PC's tray asking: what waits for it, and it is offered from now on. */
  forPc(userId: number, machine: string, now: number): StartOrder[] {
    this.polled.set(`${userId}\n${machine}`, now);
    this.prune(now);
    return this.starts
      .filter((s) => s.userId === userId && s.machine === machine && s.state === 'asked')
      .map(({ id, number, title, url, name, kind }) => ({ id, number, title, url, name, kind }));
  }

  /** The PC's answer to one of its requests, once; the request as it now stands, or null. */
  settle(userId: number, id: string, s: Settle, now: number): Start | null {
    this.prune(now);
    const held = this.starts.find(
      (x) => x.id === id && x.userId === userId && x.machine === s.machine && x.state === 'asked',
    );
    if (!held) return null;
    held.state = s.state;
    held.settledAt = now;
    held.at = new Date(now).toISOString();
    if (s.error) held.error = oneLine(s.error, 500);
    if (s.agent) held.agent = s.agent;
    const { userId: _, since: __, settledAt: ___, ...out } = held;
    return out;
  }

  /** Why the Hub couldn't claim a request's issue once it started. */
  noteClaim(userId: number, id: string, why: string) {
    const held = this.starts.find((x) => x.id === id && x.userId === userId);
    if (held) held.claim = why;
  }
}
