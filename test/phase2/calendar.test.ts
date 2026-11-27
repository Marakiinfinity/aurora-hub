import { describe, expect, it } from 'vitest';
import { buildCalendar, escapeText, fold } from '../../src/calendar/ics.js';

const o = {
  host: 'hub.example.test',
  name: 'Aurora-Viewer (Aurora Hub)',
  includeNightlies: false,
  hubUrl: 'https://hub.example.test',
};
const m = {
  repoId: 7,
  number: 1,
  title: '1.0 Release',
  state: 'open' as const,
  url: 'https://github.com/x/milestone/1',
  dueOn: '2026-12-31T08:00:00Z',
  openIssues: 3,
  closedIssues: 1,
  updatedAt: '2026-11-23T10:00:00Z',
};
const rel = (id: number, prerelease: boolean) => ({
  id,
  tag: prerelease ? 'v1.0.0-beta.1' : 'v1.0.0',
  name: prerelease ? null : 'Aurora Viewer 1.0.0',
  prerelease,
  url: `https://github.com/x/releases/${id}`,
  publishedAt: '2026-11-22T21:48:59Z',
  updatedAt: '2026-11-22T21:50:00Z',
});

describe('calendar feed', () => {
  it('has a milestone as an all-day event with a stable UID, and stable releases', () => {
    const ics = buildCalendar(
      [m, { ...m, number: 2, dueOn: null }],
      [rel(70, false), rel(71, true)],
      o,
      new Date('2026-11-23T12:00:00Z'),
    );
    expect(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('UID:milestone-7-1@hub.example.test');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101');
    expect(ics).toContain('SUMMARY:Milestone due: 1.0 Release');
    expect(ics).toContain('UID:release-70@hub.example.test');
    expect(ics).toContain('SUMMARY:Released: Aurora Viewer 1.0.0');
    expect(ics).not.toContain('release-71'); // a nightly, off by default
    expect(ics).not.toContain('milestone-7-2'); // no due date
    expect(ics.split('BEGIN:VEVENT')).toHaveLength(3);
    // Every line ends with CRLF and fits 75 octets.
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });

  it('keeps the UID and raises SEQUENCE when the milestone changes', () => {
    const seq = (ics: string) => Number(/SEQUENCE:(\d+)/.exec(ics)?.[1]);
    const a = buildCalendar([m], [], o);
    const b = buildCalendar([{ ...m, dueOn: '2027-01-15T08:00:00Z', updatedAt: '2026-11-24T09:00:00Z' }], [], o);
    expect(/UID:(.*)/.exec(a)?.[1]).toBe(/UID:(.*)/.exec(b)?.[1]);
    expect(seq(b)).toBeGreaterThan(seq(a));
    expect(b).toContain('DTSTART;VALUE=DATE:20270115');
  });

  it('lists nightlies when asked', () => {
    expect(buildCalendar([], [rel(71, true)], { ...o, includeNightlies: true })).toContain(
      'SUMMARY:Nightly v1.0.0-beta.1',
    );
  });

  it('escapes text and folds long lines without splitting a character', () => {
    expect(escapeText('a,b;c\\d\ne')).toBe('a\\,b\\;c\\\\d\\ne');
    const folded = fold(`SUMMARY:${'é'.repeat(60)}`);
    for (const l of folded.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(`SUMMARY:${'é'.repeat(60)}`);
  });
});
