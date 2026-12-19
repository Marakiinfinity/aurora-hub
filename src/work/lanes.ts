// The Agents page's lanes (B4): each PC's Claude sessions over time, from its
// reports. Each report samples the PC's state, the most urgent of its
// sessions' (waiting, then working, then idle; none: it reported with no
// session shown), and where they ran. The same as the PC's last span extends
// it; anything else starts a new one. A PC silent longer than GAP_MS was off
// in between. Kept KEEP_DAYS days. Nothing of what a session was asked or
// wrote: its state, its task's folder name and branch, and counts.
//
// GET /api/agents/lanes?days=1|7|14 (./route.ts) reads them: the team's
// (devs, maintainers, planners) for the team, a person's own for anyone
// else, with the PRs they see opened and merged on the lanes.

import { and, asc, desc, eq, gte, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { type AgentSession, agentSpans, type SpanPlace, users } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';

export const KEEP_DAYS = 14;
/** The spans the page offers, in days. */
export const LANE_DAYS = [1, 7, 14] as const;
/**
 * Reports come a minute after the last one ended: past four missed (a slow
 * report, a restart of the Hub), the PC was off in between.
 */
export const GAP_MS = 5 * 60_000;

export type LaneState = 'working' | 'waiting' | 'idle' | 'none';
const RANK: Record<LaneState, number> = { waiting: 3, working: 2, idle: 1, none: 0 };

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface Sample {
  state: LaneState;
  places: SpanPlace[];
}

/** A PC's state from its report: the main checkout's sessions and each task's. */
export function sampleOf(
  main: AgentSession[],
  tasks: { name: string; branch: string | null; sessions: AgentSession[] }[],
): Sample {
  const places: SpanPlace[] = [];
  for (const p of [{ name: '', branch: null, sessions: main }, ...tasks]) {
    if (!p.sessions.length) continue;
    const state = p.sessions.reduce<SpanPlace['state']>((m, s) => (RANK[s.state] > RANK[m] ? s.state : m), 'idle');
    places.push({ name: p.name, branch: p.branch, state, sessions: p.sessions.length });
  }
  places.sort((a, b) => RANK[b.state] - RANK[a.state] || a.name.localeCompare(b.name));
  return { state: places[0]?.state ?? 'none', places };
}

// Field by field: Postgres keeps a jsonb object's keys in an order of its own.
const placeKey = (p: SpanPlace) => [p.name, p.branch, p.state, p.sessions].join('\u0000');
const samePlaces = (a: SpanPlace[], b: SpanPlace[]) =>
  a.length === b.length && a.every((p, i) => placeKey(p) === placeKey(b[i] as SpanPlace));

/** Adds a report's sample to the PC's spans: the last one extended, or a new one. */
export async function recordSpan(tx: Db | Tx, userId: number, machine: string, sample: Sample, now: Date) {
  const at = now.toISOString();
  const [last] = await tx
    .select()
    .from(agentSpans)
    .where(and(eq(agentSpans.userId, userId), eq(agentSpans.machine, machine)))
    .orderBy(desc(agentSpans.untilAt))
    .limit(1);
  const lastAt = last ? Date.parse(iso(last.untilAt)) : Number.NaN;
  // A report from before the last one (a clock gone back) changes nothing.
  if (last && now.getTime() < lastAt) return;
  const near = last != null && now.getTime() - lastAt <= GAP_MS;
  if (near && last.state === sample.state && samePlaces(last.places, sample.places)) {
    await tx.update(agentSpans).set({ untilAt: at }).where(eq(agentSpans.id, last.id));
    return;
  }
  // It changed since the last report: the new span starts where that one ends, with no hole.
  await tx.insert(agentSpans).values({
    userId,
    machine,
    state: sample.state,
    places: sample.places,
    fromAt: near ? new Date(lastAt).toISOString() : at,
    untilAt: at,
  });
}

/** Forgets the spans older than KEEP_DAYS. */
export async function pruneSpans(db: Db, now: Date) {
  const before = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString();
  const gone = await db.delete(agentSpans).where(lt(agentSpans.untilAt, before)).returning({ id: agentSpans.id });
  return gone.length;
}

export interface SpanRow {
  login: string;
  machine: string;
  state: LaneState;
  places: SpanPlace[];
  fromAt: string;
  untilAt: string;
}

/** The spans still going on `since`, everyone's or one person's, the oldest first. */
export async function loadSpans(db: Db, since: Date, userId?: number): Promise<SpanRow[]> {
  const after = gte(agentSpans.untilAt, since.toISOString());
  const rows = await db
    .select({
      login: users.login,
      machine: agentSpans.machine,
      state: agentSpans.state,
      places: agentSpans.places,
      fromAt: agentSpans.fromAt,
      untilAt: agentSpans.untilAt,
    })
    .from(agentSpans)
    .innerJoin(users, eq(users.githubId, agentSpans.userId))
    .where(userId == null ? after : and(after, eq(agentSpans.userId, userId)))
    .orderBy(asc(agentSpans.fromAt), asc(agentSpans.id));
  return rows.map((r) => ({ ...r, fromAt: iso(r.fromAt), untilAt: iso(r.untilAt) }));
}

export interface LaneSegment {
  from: string;
  until: string;
  state: LaneState;
  /** Where its sessions ran, the most urgent first: MAX_PLACES at most. */
  places: SpanPlace[];
}

export interface LanePr {
  number: number;
  title: string;
  kind: 'opened' | 'merged';
  at: string;
}

export interface Lane {
  machine: string;
  /** Its stretches, at most SLOTS: each the most urgent state of its time. */
  segments: LaneSegment[];
  prs: LanePr[];
  /** Its last report in the span. */
  lastAt: string;
  /** It reported within GAP_MS: its last stretch runs to now. */
  live: boolean;
  /** Its state at its last report; off when it isn't live. */
  current: LaneState | 'off';
  /** Its time in each state over the span, in milliseconds, from the spans themselves. */
  totals: Record<LaneState, number>;
}

export interface LanesModel {
  since: string;
  now: string;
  days: number;
  /** The reader sees the team's lanes, not only their own. */
  team: boolean;
  /** The reader may forget anyone's offline PC (a maintainer or a planner), not only their own. */
  forgetsAll?: boolean;
  /** A PC silent this long is offline, and may be forgotten (POST /api/work/machines/forget). */
  offlineMs?: number;
  people: { login: string; lanes: Lane[] }[];
}

/** A PR as the lanes place it: opened, merged, or both, in the span. */
export interface LanePrInput {
  number: number;
  title: string;
  author: string | null;
  headRef: string | null;
  createdAt: string | null;
  mergedAt: string | null;
}

/**
 * A lane's stretches at most: the span cut in as many slots, each taking the
 * most urgent state of its time (a short wait still shows), like ones next
 * to each other joined. 24 hours: a slot of 86 seconds, about a report.
 */
export const SLOTS = 1000;
export const MAX_PLACES = 8;

function joinPlaces(into: Map<string, SpanPlace>, places: SpanPlace[]) {
  for (const p of places) {
    const had = into.get(p.name);
    if (!had) into.set(p.name, p);
    else
      into.set(p.name, {
        ...had,
        branch: had.branch ?? p.branch,
        state: RANK[p.state] > RANK[had.state] ? p.state : had.state,
        sessions: Math.max(had.sessions, p.sessions),
      });
  }
}

const placesOf = (m: Map<string, SpanPlace>) =>
  [...m.values()].sort((a, b) => RANK[b.state] - RANK[a.state] || a.name.localeCompare(b.name)).slice(0, MAX_PLACES);

/** One PC's spans, the oldest first, as a lane over [since, now]. */
function laneOf(machine: string, spans: SpanRow[], since: number, now: number): Lane {
  const lastAt = spans.reduce(
    (m, r) => (Date.parse(r.untilAt) > Date.parse(m) ? r.untilAt : m),
    spans[0]?.untilAt ?? '',
  );
  const live = now - Date.parse(lastAt) <= GAP_MS;
  const last = spans[spans.length - 1];
  const totals: Record<LaneState, number> = { working: 0, waiting: 0, idle: 0, none: 0 };
  const width = (now - since) / SLOTS;
  const slots: { rank: number; state: LaneState; places: Map<string, SpanPlace> }[] = [];
  spans.forEach((r, i) => {
    const from = Math.max(Date.parse(r.fromAt), since);
    // A live PC's last stretch runs to now, as its next report will say.
    const until = Math.min(live && i === spans.length - 1 ? now : Date.parse(r.untilAt), now);
    if (until < from) return;
    totals[r.state] += until - from;
    const first = Math.min(Math.floor((from - since) / width), SLOTS - 1);
    const end = Math.min(Math.max(Math.ceil((until - since) / width), first + 1), SLOTS);
    for (let k = first; k < end; k++) {
      const slot = slots[k];
      if (!slot) slots[k] = { rank: RANK[r.state], state: r.state, places: new Map() };
      else if (RANK[r.state] > slot.rank) Object.assign(slot, { rank: RANK[r.state], state: r.state });
      joinPlaces((slots[k] as (typeof slots)[number]).places, r.places);
    }
  });
  // Slots next to each other in one state make one stretch.
  const runs: { from: number; until: number; state: LaneState; places: Map<string, SpanPlace> }[] = [];
  for (let k = 0; k < SLOTS; k++) {
    const slot = slots[k];
    if (!slot) continue;
    const start = since + k * width;
    const prev = runs[runs.length - 1];
    if (prev && prev.state === slot.state && slots[k - 1]) {
      prev.until = start + width;
      joinPlaces(prev.places, [...slot.places.values()]);
    } else runs.push({ from: start, until: start + width, state: slot.state, places: new Map(slot.places) });
  }
  const segments: LaneSegment[] = runs.map((r) => ({
    from: new Date(r.from).toISOString(),
    until: new Date(r.until).toISOString(),
    state: r.state,
    places: placesOf(r.places),
  }));
  return {
    machine,
    segments,
    prs: [],
    lastAt,
    live,
    current: live && last ? last.state : 'off',
    totals,
  };
}

/**
 * The lanes from the spans: a lane per PC, its people with the latest
 * activity first. Each PR goes on its author's PC whose task had its branch
 * in the span, or else on their PC last active; someone with no PC in the
 * span gets none.
 */
export function buildLanes(
  rows: SpanRow[],
  prs: LanePrInput[],
  o: { since: Date; now: Date; days: number; team: boolean },
): LanesModel {
  const since = o.since.getTime();
  const now = o.now.getTime();
  const byPerson = new Map<string, { login: string; pcs: Map<string, SpanRow[]> }>();
  for (const r of rows) {
    const key = r.login.toLowerCase();
    const person = byPerson.get(key) ?? { login: r.login, pcs: new Map<string, SpanRow[]>() };
    byPerson.set(key, person);
    const spans = person.pcs.get(r.machine);
    if (spans) spans.push(r);
    else person.pcs.set(r.machine, [r]);
  }
  const people = [...byPerson.entries()].map(([key, p]) => {
    const lanes = [...p.pcs.entries()]
      .map(([machine, spans]) => ({
        lane: laneOf(machine, spans, since, now),
        branches: new Set(spans.flatMap((r) => r.places.flatMap((x) => (x.branch ? [x.branch] : [])))),
      }))
      .sort(
        (a, b) => Date.parse(b.lane.lastAt) - Date.parse(a.lane.lastAt) || a.lane.machine.localeCompare(b.lane.machine),
      );
    const inSpan = (t: string | null): t is string => t != null && Date.parse(t) >= since && Date.parse(t) <= now;
    for (const pr of prs) {
      if (pr.author?.toLowerCase() !== key) continue;
      const branch = pr.headRef;
      const lane = ((branch ? lanes.find((l) => l.branches.has(branch)) : undefined) ?? lanes[0])?.lane;
      if (!lane) continue;
      if (inSpan(pr.createdAt)) lane.prs.push({ number: pr.number, title: pr.title, kind: 'opened', at: pr.createdAt });
      if (inSpan(pr.mergedAt)) lane.prs.push({ number: pr.number, title: pr.title, kind: 'merged', at: pr.mergedAt });
    }
    for (const l of lanes) l.lane.prs.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return { login: p.login, lanes: lanes.map((l) => l.lane) };
  });
  people.sort(
    (a, b) =>
      Date.parse(b.lanes[0]?.lastAt ?? '') - Date.parse(a.lanes[0]?.lastAt ?? '') || a.login.localeCompare(b.login),
  );
  return {
    since: o.since.toISOString(),
    now: o.now.toISOString(),
    days: o.days,
    team: o.team,
    people,
  };
}
