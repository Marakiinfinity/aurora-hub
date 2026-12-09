// The review queue (#101, PR 11b): the port of review-queue.ps1, on the
// Viewer's own cases (scripts/test-review-queue.ps1); the parity test runs
// them through the script too.

import { describe, expect, it } from 'vitest';
import { claimItemOf, claimRefusal } from '../../src/domain/review-claims.js';
import {
  bodyIssueNumbers,
  isCrashTitle,
  orderedQueue,
  pendingReviews,
  queueItemOf,
  queueReviewKind,
  reviewQueue,
} from '../../src/domain/review-queue.js';
import { APPROVED, BLOCKED, CHANGES, cases, NOW, node, WARN } from '../fixtures/review-queue/cases.js';

const now = new Date(NOW);
const run = (name: string) => {
  const c = cases.find((x) => x.name === name);
  if (!c) throw new Error(name);
  const issues = new Map(Object.entries(c.issues ?? {}).map(([n, i]) => [Number(n), i]));
  return reviewQueue(
    c.nodes.map((n) => queueItemOf(n, issues)),
    c.me,
    now,
  );
};
const entry = (name: string) => run(name)[0];

describe('the review queue', () => {
  it('has four tiers: re-review, crash, fix, new', () => {
    expect(entry('new')).toMatchObject({ tier: 4, kind: 'new' });
    expect(entry('the fix label')?.tier).toBe(3);
    expect(entry('a fix title')?.tier).toBe(3);
    expect(entry('a crash title before fix')?.tier).toBe(2);
    expect(entry('a crash-triaged issue')).toMatchObject({ tier: 2, notes: ['crash #900'] });
    expect(entry('Refs to an unknown issue')?.tier).toBe(4);
    expect(entry('Refs to a crash issue')?.tier).toBe(2);
    expect(entry('the crash window')?.tier).toBe(4);
    expect(entry('your re-review')).toMatchObject({ tier: 1, kind: 're-review' });
  });

  it('knows a review and an answer', () => {
    expect(entry('changes asked, no answer')?.skipKind).toBe('WaitAuthor');
    expect(entry('a ❌ waits on the author')?.skipKind).toBe('WaitAuthor');
    expect(entry('an author comment answers')?.tier).toBe(1);
    expect(entry('a merge of main')?.skipKind).toBe('WaitAuthor');
    expect(entry("the author's own review comment")?.tier).toBe(4);
    expect(entry('the description workflow')?.tier).toBe(4);
    expect(entry("an outsider's review")?.tier).toBe(4);
    expect(entry('a GitHub review asking for changes')?.skipKind).toBe('WaitAuthor');
    expect(entry('after an approval, a comment')?.skipKind).toBe('Approved');
    expect(entry('after an approval, a commit')?.tier).toBe(1);
    expect(entry('a maintainer review heading')?.skipKind).toBe('WaitAuthor');
  });

  it('leaves out what is not for the reviewer, saying why', () => {
    expect(entry('your own PR')?.skipKind).toBe('Own');
    expect(entry("a bot's PR")?.skipKind).toBe('Bot');
    expect(entry('an app login')?.skipKind).toBe('Bot');
    expect(entry('a draft')?.skipKind).toBe('Draft');
    for (const name of ['on hold', 'waiting for a slot', 'needs a description'])
      expect(entry(name)?.skipKind).toBe('Label');
    expect(entry('waiting for a slot')?.skip).toBe('Waiting-For-Slot');
    expect(entry('in the merge queue')?.skipKind).toBe('Queued');
    expect(entry('red CI')?.skipKind).toBe('CiRed');
    expect(entry('a ⚠️ waits on a decision')?.skipKind).toBe('Decision');
    expect(entry('CI waits for approval')).toMatchObject({ tier: 4, notes: ['CI waits for Approve and run'] });
    expect(entry('a conflict')).toMatchObject({ tier: 4, notes: ['conflict with main'] });
  });

  it('follows the claims', () => {
    expect(entry("another's claim")).toMatchObject({
      skipKind: 'Taken',
      skip: 'claimed by tom; ask them before taking it',
    });
    expect(entry('your claim')).toMatchObject({ mine: true, tier: 4, notes: ['claimed by you'] });
    expect(entry('a re-review held for tom')?.skip).toMatch(/^re-review for tom/);
    expect(entry('after the hold')).toMatchObject({ tier: 1, notes: ['last reviewed by tom'] });
    expect(entry('an answer to a ⚠️ is held')?.skipKind).toBe('Taken');
    expect(entry('the author assigned')?.tier).toBe(4);
  });

  it('orders: theirs, re-review, crash, fix, then the longest waiting', () => {
    expect(orderedQueue(run('order: claimed, re-review, crash, fix, longest waiting')).map((e) => e.number)).toEqual([
      44, 43, 42, 41, 45, 40,
    ]);
    expect(orderedQueue(run('inside a tier, a fix first')).map((e) => e.number)).toEqual([51, 50]);
  });

  it('says what waits on them: their ✅ to merge, their ⚠️ to decide', () => {
    const entries = run('waiting on you');
    const p = pendingReviews(entries, 'maya');
    expect(p.merge.map((e) => [e.number, e.mine])).toEqual([
      [60, true],
      [63, false],
    ]);
    expect(p.decision.map((e) => e.number)).toEqual([65]);
    // Another reviewer's ⚠️ stays open to claim.
    const tom = node(67, { comments: [['tom', 'MEMBER', 100, WARN]] });
    expect(claimRefusal(claimItemOf(tom), 'maya', now)).toBeNull();
  });

  it('reads review comments, crash titles and issue lines', () => {
    expect(queueReviewKind(APPROVED)).toBe('Approved');
    expect(queueReviewKind(CHANGES)).toBe('Changes');
    expect(queueReviewKind(BLOCKED)).toBe('Changes');
    expect(queueReviewKind(WARN)).toBe('Decision');
    expect(queueReviewKind('## Review\n\nNo verdict.')).toBe('Decision');
    expect(isCrashTitle('Viewer panicked on login')).toBe(true);
    expect(isCrashTitle('The crash reporter forgets the log')).toBe(false);
    expect(isCrashTitle('A panic button')).toBe(false);
    expect(bodyIssueNumbers('Closes #4\nRefs: #12\nfixed #4, resolves #7, see #9')).toEqual([4, 7, 12]);
  });
});
