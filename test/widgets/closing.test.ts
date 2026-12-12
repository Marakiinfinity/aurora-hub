import { describe, expect, it } from 'vitest';
import { buildClosing, closingCard, waitsForPlanner } from '../../src/widgets/closing.js';
import type { SnapshotClosing } from '../../src/widgets/model.js';

const NOW = '2026-12-12T12:00:00.000Z';
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();

const pass = (number: number, over: Partial<SnapshotClosing> = {}): SnapshotClosing => ({
  number,
  title: `Issue ${number}`,
  url: `https://github.com/x/issues/${number}`,
  state: 'open',
  status: 'Waiting Review',
  epic: false,
  qa: 'qa-ann',
  run: number * 10,
  reportWrite: number * 100,
  reportPosted: true,
  reportedAt: hoursAgo(5),
  reportUrl: null,
  build: 'nightly-20261210',
  environment: 'Windows 11',
  merged: [number + 1000],
  openPr: false,
  closing: null,
  closingBy: null,
  closingAt: null,
  closingWrite: null,
  closingFailed: null,
  ...over,
});

describe('the closing queue', () => {
  it('waits for a planner while nobody answered, or an Accept GitHub didn’t take', () => {
    expect(waitsForPlanner(pass(1))).toBe(true);
    expect(waitsForPlanner(pass(1, { closing: 'accepted', closingWrite: 5 }))).toBe(false);
    expect(waitsForPlanner(pass(1, { closing: 'accepted', closingWrite: 5, closingFailed: 'nope' }))).toBe(true);
    expect(waitsForPlanner(pass(1, { closing: 'retest' }))).toBe(false);
    // The issue moved on since: closed and Done, back in Todo, an epic.
    expect(waitsForPlanner(pass(1, { state: 'closed', status: 'Done' }))).toBe(false);
    expect(waitsForPlanner(pass(1, { status: 'Todo' }))).toBe(false);
    expect(waitsForPlanner(pass(1, { epic: true }))).toBe(false);
  });

  it('lists the oldest Pass first, with what each answer does, and the last 7 days’ answers newest first', () => {
    const m = buildClosing(
      {
        computedAt: NOW,
        closing: [
          pass(1),
          pass(2, { reportedAt: hoursAgo(30), openPr: true }),
          pass(3, { state: 'closed' }),
          pass(4, { closing: 'accepted', closingBy: 'pm', closingAt: hoursAgo(2), state: 'closed', status: 'Done' }),
          pass(5, { closing: 'back', closingBy: 'pm', closingAt: hoursAgo(1), status: 'Todo' }),
          pass(6, { closing: 'retest', closingBy: 'pm', closingAt: hoursAgo(24 * 8) }),
        ],
      },
      true,
    );
    expect(m.items.map((i) => [i.number, Math.round(i.hours)])).toEqual([
      [2, 30],
      [1, 5],
      [3, 5],
    ]);
    expect(m.items[0]?.accept.blocked).toMatch(/open PR/);
    expect(m.items[2]).toMatchObject({ accept: { done: true }, back: { reopen: true, todo: true } });
    expect(m.recent.map((d) => [d.number, d.closing])).toEqual([
      [5, 'back'],
      [4, 'accepted'],
    ]);
  });

  it('counts the card: how many wait, the oldest, and the week’s answers', () => {
    expect(
      closingCard({
        computedAt: NOW,
        closing: [
          pass(1, { reportedAt: hoursAgo(50) }),
          pass(2),
          pass(3, { closing: 'accepted', closingAt: hoursAgo(3), state: 'closed', status: 'Done' }),
          pass(4, { closing: 'retest', closingAt: hoursAgo(3) }),
        ],
      }),
    ).toEqual({ waiting: 2, oldestHours: 50, accepted: 1, sentBack: 1 });
    expect(closingCard({ computedAt: NOW })).toEqual({ waiting: 0, oldestHours: null, accepted: 0, sentBack: 0 });
  });
});
