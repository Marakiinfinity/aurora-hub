import { describe, expect, it } from 'vitest';
import {
  descriptionProblems,
  findSection,
  prSections,
  prTestSteps,
  REQUIRED_SECTIONS,
  TEST_SECTION,
  TEST_STEPS_SINCE,
  testSteps,
  testStepsDue,
} from '../../src/domain/pr-description.js';
import { cases, template } from '../fixtures/pr-description/cases.js';

describe('PR description rules', () => {
  it('names every case once', () => {
    expect(new Set(cases.map((c) => c.name)).size).toBe(cases.length);
  });

  for (const c of cases) {
    it(c.name, () => {
      const problems = descriptionProblems(c.body, c.asked ?? true);
      expect(problems.map((p) => p.part)).toEqual(c.parts);
      (c.contains ?? []).forEach((text, i) => {
        expect(problems[i]?.text).toContain(text);
      });
      if (c.steps) {
        const sections = prSections(c.body);
        const key = findSection(sections, TEST_SECTION);
        expect(testSteps(key === null ? '' : sections.get(key))).toEqual(c.steps);
      }
    });
  }

  // The fixture's copy of the template, at PR_DESCRIPTION_COMMIT: when the rules
  // move to a new commit, the copy moves with them.
  it('finds every required heading in the copy of the template', () => {
    const sections = prSections(template);
    for (const name of [...REQUIRED_SECTIONS, TEST_SECTION]) expect(findSection(sections, name)).not.toBeNull();
  });

  it('asks the PRs opened from 2026-12-08 (UTC) for their steps', () => {
    expect(TEST_STEPS_SINCE).toBe(Date.parse('2026-12-08T00:00:00Z'));
    expect(testStepsDue('2026-12-07T23:59:59Z')).toBe(false);
    expect(testStepsDue('2026-12-08T00:00:01Z')).toBe(true);
  });

  it("reads a PR's steps from its body, none without the section", () => {
    expect(prTestSteps('## How to test\n\n1. Open it.\n   Expect: it opens.\n')).toEqual([
      { number: 1, step: 'Open it.', expect: 'it opens.' },
    ]);
    expect(prTestSteps('## Tests\n\n1. Open it.\n')).toEqual([]);
    expect(prTestSteps(null)).toEqual([]);
  });

  it('keeps a heading as first written', () => {
    expect([...prSections('## Tests\nA\n## TESTS\nB\n').entries()]).toEqual([
      ['', ''],
      ['Tests', 'A\nB\n\n'],
    ]);
  });
});
