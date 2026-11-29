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
