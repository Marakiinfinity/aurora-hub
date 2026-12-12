// The Agents page's lanes (src/work/lanes.ts): a PC's state from its report,
// its spans kept from report to report, and the lanes built from them.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { type AgentSession, agentSpans, users } from '../../src/db/schema.js';
import {
  buildLanes,
  GAP_MS,
  type LanePrInput,
  loadSpans,
  pruneSpans,
  recordSpan,
  SLOTS,
  type SpanRow,
  sampleOf,
} from '../../src/work/lanes.js';
import { testDb } from '../helpers/db.js';

const s = (id: string, state: AgentSession['state']): AgentSession => ({
  id,
  state,
  startedAt: null,
  lastAt: null,
});

describe('sampleOf', () => {
  it('takes the most urgent state of every session, and where each ran, the most urgent first', () => {
    expect(
      sampleOf(
        [s('a1', 'idle')],
        [
          { name: 'hud-932', branch: 'fix/hud-932', sessions: [s('b1', 'working'), s('b2', 'idle')] },
          { name: 'gaze', branch: 'feat/gaze', sessions: [s('c1', 'waiting')] },
          { name: 'quiet', branch: 'feat/quiet', sessions: [] },
        ],
      ),
    ).toEqual({
      state: 'waiting',
      places: [
        { name: 'gaze', branch: 'feat/gaze', state: 'waiting', sessions: 1 },
        { name: 'hud-932', branch: 'fix/hud-932', state: 'working', sessions: 2 },
        { name: '', branch: null, state: 'idle', sessions: 1 },
      ],
    });
  });

  it('none when the PC shows no session', () => {
    expect(sampleOf([], [{ name: 'quiet', branch: null, sessions: [] }])).toEqual({ state: 'none', places: [] });
  });
});

describe('recordSpan', () => {
  let db: Db;
  let close: () => Promise<void>;
  const T0 = Date.parse('2026-12-11T10:00:00Z');
  const at = (min: number) => new Date(T0 + min * 60_000);
  const working = sampleOf([], [{ name: 'gaze', branch: 'feat/gaze', sessions: [s('a1', 'working')] }]);
  const waiting = sampleOf([], [{ name: 'gaze', branch: 'feat/gaze', sessions: [s('a1', 'waiting')] }]);
  const spans = async () =>
    (await loadSpans(db, at(-60))).map((r) => [r.state, r.fromAt.slice(11, 16), r.untilAt.slice(11, 16)]);

  beforeEach(async () => {
    ({ db, close } = await testDb());
    await db.insert(users).values({ githubId: 1, login: 'alice', name: null, avatarUrl: null });
  });
  afterEach(async () => close());

  it('extends the last span while nothing changes, starts one where it changed, and leaves a hole when the PC was off', async () => {
    await recordSpan(db, 1, 'desk', working, at(0));
    await recordSpan(db, 1, 'desk', working, at(1));
    await recordSpan(db, 1, 'desk', working, at(2));
    await recordSpan(db, 1, 'desk', waiting, at(3));
    // Silent more than GAP_MS: off in between.
    await recordSpan(db, 1, 'desk', waiting, at(3 + GAP_MS / 60_000 + 1));
    expect(await spans()).toEqual([
      ['working', '10:00', '10:02'],
      ['waiting', '10:02', '10:03'],
      ['waiting', '10:09', '10:09'],
    ]);
  });

  it('a session moving to another task is a new span, though the state is the same', async () => {
    await recordSpan(db, 1, 'desk', working, at(0));
    await recordSpan(
      db,
      1,
      'desk',
      sampleOf([], [{ name: 'hud', branch: null, sessions: [s('a1', 'working')] }]),
      at(1),
    );
    expect((await loadSpans(db, at(-60))).map((r) => r.places.map((p) => p.name))).toEqual([['gaze'], ['hud']]);
  });

  it('each PC has its own spans, and a report older than the last changes nothing', async () => {
    await recordSpan(db, 1, 'desk', working, at(5));
    await recordSpan(db, 1, 'laptop', waiting, at(0));
    await recordSpan(db, 1, 'desk', waiting, at(4));
    expect((await loadSpans(db, at(-60))).map((r) => [r.machine, r.state])).toEqual([
      ['laptop', 'waiting'],
      ['desk', 'working'],
    ]);
  });

  it('reads one person’s, or those still going at the start of the span; forgets them after 14 days', async () => {
    await db.insert(users).values({ githubId: 2, login: 'bo', name: null, avatarUrl: null });
    await recordSpan(db, 1, 'desk', working, at(0));
    await recordSpan(db, 2, 'pc', working, at(10));
    expect((await loadSpans(db, at(5))).map((r) => r.login)).toEqual(['bo']);
    expect((await loadSpans(db, at(-60), 1)).map((r) => r.login)).toEqual(['alice']);
    expect(await pruneSpans(db, new Date(T0 + 14 * 86_400_000 + 5 * 60_000))).toBe(1);
    expect(await db.select({ id: agentSpans.id }).from(agentSpans)).toHaveLength(1);
  });
});

