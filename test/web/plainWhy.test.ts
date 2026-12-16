// The pipeline's raw states in words (web/src/plainWhy.ts): what a planner's rows say.

import { describe, expect, it } from 'vitest';
import { plainWhy } from '../../web/src/plainWhy.js';

describe('plainWhy', () => {
  it('says a stuck PR in words, with how long', () => {
    expect(plainWhy('stuck: CI FAIL', 23)).toBe('Red CI for 23 days');
    expect(plainWhy('stuck: CI FAIL build-linux', 1)).toBe('Red CI on build-linux for 1 day');
    expect(plainWhy('stuck: REVIEW PENDING', 23)).toBe('No review for 23 days');
    expect(plainWhy('stuck: REVIEW PENDING')).toBe('No review');
  });

  it("says a maintainer's decision and the queue in words", () => {
    expect(plainWhy('decide: REVIEW WARN')).toBe('A review that needs a decision');
    expect(plainWhy('stuck: QUEUE #2 TESTS', 3)).toBe('2nd in the merge queue, testing for 3 days');
    expect(plainWhy('stuck: QUEUE BLOCKED', 2)).toBe('Blocked in the merge queue for 2 days');
  });

  it('leaves words it does not know as they are', () => {
    expect(plainWhy('Triage: no Priority, nobody assigned')).toBe('Triage: no Priority, nobody assigned');
    expect(plainWhy('Waiting Review, no QA named')).toBe('Waiting Review, no QA named');
  });
});
