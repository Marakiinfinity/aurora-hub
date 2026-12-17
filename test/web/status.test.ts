// The Hub's state in the shell (web/src/hubState.ts): one word, the worst of
// updates arriving and GitHub read; green only when both are well.

import { describe, expect, it } from 'vitest';
import { hubState } from '../../web/src/hubState.js';

describe("the Hub's state", () => {
  it('is Live only when updates arrive and GitHub is read', () => {
    expect(hubState('live', 'ok')).toEqual({ word: 'Live', tone: 'success' });
    // Not known yet: the socket's word, not a guess at GitHub's.
    expect(hubState('live', undefined)).toEqual({ word: 'Live', tone: 'success' });
  });

  it('says GitHub is not read, though updates arrive', () => {
    expect(hubState('live', 'down')).toEqual({ word: 'Not syncing', tone: 'danger' });
    expect(hubState('live', 'warn')).toEqual({ word: 'Needs a look', tone: 'amber' });
  });

  it('says first that updates are not arriving, whatever GitHub', () => {
    expect(hubState('offline', 'ok')).toEqual({ word: 'Reconnecting', tone: 'amber' });
    expect(hubState('offline', 'down')).toEqual({ word: 'Reconnecting', tone: 'amber' });
    expect(hubState('connecting', 'down')).toEqual({ word: 'Connecting', tone: 'muted' });
  });
});
