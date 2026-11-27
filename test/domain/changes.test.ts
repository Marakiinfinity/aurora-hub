import { describe, expect, it } from 'vitest';
import {
  type ChangesPr,
  changesSince,
  describeChange,
  parseSeen,
  seenOf,
  snapshotSeen,
} from '../../src/domain/changes.js';

const pr = (number: number, o: Partial<ChangesPr> = {}): ChangesPr => ({
  number,
  draft: false,
  hidden: false,
  conflicting: false,
  waiting: '',
  ci: { state: 'Ok' },
  review: { state: 'Pending' },
  queue: { state: '' },
  ...o,
});

describe('what changed since your last visit', () => {
  it('says nothing on a first visit', () => {
    expect(changesSince(null, [pr(1)])).toEqual({ changed: [], gone: [] });
  });

  it('marks new PRs, moved ones and the ones gone, nothing for the unchanged', () => {
    const seen = snapshotSeen([pr(1), pr(2), pr(3)], '2026-11-27T10:00:00Z');
    const now = [pr(1), pr(2, { ci: { state: 'Fail' }, waiting: 'CI FAIL' }), pr(4)];
    expect(changesSince(seen, now)).toEqual({
      changed: [
        { number: 2, what: ['CI turned red'] },
        { number: 4, what: ['new'] },
      ],
      gone: [3],
    });
  });

  it('says each move in words', () => {
    const was = seenOf(pr(1, { ci: { state: 'Fail' }, conflicting: true, draft: true }));
    const is = seenOf(pr(1, { review: { state: 'Ok' }, queue: { state: 'Queued' } }));
    expect(describeChange(was, is)).toEqual([
      'CI green again',
      'reviewed ✅',
      'joined the merge queue',
      'conflict solved',
      'ready for review',
    ]);
    expect(describeChange(seenOf(pr(1, { queue: { state: 'Queued' } })), seenOf(pr(1)))).toEqual([
      'left the merge queue',
    ]);
    expect(describeChange(seenOf(pr(1)), seenOf(pr(1, { waiting: 'CHANGES ASKED', hidden: true })))).toEqual([
      'changes asked',
      'put on hold',
    ]);
    expect(describeChange(seenOf(pr(1, { queue: { state: 'Auto' } })), seenOf(pr(1)))).toEqual(['auto-merge off']);
    expect(
      describeChange(seenOf(pr(1, { queue: { state: 'Blocked' } })), seenOf(pr(1, { queue: { state: 'Queued' } }))),
    ).toEqual(['unblocked in the merge queue']);
    // Changes asked long ago, hidden behind red CI: no news when CI turns green.
    expect(
      describeChange(
        seenOf(pr(1, { ci: { state: 'Fail' }, waiting: 'CI FAIL' })),
        seenOf(pr(1, { waiting: 'CHANGES ASKED' })),
      ),
    ).toEqual(['CI green again']);
    expect(describeChange(seenOf(pr(1, { waiting: 'CHANGES ASKED' })), seenOf(pr(1)))).toEqual([
      'answered the changes asked',
    ]);
    // A field an older page didn't store is no change.
    const { hidden: _h, ...older } = seenOf(pr(1));
    expect(describeChange(older as ReturnType<typeof seenOf>, seenOf(pr(1, { hidden: true })))).toEqual([]);
    // CI starting a run is no news.
    expect(describeChange(seenOf(pr(1)), seenOf(pr(1, { ci: { state: 'Run' } })))).toEqual([]);
  });

  it('reads back only what it stored', () => {
    const seen = snapshotSeen([pr(5)], '2026-11-27T10:00:00Z');
    expect(parseSeen(JSON.stringify(seen))).toEqual(seen);
    expect([parseSeen(null), parseSeen('{'), parseSeen('{"at":1}')]).toEqual([null, null, null]);
  });
});
