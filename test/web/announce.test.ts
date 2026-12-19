// What the page says aloud to screen readers (web/src/announceWords.ts): a
// change and the rows that arrive with it in one sentence each, and the same
// words read again when they are said twice.

import { describe, expect, it } from 'vitest';
import { readAgain, wordsOf } from '../../web/src/announceWords.js';

describe('what is said at once', () => {
  it('names a row that arrived, or counts several', () => {
    expect(wordsOf([], ['#904 Fix the HUD'])).toBe('New: #904 Fix the HUD');
    expect(wordsOf([], ['#904 Fix the HUD', '#905 Gaze'])).toBe('2 new: #904 Fix the HUD; #905 Gaze');
  });

  it('keeps a change said while rows arrive: neither replaces the other', () => {
    expect(wordsOf(['desk forgotten'], [])).toBe('desk forgotten');
    expect(wordsOf(['desk forgotten'], ['#904 Fix the HUD'])).toBe('desk forgotten. New: #904 Fix the HUD');
    expect(wordsOf(['desk forgotten', 'attic forgotten'], [])).toBe('desk forgotten. attic forgotten');
  });
});

describe('the same words twice', () => {
  it('differ from the last ones said, so that they are read again', () => {
    const again = readAgain('desk forgotten', 'desk forgotten');
    expect(again).not.toBe('desk forgotten');
    expect(again.trim()).toBe('desk forgotten');
    // A third time differs from the second.
    expect(readAgain(again, 'desk forgotten')).toBe('desk forgotten');
  });

  it('are left as they are after other words, or the first time', () => {
    expect(readAgain('New: #904 Fix the HUD', 'desk forgotten')).toBe('desk forgotten');
    expect(readAgain(null, 'desk forgotten')).toBe('desk forgotten');
  });
});
