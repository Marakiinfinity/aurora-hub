// Words for Pulse and My machines, pure, for the tests (test/web/format.test.ts).

const DAY = 86_400_000;

/**
 * A due date in days, as src/widgets/phase2.ts isOverdue counts it: due
 * days are whole days, overdue once that whole day has passed. "due in 5 d",
 * "due today", "2 d overdue".
 */
export function dueText(dueOn: string, now = Date.now()): string {
  const past = now - Date.parse(dueOn);
  if (past >= DAY) return `${Math.floor(past / DAY)} d overdue`;
  if (past >= 0) return 'due today';
  return `due in ${Math.ceil(-past / DAY)} d`;
}

/** Which reporter a PC runs, from the version it sends: the desktop app's is `app-x.y.z`, the script's a number. */
export function reporterKind(v: string | null): string {
  if (!v) return 'Reporter';
  return v.startsWith('app-') ? `Desktop app ${v.slice(4)}` : `hub-reporter.ps1 ${/^\d/.test(v) ? `v${v}` : v}`;
}

/** The desktop app's version (`app-0.3.0`), or the script's number; none for another. */
function versionOf(v: string | null): { app: boolean; parts: number[] } | null {
  if (!v) return null;
  const app = v.startsWith('app-');
  if (!app && !/^\d/.test(v)) return null;
  return { app, parts: (app ? v.slice(4) : v).split('.').map((n) => Number.parseInt(n, 10) || 0) };
}

/** `parts` is at least `from`, part by part. */
function atLeast(parts: number[], from: number[]): boolean {
  for (let i = 0; i < from.length; i++) {
    const a = parts[i] ?? 0;
    if (a !== from[i]) return a > (from[i] ?? 0);
  }
  return true;
}

/** The first versions to send a session's Remote Control id: the desktop app's, and the script's. */
const LINKS_FROM_APP = [0, 3, 0];
const LINKS_FROM_SCRIPT = [10];

/** Whether a PC's reporter sends its sessions' Remote Control ids (docs/reporter.md, "Open this session"). */
export function sendsLinks(v: string | null): boolean {
  const version = versionOf(v);
  if (!version) return false;
  return atLeast(version.parts, version.app ? LINKS_FROM_APP : LINKS_FROM_SCRIPT);
}

/**
 * How to get Remote Control links, for PCs that report with none: what to
 * update first (none when every reporter sends them), and whether one is the
 * desktop app, whose tray opens a waiting session too.
 */
export function linkHint(versions: (string | null)[]): { update: string | null; tray: boolean } {
  const old = versions.filter((v) => !sendsLinks(v)).map(versionOf);
  const app = old.some((v) => v?.app);
  const script = old.some((v) => v && !v.app);
  const what = [
    app ? 'the desktop app to 0.3.0 or later' : null,
    script ? 'hub-reporter.ps1 to version 10 or later (download it again and run -Setup)' : null,
  ].filter(Boolean);
  return {
    update: what.length ? `Update ${what.join(', and ')}` : null,
    tray: versions.some((v) => versionOf(v)?.app),
  };
}

/**
 * How long a PC has been silent by the Hub's clock, not the browser's: when
 * it last reported and when its model was computed are both the Hub's times,
 * and the browser only counts the time since it received the model. A model
 * read late makes it less, never more: what it allows (Forget this PC, which
 * the Hub refuses for a PC still reporting) comes late, never early.
 * `receivedAt` and `now` are on one clock of the browser's: its steady one
 * (performance.now()) on My machines, which a correction of the PC's clock
 * doesn't move.
 */
export function silentMs(reportedAt: string, computedAt: string, receivedAt: number, now: number): number {
  return Date.parse(computedAt) - Date.parse(reportedAt) + Math.max(0, now - receivedAt);
}

/** What a PC's reporter tells of its setup that needs doing, in its words: the desktop app's settings, or the script's command. */
export function setupNotes(
  m: { hook?: 'on' | 'partial' | 'off' | null; rulesBehind?: string[] | null },
  version: string | null,
): string[] {
  const script = versionOf(version)?.app === false;
  const notes: string[] = [];
  if (m.hook === 'off')
    notes.push(
      `Claude's hook is off: its sessions don't show here. ${script ? 'Run hub-reporter.ps1 -InstallHook on this PC.' : "Turn it on in the desktop app's settings."}`,
    );
  if (m.hook === 'partial')
    notes.push(
      `Claude's hook is only partly set (an older version's): ${script ? 'restart the reporter, or run hub-reporter.ps1 -InstallHook, to set it again.' : 'restart the desktop app to set it again.'}`,
    );
  if (m.rulesBehind?.length)
    notes.push(
      `The main checkout's agent rules are behind main (${m.rulesBehind.join(', ')}): agents started there follow the old ones until it is up to date with main.`,
    );
  return notes;
}