describe('buildLanes', () => {
  const NOW = new Date('2026-12-11T12:00:00Z');
  const SINCE = new Date('2026-12-10T12:00:00Z');
  const place = (name: string, branch: string | null) => [{ name, branch, state: 'working' as const, sessions: 1 }];
  const row = (login: string, machine: string, from: string, until: string, branch: string | null = null): SpanRow => ({
    login,
    machine,
    state: 'working',
    places: branch ? place('t', branch) : [],
    fromAt: from,
    untilAt: until,
  });
  const pr = (over: Partial<LanePrInput>): LanePrInput => ({
    number: 1,
    title: 'A PR',
    author: 'alice',
    headRef: null,
    createdAt: null,
    mergedAt: null,
    ...over,
  });

  it('a lane per PC, people with the latest activity first, a span started before cut to the start', () => {
    const m = buildLanes(
      [
        row('alice', 'desk', '2026-12-10T08:00:00.000Z', '2026-12-10T20:00:00.000Z'),
        row('bo', 'pc', '2026-12-11T09:00:00.000Z', '2026-12-11T11:59:00.000Z'),
        row('alice', 'laptop', '2026-12-11T10:00:00.000Z', '2026-12-11T10:30:00.000Z'),
      ],
      [],
      { since: SINCE, now: NOW, days: 1, team: true },
    );
    expect(m.people.map((p) => [p.login, p.lanes.map((l) => [l.machine, l.live])])).toEqual([
      ['bo', [['pc', true]]],
      [
        'alice',
        [
          ['laptop', false],
          ['desk', false],
        ],
      ],
    ]);
    expect(m.people[1]?.lanes[1]?.segments[0]?.from).toBe(SINCE.toISOString());
  });

  it('keeps at most SLOTS stretches, a short wait among them, and counts the time from the spans', () => {
    // A turn a minute for a day: working 50 s, idle 10 s, one wait of 20 s at noon yesterday.
    const rows: SpanRow[] = [];
    for (let t = SINCE.getTime(); t < NOW.getTime(); t += 60_000) {
      const at = (ms: number) => new Date(t + ms).toISOString();
      rows.push({ ...row('alice', 'desk', at(0), at(50_000)), state: 'working' });
      rows.push({ ...row('alice', 'desk', at(50_000), at(60_000)), state: 'idle' });
    }
    rows.push({ ...row('alice', 'desk', '2026-12-10T12:30:00.000Z', '2026-12-10T12:30:20.000Z'), state: 'waiting' });
    rows.sort((a, b) => Date.parse(a.fromAt) - Date.parse(b.fromAt));
    const lane = buildLanes(rows, [], { since: SINCE, now: NOW, days: 1, team: true }).people[0]?.lanes[0];
    expect(lane?.segments.length).toBeLessThanOrEqual(SLOTS);
    expect(lane?.segments.filter((x) => x.state === 'waiting')).toHaveLength(1);
    expect(lane?.totals.waiting).toBe(20_000);
    expect(Math.round((lane?.totals.working ?? 0) / 3_600_000)).toBe(20);
    expect(lane?.current).toBe('idle');
    expect(lane?.live).toBe(true);
  });

  it('a PC not heard from for GAP_MS is off now, its last stretch ending at its last report', () => {
    const until = new Date(NOW.getTime() - GAP_MS - 60_000).toISOString();
    const lane = buildLanes([row('alice', 'desk', '2026-12-11T10:00:00.000Z', until)], [], {
      since: SINCE,
      now: NOW,
      days: 1,
      team: true,
    }).people[0]?.lanes[0];
    expect([lane?.current, lane?.live]).toEqual(['off', false]);
    expect(Date.parse(lane?.segments[0]?.until ?? '')).toBeLessThan(NOW.getTime() - GAP_MS);
  });

  it("puts a PR on the PC whose task had its branch, or else on its author's PC last active; none outside the span", () => {
    const m = buildLanes(
      [
        row('alice', 'desk', '2026-12-11T08:00:00.000Z', '2026-12-11T09:00:00.000Z', 'feat/gaze'),
        row('alice', 'laptop', '2026-12-11T10:00:00.000Z', '2026-12-11T11:00:00.000Z'),
      ],
      [
        pr({ number: 7, headRef: 'feat/gaze', createdAt: '2026-12-11T08:30:00Z', mergedAt: '2026-12-11T11:30:00Z' }),
        pr({ number: 8, headRef: 'fix/other', createdAt: '2026-12-11T10:15:00Z' }),
        pr({ number: 9, createdAt: '2026-12-01T10:00:00Z' }),
        pr({ number: 10, author: 'nobody', createdAt: '2026-12-11T10:15:00Z' }),
      ],
      { since: SINCE, now: NOW, days: 1, team: true },
    );
    const lanes = Object.fromEntries(
      (m.people[0]?.lanes ?? []).map((l) => [l.machine, l.prs.map((p) => `${p.number} ${p.kind}`)]),
    );
    expect(lanes).toEqual({ desk: ['7 opened', '7 merged'], laptop: ['8 opened'] });
  });
});
