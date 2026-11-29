import { describe, expect, it } from 'vitest';
import { missingLabels, wantedLabels } from '../../scripts/labels.mjs';
import { MANAGED_LABELS } from '../../scripts/pr-conventions.mjs';

describe('the labels setup-labels.sh creates', () => {
  it('are exactly the ones the PR conventions check sets, each once', () => {
    const names = wantedLabels().map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...MANAGED_LABELS].sort());
  });

  // GitHub refuses a description over 100 characters: the test says so
  // before setup-labels.sh does, halfway through.
  it('have a colour and a description GitHub takes', () => {
    for (const l of wantedLabels()) {
      expect(l.color).toMatch(/^[0-9a-f]{6}$/);
      expect(l.description.length).toBeGreaterThan(0);
      expect(l.description.length).toBeLessThanOrEqual(100);
    }
  });

  it('describe a label shared by several title types or areas once', () => {
    expect(wantedLabels().find((l) => l.name === 'maintenance')?.description).toBe(
      'Type: refactor, tests, CI, build, tooling, dependencies',
    );
    expect(wantedLabels().find((l) => l.name === 'dependencies')?.description).toBe('Area: dependencies (Dependabot)');
  });

  it('leave out the ones a repository has, whatever their case', () => {
    const all = wantedLabels().map((l) => ({ name: l.name.toUpperCase() }));
    expect(missingLabels(all)).toEqual([]);
    expect(missingLabels(all.filter((l) => l.name !== 'DOCS')).map((l) => l.name)).toEqual(['docs']);
  });
});
