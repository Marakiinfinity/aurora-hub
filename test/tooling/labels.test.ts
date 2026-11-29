import { describe, expect, it } from 'vitest';
import { missingLabels, wantedLabels } from '../../scripts/labels.mjs';
import { MANAGED_LABELS } from '../../scripts/pr-conventions.mjs';

describe('the labels setup-labels.sh creates', () => {
  it('are exactly the ones the PR conventions check sets, each once', () => {
    const names = wantedLabels().map((l) => l.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...MANAGED_LABELS].sort());
  });

  it('have a colour and a description GitHub takes', () => {
    for (const l of wantedLabels()) {
      expect(l.color).toMatch(/^[0-9a-f]{6}$/);
      expect(l.description.length).toBeGreaterThan(0);
      expect(l.description.length).toBeLessThanOrEqual(100);
    }
  });

  it('give the type shared by several title types all their uses', () => {
    expect(wantedLabels().find((l) => l.name === 'maintenance')?.description).toContain('CI workflows');
  });

  it('leave out the ones a repository has, whatever their case', () => {
    const all = wantedLabels().map((l) => ({ name: l.name.toUpperCase() }));
    expect(missingLabels(all)).toEqual([]);
    expect(missingLabels(all.filter((l) => l.name !== 'DOCS')).map((l) => l.name)).toEqual(['docs']);
  });
});
