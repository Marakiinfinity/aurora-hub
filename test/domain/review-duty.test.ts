import { describe, expect, it } from 'vitest';
import {
  dutyText,
  reviewRoute,
  reviewsThisWeek,
  reviewWeek,
  weekCounts,
  weekStart,
} from '../../src/domain/priorities.js';

// Monday 7 December 2026.
const MONDAY = '2026-12-07T00:00:00.000Z';

describe('weekStart: the review week runs Monday to Sunday, from Monday 00:00 UTC', () => {
  it('goes back to the Monday before, whatever the day and hour', () => {
    expect(weekStart(new Date(MONDAY)).toISOString()).toBe(MONDAY);
    expect(weekStart(new Date('2026-12-09T15:30:00Z')).toISOString()).toBe(MONDAY);
    expect(weekStart(new Date('2026-12-13T23:59:59.999Z')).toISOString()).toBe(MONDAY);
    // A minute into the next Monday is the next week.
    expect(weekStart(new Date('2026-12-14T00:01:00Z')).toISOString()).toBe('2026-12-14T00:00:00.000Z');
    // Across a month and a year.
    expect(weekStart(new Date('2027-01-02T08:00:00Z')).toISOString()).toBe('2026-12-28T00:00:00.000Z');
  });
});

describe('reviewsThisWeek: the PRs someone reviewed since Monday', () => {
  const posted = [
    { pr: 1, author: 'Bob', at: '2026-12-07T09:00:00Z' },
    { pr: 2, author: 'bob', at: '2026-12-10T09:00:00Z' },
    // Sunday 23:59 UTC: last week.
    { pr: 3, author: 'bob', at: '2026-12-06T23:59:00Z' },
    { pr: 4, author: 'alice', at: '2026-12-08T09:00:00Z' },
  ];

  it('counts each PR once, case aside, and not last week', () => {
    expect(reviewsThisWeek('bob', posted, new Date('2026-12-11T12:00:00Z'))).toBe(2);
    expect(reviewsThisWeek('BOB', posted, new Date('2026-12-11T12:00:00Z'))).toBe(2);
    expect(reviewsThisWeek('alice', posted, new Date('2026-12-11T12:00:00Z'))).toBe(1);
    expect(reviewsThisWeek('erin', posted, new Date('2026-12-11T12:00:00Z'))).toBe(0);
  });

  it('starts again at zero on Monday 00:00 UTC', () => {
    const sunday = new Date('2026-12-06T23:59:30Z');
    expect(
      reviewsThisWeek(
        'bob',
        posted.filter((r) => Date.parse(r.at) <= sunday.getTime()),
        sunday,
      ),
    ).toBe(1);
    expect(reviewsThisWeek('bob', posted, new Date('2026-12-14T00:00:00Z'))).toBe(0);
  });

  it('counts a re-review this week of a PR reviewed last week (the latest review per PR)', () => {
    const again = [{ pr: 3, author: 'bob', at: '2026-12-08T10:00:00Z' }];
    expect(reviewsThisWeek('bob', again, new Date('2026-12-08T12:00:00Z'))).toBe(1);
  });

  it("leaves out a `## Review` on their own PR (the agents' workflow posts one)", () => {
    const own = [...posted, { pr: 9, author: 'bob', at: '2026-12-09T09:00:00Z', own: true }];
    expect(reviewsThisWeek('bob', own, new Date('2026-12-11T12:00:00Z'))).toBe(2);
  });

  it('gives everyone with a review this week at once', () => {
    expect(weekCounts(posted, new Date('2026-12-11T12:00:00Z'))).toEqual({ bob: 2, alice: 1 });
  });
});

describe('reviewWeek: where a week stands against the duty', () => {
  it('has none without a duty', () => {
    expect(reviewWeek(undefined, 4)).toBeNull();
  });

  it('as many as they can: PRs always first, no cap', () => {
    expect(reviewWeek({ kind: 'most' }, 34)).toEqual({ duty: { kind: 'most' }, done: 34, first: true, left: null });
  });

  it('at least N: PRs first until N, then the team decides; never a cap', () => {
    const duty = { kind: 'atLeast' as const, count: 20 };
    expect(reviewWeek(duty, 12)).toEqual({ duty, done: 12, first: true, left: null });
    expect(reviewWeek(duty, 19)?.first).toBe(true);
    expect(reviewWeek(duty, 20)).toEqual({ duty, done: 20, first: null, left: null });
    expect(reviewWeek(duty, 21)?.first).toBeNull();
  });

  it('up to N: the team decides the order; what is left of N, none at the cap', () => {
    const duty = { kind: 'upTo' as const, count: 5 };
    expect(reviewWeek(duty, 2)).toEqual({ duty, done: 2, first: null, left: 3 });
    expect(reviewWeek(duty, 5)?.left).toBe(0);
    expect(reviewWeek(duty, 7)?.left).toBe(0);
  });

  it('says the duty in words', () => {
    expect(dutyText({ kind: 'most' })).toBe('as many as they can');
    expect(dutyText({ kind: 'atLeast', count: 20 })).toBe('at least 20 a week');
    expect(dutyText({ kind: 'upTo', count: 5 })).toBe('up to 5 a week');
  });
});

describe('reviewRoute with a reviewer of record at their cap', () => {
  const SINCE = '2026-12-07T00:00:00.000Z';
  const now = new Date('2026-12-08T00:00:00Z');
  const named = { crunch: ['visitor'], meme: [] };

  it("opens their contributors' PRs to every reviewer at once", () => {
    expect(reviewRoute('meme', 'visitor', SINCE, named, now).suggest).toBe(false);
    const capped = new Set(['crunch']);
    expect(reviewRoute('meme', 'visitor', SINCE, named, now, capped)).toEqual({
      suggest: true,
      record: { reviewer: 'crunch', until: '2026-12-12T00:00:00.000Z' },
    });
    // Still only reviewers.
    expect(reviewRoute('alice', 'visitor', SINCE, named, now, capped).suggest).toBe(false);
    // Another reviewer capped changes nothing.
    expect(reviewRoute('meme', 'visitor', SINCE, named, now, new Set(['meme'])).suggest).toBe(false);
  });
});
