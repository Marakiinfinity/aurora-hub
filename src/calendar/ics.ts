// The iCalendar feed (RFC 5545) Nextcloud subscribes to: milestones with a
// due date and published releases, as all-day events. Each event's UID is
// stable (the milestone's number, the release's id), so a change replaces
// the event instead of adding one; SEQUENCE and LAST-MODIFIED follow the
// GitHub update time. Pure: rows in, text out.

export interface CalendarMilestone {
  repoId: number;
  number: number;
  title: string;
  state: 'open' | 'closed';
  url: string | null;
  dueOn: string | null;
  openIssues: number;
  closedIssues: number;
  updatedAt: string;
}

export interface CalendarRelease {
  id: number;
  tag: string;
  name: string | null;
  prerelease: boolean;
  url: string | null;
  publishedAt: string | null;
  updatedAt: string;
}

export interface CalendarOptions {
  /** UIDs end with it: the Hub's host name. */
  host: string;
  name: string;
  includeNightlies: boolean;
  /** The Hub page each event links to. */
  hubUrl: string;
}

/** Text value escaping (RFC 5545 3.3.11). */
export function escapeText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** Folds a content line at 75 octets, never inside a UTF-8 character (3.1). */
export function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    const limit = out.length ? 74 : 75; // continuation lines start with a space
    if (bytes + n > limit) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
const day = (iso: string) => new Date(iso).toISOString().slice(0, 10).replace(/-/g, '');
const nextDay = (iso: string) => day(new Date(Date.parse(iso) + 86_400_000).toISOString());
/** Grows with every change GitHub makes, as SEQUENCE must. */
const sequence = (iso: string) => Math.max(0, Math.floor(Date.parse(iso) / 1000) - 1_700_000_000);

function event(props: [string, string][]): string[] {
  return ['BEGIN:VEVENT', ...props.map(([k, v]) => `${k}:${v}`), 'END:VEVENT'];
}

export function buildCalendar(
  milestones: CalendarMilestone[],
  releases: CalendarRelease[],
  o: CalendarOptions,
  now = new Date(),
): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Aurora Hub//Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(o.name)}`,
    'X-PUBLISHED-TTL:PT1H',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ];
  for (const m of milestones) {
    if (!m.dueOn) continue;
    const total = m.openIssues + m.closedIssues;
    const done = total ? Math.round((m.closedIssues / total) * 100) : 0;
    lines.push(
      ...event([
        ['UID', `milestone-${m.repoId}-${m.number}@${o.host}`],
        ['DTSTAMP', stamp(now.toISOString())],
        ['LAST-MODIFIED', stamp(m.updatedAt)],
        ['SEQUENCE', String(sequence(m.updatedAt))],
        ['DTSTART;VALUE=DATE', day(m.dueOn)],
        ['DTEND;VALUE=DATE', nextDay(m.dueOn)],
        ['SUMMARY', escapeText(`${m.state === 'closed' ? '✓ ' : ''}Milestone due: ${m.title}`)],
        [
          'DESCRIPTION',
          escapeText(
            `${m.closedIssues} closed, ${m.openIssues} open (${done}%).${m.state === 'closed' ? ' Closed.' : ''}\n` +
              `GitHub: ${m.url ?? ''}\nAurora Hub: ${o.hubUrl}`,
          ),
        ],
        ...(m.url ? ([['URL', m.url]] as [string, string][]) : []),
        ['TRANSP', 'TRANSPARENT'],
      ]),
    );
  }
  for (const r of releases) {
    if (!r.publishedAt || (r.prerelease && !o.includeNightlies)) continue;
    const title = r.name || r.tag;
    lines.push(
      ...event([
        ['UID', `release-${r.id}@${o.host}`],
        ['DTSTAMP', stamp(now.toISOString())],
        ['LAST-MODIFIED', stamp(r.updatedAt)],
        ['SEQUENCE', String(sequence(r.updatedAt))],
        ['DTSTART;VALUE=DATE', day(r.publishedAt)],
        ['DTEND;VALUE=DATE', nextDay(r.publishedAt)],
        ['SUMMARY', escapeText(r.prerelease ? `Nightly ${r.tag}` : `Released: ${title}`)],
        ['DESCRIPTION', escapeText(`${r.tag}\nGitHub: ${r.url ?? ''}\nAurora Hub: ${o.hubUrl}`)],
        ...(r.url ? ([['URL', r.url]] as [string, string][]) : []),
        ['TRANSP', 'TRANSPARENT'],
      ]),
    );
  }
  lines.push('END:VCALENDAR');
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
