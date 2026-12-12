// The planners' closing queue (#183; src/qa/closing.ts keeps the words): the
// issues a QA's Pass leaves for a planner to close, as `/plan/closing` lists
// them and the Control room's To close card counts them. Pure functions of
// the snapshot's `closing`; the route adds what this Hub may write.

import {
  type AcceptPlan,
  acceptPlan,
  type ReportPlan,
  type ReportSituation,
  reportPlan,
  waitsToClose,
} from '../domain/qa-runs.js';
import type { Snapshot, SnapshotClosing } from './model.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A Pass waiting for a planner, with what each answer would do now. */
export interface ClosingItem {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  status: string | null;
  qa: string;
  reportedAt: string;
  reportUrl: string | null;
  build: string;
  environment: string;
  merged: number[];
  openPr: boolean;
  /** Waiting since the report, in hours. */
  hours: number;
  /** What Accept does, or why it can't now. */
  accept: AcceptPlan;
  /** What Back to dev does: what a Fail does (src/domain/qa-runs.ts reportPlan). */
  back: ReportPlan['fail'];
  /** An earlier Accept or Back to dev GitHub didn't take, with why: it waits again. */
  failed: string | null;
  /**
   * The QA's comment is on GitHub, but its write isn't done in the Hub (read back after a failed
   * try): the App's close follows a comment the Hub posted, so Accept needs a planner's note.
   */
  needsNote: boolean;
}

/** A planner's word in the last 7 days, newest first: what left the queue. */
export interface ClosingDecided {
  number: number;
  title: string;
  url: string;
  qa: string;
  closing: 'accepted' | 'retest' | 'back';
  by: string;
  at: string;
}

export interface ClosingModel {
  computedAt: string;
  /** The oldest Pass first. */
  items: ClosingItem[];
  recent: ClosingDecided[];
}

/** Whether the Pass still waits for a planner: no word yet, or an answer GitHub didn't take; and the issue still waits for it. */
export const waitsForPlanner = (c: SnapshotClosing) =>
  (c.closing === null || c.closingFailed !== null) && waitsToClose(c);

const situation = (c: SnapshotClosing, board: boolean): ReportSituation => ({
  state: c.state,
  epic: c.epic,
  merged: c.merged,
  openPr: c.openPr,
  board,
  status: c.status,
});

/** The queue as a planner reads it; `board`: `writes.status`, the board moving with an answer. */
export function buildClosing(snap: Pick<Snapshot, 'closing' | 'computedAt'>, board: boolean): ClosingModel {
  const now = Date.parse(snap.computedAt);
  const rows = snap.closing ?? [];
  const items = rows
    .filter(waitsForPlanner)
    .sort((a, b) => a.reportedAt.localeCompare(b.reportedAt) || a.number - b.number)
    .map(
      (c): ClosingItem => ({
        number: c.number,
        title: c.title,
        url: c.url,
        state: c.state,
        status: c.status,
        qa: c.qa,
        reportedAt: c.reportedAt,
        reportUrl: c.reportUrl,
        build: c.build,
        environment: c.environment,
        merged: c.merged,
        openPr: c.openPr,
        hours: Math.max(0, (now - Date.parse(c.reportedAt)) / HOUR),
        accept: acceptPlan(situation(c, board)),
        back: reportPlan(situation(c, board)).fail,
        failed: c.closingFailed,
        needsNote: !c.reportPosted,
      }),
    );
  const week = now - 7 * DAY;
  const recent = rows
    .filter((c) => c.closing && c.closingAt && Date.parse(c.closingAt) >= week && !waitsForPlanner(c))
    .sort((a, b) => (b.closingAt ?? '').localeCompare(a.closingAt ?? ''))
    .map(
      (c): ClosingDecided => ({
        number: c.number,
        title: c.title,
        url: c.url,
        qa: c.qa,
        closing: c.closing as ClosingDecided['closing'],
        by: c.closingBy ?? '',
        at: c.closingAt as string,
      }),
    );
  return { computedAt: snap.computedAt, items, recent };
}

/** The Control room's To close card: how many wait, the oldest, and the last 7 days' answers. */
export interface ClosingCard {
  waiting: number;
  oldestHours: number | null;
  accepted: number;
  sentBack: number;
}

export function closingCard(snap: Pick<Snapshot, 'closing' | 'computedAt'>): ClosingCard {
  // The board switch changes what an answer does, not what waits.
  const m = buildClosing(snap, false);
  return {
    waiting: m.items.length,
    oldestHours: m.items[0]?.hours ?? null,
    accepted: m.recent.filter((d) => d.closing === 'accepted').length,
    sentBack: m.recent.filter((d) => d.closing !== 'accepted').length,
  };
}
