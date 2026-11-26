import { describe, expect, it } from 'vitest';
import { typicalQueueMinutes } from '../../src/widgets/merge-queue.js';
import type { SnapshotQueueRun } from '../../src/widgets/phase2.js';

const at = (min: number) => new Date(Date.UTC(2026, 10, 26, 10, 0) + min * 60_000).toISOString();
let id = 0;
const run = (pr: number, start: number, end: number | null, conclusion = 'success', name = 'CI'): SnapshotQueueRun => ({
  id: ++id,
  name,
  status: end == null ? 'in_progress' : 'completed',
  conclusion: end == null ? null : conclusion,
  headBranch: `gh-readonly-queue/main/pr-${pr}-abc${pr}`,
  url: `run-${id}`,
  createdAt: at(start),
  updatedAt: end == null ? at(start) : at(end),
});

describe('merge queue timing', () => {
  it('needs three green groups to say how long one usually takes', () => {
    expect(typicalQueueMinutes([run(1, 0, 10), run(2, 20, 32)])).toBeNull();
  });

  it('is the median over green groups, each from its first run start to its last run end', () => {
    const runs = [
      run(1, 0, 10),
      run(1, 1, 20, 'success', 'macOS'), // group 1: 20 min
      run(2, 30, 45), // 15 min
      run(3, 50, 80), // 30 min
      run(4, 90, 95, 'failure'), // red: left out
      run(5, 100, null), // still running: left out
    ];
    expect(typicalQueueMinutes(runs)).toBe(20);
  });
});
