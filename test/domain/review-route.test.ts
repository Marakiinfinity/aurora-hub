import { describe, expect, it } from 'vitest';
import { RECORD_DAYS, reviewRoute } from '../../src/domain/priorities.js';

const SINCE = '2026-12-01T00:00:00.000Z';
const day = (n: number) => new Date(Date.parse(SINCE) + n * 86_400_000);
const UNTIL = day(RECORD_DAYS).toISOString();

describe('reviewRoute: who is suggested a PR to review', () => {
  it('suggests it to everyone while nobody is named', () => {
    expect(reviewRoute('alice', 'bob', SINCE, undefined, day(0))).toEqual({ suggest: true, record: null });
    expect(reviewRoute('alice', 'bob', SINCE, {}, day(0))).toEqual({ suggest: true, record: null });
  });

  it('suggests it to reviewers alone once anyone is named', () => {
    const named = { carol: [] };
    expect(reviewRoute('alice', 'bob', SINCE, named, day(0)).suggest).toBe(false);
    expect(reviewRoute('Carol', 'bob', SINCE, named, day(0))).toEqual({ suggest: true, record: null });
  });

  it("keeps a contributor's PR for their reviewer of record alone, for RECORD_DAYS", () => {
    const named = { carol: ['bob'], dana: [] };
    const record = { reviewer: 'carol', until: UNTIL };
    expect(reviewRoute('carol', 'Bob', SINCE, named, day(0))).toEqual({ suggest: true, record });
    expect(reviewRoute('dana', 'bob', SINCE, named, day(1))).toEqual({ suggest: false, record });
    expect(reviewRoute('dana', 'bob', SINCE, named, day(RECORD_DAYS - 0.01)).suggest).toBe(false);
    // Then every reviewer, the reviewer of record still among them.
    expect(reviewRoute('dana', 'bob', SINCE, named, day(RECORD_DAYS))).toEqual({ suggest: true, record });
    expect(reviewRoute('carol', 'bob', SINCE, named, day(9)).suggest).toBe(true);
    // Not a reviewer: never, though the record is known.
    expect(reviewRoute('alice', 'bob', SINCE, named, day(9))).toEqual({ suggest: false, record });
  });

  it('sends a PR from anyone without a reviewer of record to every reviewer at once', () => {
    const named = { carol: ['bob'], dana: [] };
    expect(reviewRoute('dana', 'erin', SINCE, named, day(0))).toEqual({ suggest: true, record: null });
    expect(reviewRoute('dana', null, SINCE, named, day(0))).toEqual({ suggest: true, record: null });
  });

  it("sends a reviewer's own PR to the other reviewers, and to everyone when they are the only one", () => {
    // Nobody reviews their own PR: a lone reviewer's would be suggested to no one.
    expect(reviewRoute('alice', 'carol', SINCE, { carol: [] }, day(0))).toEqual({ suggest: true, record: null });
    expect(reviewRoute('alice', 'Carol', SINCE, { carol: ['bob'] }, day(0))).toEqual({ suggest: true, record: null });
    // With another reviewer, theirs alone.
    const named = { carol: [], dana: [] };
    expect(reviewRoute('dana', 'carol', SINCE, named, day(0)).suggest).toBe(true);
    expect(reviewRoute('alice', 'carol', SINCE, named, day(0)).suggest).toBe(false);
  });

  it('counts the days from now when the PR has no time to start from', () => {
    const r = reviewRoute('dana', 'bob', null, { carol: ['bob'], dana: [] }, day(0));
    expect(r).toEqual({ suggest: false, record: { reviewer: 'carol', until: UNTIL } });
  });
});
