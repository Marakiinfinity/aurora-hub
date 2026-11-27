// Crashes: the crash reports grouped by the signature the crash triage wrote
// (src/domain/crash-report.ts). The triage keeps one open issue per
// signature, the oldest, and closes the next reports as its duplicates: a
// group is that issue, and its count every report signed alike, closed ones
// included. A group with no open issue left (fixed, or closed by hand) is
// gone from the card.
//
// The crash rows are kept by webhooks and a read of what changed: a webhook
// lost (an issue closed, deleted, moved or unlabelled) would never be put
// right. The open issues, read again in full every 10 minutes, have the last
// word on which reports are open and which carry the label.

import { TRIAGED_LABEL } from '../domain/crash-report.js';

/** A crash report issue as the database holds it. */
export interface SnapshotCrash {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed';
  triaged: boolean;
  signature: string | null;
  version: string | null;
  kind: string | null;
  os: string | null;
  createdAt: string | null;
}

export interface CrashIssueView {
  number: number;
  title: string;
  url: string;
  createdAt: string | null;
}

export interface CrashGroupView {
  /** As the reference issue's body writes it. */
  signature: string;
  /** The open issue the triage closes the next reports against: the oldest open one. */
  reference: CrashIssueView;
  kind: string | null;
  /** Every report signed alike, open or closed. */
  reports: number;
  /** Those of the last 7 days. */
  recent: number;
  first: string | null;
  last: string | null;
  /** Versions reported, the latest report's first. */
  versions: string[];
  /** System families, the most reported first. */
  systems: string[];
}

export interface CrashesModel {
  /** Most reports in the last 7 days first, then the latest report. */
  groups: CrashGroupView[];
  /** Open crash reports the triage hasn't labelled yet, oldest first. */
  waiting: CrashIssueView[];
  /** Open ones it labelled without a signature (a module without an id): to group by hand. */
  unsigned: CrashIssueView[];
}

const WEEK = 7 * 86_400_000;
const view = (c: SnapshotCrash): CrashIssueView => ({
  number: c.number,
  title: c.title,
  url: c.url,
  createdAt: c.createdAt,
});
const byCreated = (a: SnapshotCrash, b: SnapshotCrash) =>
  (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.number - b.number;

function asOpenIssues(c: SnapshotCrash, openIssues: Map<number, string[]>): SnapshotCrash {
  const labels = openIssues.get(c.number);
  if (!labels) return c.state === 'open' ? { ...c, state: 'closed' } : c;
  return { ...c, state: 'open', triaged: labels.some((l) => l.toLowerCase() === TRIAGED_LABEL) };
}

/**
 * `openIssues`: every open issue's labels, by number, when the Hub has read
 * them: a crash report not among them is closed, and one among them carries
 * the label as they say.
 */
export function buildCrashes(all: SnapshotCrash[], now: Date, openIssues?: Map<number, string[]>): CrashesModel {
  const crashes = openIssues ? all.map((c) => asOpenIssues(c, openIssues)) : all;
  // A signature compares as -eq does, ignoring case.
  const groups = new Map<string, SnapshotCrash[]>();
  for (const c of crashes) {
    if (!c.triaged || !c.signature) continue;
    const key = c.signature.toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  const since = new Date(now.getTime() - WEEK).toISOString();
  const out: CrashGroupView[] = [];
  for (const reports of groups.values()) {
    const open = reports.filter((c) => c.state === 'open').sort((a, b) => a.number - b.number);
    const reference = open[0];
    if (!reference?.signature) continue;
    const dated = [...reports].sort(byCreated);
    const versions = [
      ...new Set(
        [...dated]
          .reverse()
          .map((c) => c.version)
          .filter((v): v is string => !!v),
      ),
    ];
    const systems = new Map<string, number>();
    for (const c of reports) if (c.os) systems.set(c.os, (systems.get(c.os) ?? 0) + 1);
    out.push({
      signature: reference.signature,
      reference: view(reference),
      kind: reference.kind,
      reports: reports.length,
      recent: reports.filter((c) => (c.createdAt ?? '') >= since).length,
      first: dated[0]?.createdAt ?? null,
      last: dated.at(-1)?.createdAt ?? null,
      versions,
      systems: [...systems].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([s]) => s),
    });
  }
  out.sort(
    (a, b) =>
      b.recent - a.recent || (b.last ?? '').localeCompare(a.last ?? '') || a.reference.number - b.reference.number,
  );
  const open = crashes.filter((c) => c.state === 'open').sort(byCreated);
  return {
    groups: out,
    // A body that is a crash report: its version was read.
    waiting: open.filter((c) => !c.triaged && c.version).map(view),
    unsigned: open.filter((c) => c.triaged && !c.signature).map(view),
  };
}
