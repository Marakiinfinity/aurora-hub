import { describe, expect, it } from 'vitest';
import { announced, DEFAULT_PUSH_REASONS, PUSH_REASONS, reasonsOf } from '../../src/push/reasons.js';
import type { WorkItem } from '../../src/widgets/my-work.js';

const item = (key: string, stage: WorkItem['stage'], reason: WorkItem['reason']) =>
  ({ key, stage, reason }) as WorkItem;

describe('push reasons', () => {
  it('reads what someone chose, in Settings’ order, and a waiting session for someone who never chose', () => {
    expect(reasonsOf(null)).toEqual([...DEFAULT_PUSH_REASONS]);
    expect(reasonsOf(undefined)).toEqual(['session']);
    // None chosen is a choice: nothing.
    expect(reasonsOf([])).toEqual([]);
    expect(reasonsOf(['decision', 'nonsense', 'ci-failed', 'ci-failed'])).toEqual(['ci-failed', 'decision']);
    expect(PUSH_REASONS).toContain('to-test');
  });

  it('announces the Act now items of the reasons chosen, sessions apart', () => {
    const items = [
      item('session-pc-1', 'act', 'session'),
      item('pr-1', 'act', 'ci-failed'),
      item('pr-2', 'act', 'conflict'),
      item('pr-3', 'act', 'decision'),
      item('pr-4', 'act', 'to-merge'),
      item('test-5', 'act', 'to-test'),
      // Red CI on a draft is parked, not Act now.
      item('pr-6', 'parked', 'draft'),
      item('pr-7', 'flight', 'awaits-decision'),
    ];
    expect(announced(items, ['session']).map((i) => i.key)).toEqual([]);
    expect(announced(items, ['ci-failed', 'decision', 'to-test']).map((i) => i.key)).toEqual([
      'pr-1',
      'pr-3',
      'test-5',
    ]);
    expect(announced(items, [...PUSH_REASONS]).map((i) => i.key)).toEqual(['pr-1', 'pr-2', 'pr-3', 'test-5']);
  });
});
