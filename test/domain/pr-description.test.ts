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

  // The fixture's copy of the template, at PR_DESCRIPTION_COMMIT: when the rules
  // move to a new commit, the copy moves with them.
  it('finds every required heading in the copy of the template', () => {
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
