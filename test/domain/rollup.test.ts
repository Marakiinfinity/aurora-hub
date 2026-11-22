import { describe, expect, it } from 'vitest';
import { rollupState, upsertContext } from '../../src/domain/rollup.js';

const run = (name: string, status: string, conclusion: string | null = null) =>
  ({ kind: 'CheckRun', name, status, conclusion, startedAt: null }) as const;

describe('rollup', () => {
  it('is null with no context', () => expect(rollupState([])).toBeNull());
  it('succeeds when every run passes', () =>
    expect(rollupState([run('a', 'COMPLETED', 'SUCCESS'), run('b', 'COMPLETED', 'SKIPPED')])).toBe('SUCCESS'));
  it('is pending while a run is going', () =>
    expect(rollupState([run('a', 'COMPLETED', 'SUCCESS'), run('b', 'IN_PROGRESS')])).toBe('PENDING'));
  it('fails on a failing run even with others pending', () =>
    expect(rollupState([run('a', 'IN_PROGRESS'), run('b', 'COMPLETED', 'TIMED_OUT')])).toBe('FAILURE'));
  it('reports a status error', () =>
    expect(rollupState([{ kind: 'StatusContext', context: 'x', state: 'ERROR' }])).toBe('ERROR'));
  it('replaces a re-run by name', () => {
    const next = upsertContext([run('a', 'COMPLETED', 'FAILURE')], run('a', 'COMPLETED', 'SUCCESS'));
    expect(next).toHaveLength(1);
    expect(rollupState(next)).toBe('SUCCESS');
  });
});
