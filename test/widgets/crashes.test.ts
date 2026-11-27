import { describe, expect, it } from 'vitest';
import { buildCrashes, type SnapshotCrash } from '../../src/widgets/crashes.js';

const NOW = new Date('2026-11-27T12:00:00Z');
const day = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const crash = (number: number, o: Partial<SnapshotCrash> = {}): SnapshotCrash => ({
  number,
  title: `Crash ${number}`,
  url: `https://github.com/o/r/issues/${number}`,
  state: 'closed',
  triaged: true,
  signature: 'aaaaaaaaaaaaaaaa',
  version: '0.8.0',
  kind: 'Rust panic',
  os: 'Windows',
  createdAt: day(number),
  ...o,
});

describe('crashes', () => {
  it('groups by signature under the oldest open issue, counting the closed duplicates', () => {
    const m = buildCrashes(
      [
        crash(30, { state: 'open', version: '0.7.0' }),
        crash(12, { state: 'open', title: 'Crash: Rust panic in draw' }),
        crash(5, { version: '0.9.0-beta.1', os: 'Linux' }),
        crash(2, { version: '0.9.0' }),
        // The same signature in another case: -eq ignores it.
        crash(1, { signature: 'AAAAAAAAAAAAAAAA' }),
      ],
      NOW,
    );
    expect(m.groups).toHaveLength(1);
    const g = m.groups[0];
    expect(g.reference).toMatchObject({ number: 12, title: 'Crash: Rust panic in draw' });
    expect(g.reports).toBe(5);
    expect(g.recent).toBe(3);
    expect([g.first, g.last]).toEqual([day(30), day(1)]);
    // The latest report's version first, each once.
    expect(g.versions).toEqual(['0.8.0', '0.9.0', '0.9.0-beta.1', '0.7.0']);
    expect(g.systems).toEqual(['Windows', 'Linux']);
  });

  it('leaves out a group with no open issue, and what the triage did not sign', () => {
    const m = buildCrashes(
      [
        crash(3, { signature: 'bbbbbbbbbbbbbbbb' }),
        // A signature in an issue nobody labelled is anyone's text.
        crash(4, { state: 'open', triaged: false, signature: 'cccccccccccccccc' }),
      ],
      NOW,
    );
    expect(m.groups).toEqual([]);
  });

  it('orders by reports this week, then by the latest report', () => {
    const m = buildCrashes(
      [
        crash(20, { state: 'open', signature: 'old0000000000000' }),
        crash(10, { state: 'open', signature: 'busy000000000000' }),
        crash(3, { signature: 'busy000000000000' }),
        crash(9, { state: 'open', signature: 'last000000000000' }),
      ],
      NOW,
    );
    expect(m.groups.map((g) => g.reference.number)).toEqual([10, 9, 20]);
  });

  it('lists open reports waiting for the triage, and those it could not sign', () => {
    const m = buildCrashes(
      [
        crash(2, { state: 'open', triaged: false, signature: null }),
        crash(6, { state: 'open', triaged: false, signature: null }),
        // Labelled, its body no report: not waiting.
        crash(7, { state: 'open', triaged: false, signature: null, version: null }),
        crash(8, { state: 'open', signature: null }),
        crash(9, { triaged: false, signature: null }),
      ],
      NOW,
    );
    expect(m.waiting.map((i) => i.number)).toEqual([6, 2]);
    expect(m.unsigned.map((i) => i.number)).toEqual([8]);
  });

  it('takes which reports are open and labelled from the open issues, which a lost webhook cannot leave wrong', () => {
    const m = buildCrashes(
      [
        // Closed while its webhook was lost: the open issues no longer have it.
        crash(10, { state: 'open' }),
        crash(11, { state: 'open', signature: 'bbbbbbbbbbbbbbbb' }),
        // Unlabelled meanwhile: no longer a reference, waiting again.
        crash(12, { state: 'open', signature: 'cccccccccccccccc' }),
        // Reopened while its webhook was lost.
        crash(13, { signature: 'dddddddddddddddd' }),
      ],
      NOW,
      new Map([
        [11, ['Crash-Triaged']],
        [12, ['bug']],
        [13, ['crash-triaged']],
      ]),
    );
    expect(m.groups.map((g) => g.reference.number)).toEqual([11, 13]);
    expect(m.waiting.map((i) => i.number)).toEqual([12]);
  });
});
