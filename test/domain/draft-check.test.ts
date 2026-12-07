// The draft check (src/domain/draft-check.ts): what a comment from the Hub may
// not say, found as written, once each; plain comments pass.

import { describe, expect, it } from 'vitest';
import { draftProblems } from '../../src/domain/draft-check.js';

describe('draftProblems', () => {
  it('finds an AI assistant named, or the work said to be AI-assisted', () => {
    for (const [text, found, why] of [
      ['Claude found the cause in the shader cache.', 'Claude', 'names an AI assistant'],
      ['Checked with ChatGPT first.', 'ChatGPT', 'names an AI assistant'],
      ['GPT-4o suggested the fix', 'GPT-4o', 'names an AI assistant'],
      ['Copilot wrote the test.', 'Copilot', 'names an AI assistant'],
      ['This patch is AI-assisted.', 'AI-assisted', 'says the work was AI-assisted'],
      ['An AI assistant helped here.', 'An AI assistant', 'names an AI assistant'],
      ['Notes generated with AI.', 'generated with AI', 'says the work was AI-assisted'],
      ['Written by AI, checked by me.', 'Written by AI', 'says the work was AI-assisted'],
      ['Done with the help of an AI.', 'with the help of an AI', 'says the work was AI-assisted'],
      ['Done.\n\n  Co-Authored-By: X <x@example.org>', 'Co-Authored-By: X <x@example.org>', 'a Co-Authored-By line'],
      [
        'Done.\n\nCo-Authored-By: Someone <x@example.org>',
        'Co-Authored-By: Someone <x@example.org>',
        'a Co-Authored-By line',
      ],
    ] as const)
      expect(draftProblems(text), text).toContainEqual({ found, why });
  });

  it('lists each once, however often it is written', () => {
    expect(draftProblems('Claude, then claude again.')).toEqual([{ found: 'Claude', why: 'names an AI assistant' }]);
  });

  it('passes a plain comment, and words that only look alike', () => {
    for (const text of [
      'Fixed by #12 (merged), in 0.9.5. The testers will still check it.',
      'The cursor flickers on the codex page; Gemini region only.',
      'Claudette reported it first.',
      'The air-assisted brakes are out of scope.',
    ])
      expect(draftProblems(text), text).toEqual([]);
  });

  it('reads the longest comment at once, however many blank lines it has', () => {
    const t = performance.now();
    draftProblems(`x${'\n'.repeat(59_998)}x`);
    draftProblems(' \n'.repeat(30_000));
    // The server reads it before answering: a pattern crossing blank lines took about a second here.
    expect(performance.now() - t).toBeLessThan(100);
  });
});
