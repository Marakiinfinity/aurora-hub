import { describe, expect, it } from 'vitest';
import { descriptionProblems, findSection, prSections, REQUIRED_SECTIONS } from '../../src/domain/pr-description.js';
import { cases, template } from '../fixtures/pr-description/cases.js';

describe('PR description rules', () => {
  it('names every case once', () => {
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  for (const c of cases) {
    it(c.name, () => {
      const problems = descriptionProblems(c.body);
      expect(problems.map((p) => p.part)).toEqual(c.parts);
      (c.contains ?? []).forEach((text, i) => {
        expect(problems[i]?.text).toContain(text);
      });
    });
  }

  it('finds every required heading in the template, so the two cannot drift apart', () => {
    const sections = prSections(template);
    for (const name of REQUIRED_SECTIONS) expect(findSection(sections, name)).not.toBeNull();
  });

  it('keeps a heading as first written', () => {
    expect([...prSections('## Tests\nA\n## TESTS\nB\n').entries()]).toEqual([
      ['', ''],
      ['Tests', 'A\nB\n\n'],
    ]);
  });
});
