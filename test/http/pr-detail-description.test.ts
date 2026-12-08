// The PR panel's description findings (src/http/pr-detail.ts descriptionOf):
// How to test asked only of a PR opened from the rule's day on, as the
// workflow judges it; never of a draft or a closed PR.

import { describe, expect, it } from 'vitest';
import { descriptionOf } from '../../src/http/pr-detail.js';

const body =
  'Closes #1\n\n## What it is for\n\nA fix.\n\n## Legacy Viewer origin\n\nNo.\n\n## What changes\n\n- **UI:** a fix.\n\n## Tests\n\n- [x] check.ps1 green\n';
const pr = { state: 'open', isDraft: false, body, url: 'https://github.com/o/r/pull/5' };

describe('descriptionOf', () => {
  it('asks for How to test by when the PR was opened', () => {
    expect(descriptionOf({ ...pr, createdAt: '2026-12-09T00:00:00Z' })?.problems.map((p) => p.part)).toEqual([
      'How to test',
    ]);
    expect(descriptionOf({ ...pr, createdAt: '2026-12-01T00:00:00Z' })?.problems).toEqual([]);
    expect(descriptionOf({ ...pr, createdAt: null })?.problems).toEqual([]);
  });

  it('says nothing of a draft or a closed PR', () => {
    expect(descriptionOf({ ...pr, isDraft: true })).toBeNull();
    expect(descriptionOf({ ...pr, state: 'merged' })).toBeNull();
  });
});
