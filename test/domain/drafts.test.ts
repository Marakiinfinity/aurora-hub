// An agent's draft (#101, PR 10): what one may hold, and how long it waits.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { MAX_COMMENT } from '../../src/domain/draft-check.js';
import { draftFrom } from '../../src/domain/drafts.js';
import { draftOn, dropDraft, saveDraft } from '../../src/issues/drafts.js';
import { testDb } from '../helpers/db.js';

const ALL = ['comment', 'close', 'reopen', 'report'] as const;

describe('a draft', () => {
  it('holds a comment, a close with its reason, a reopen, or a report with its verdict', () => {
    expect(draftFrom({ kind: 'comment', text: ' Hi. ' }, ALL)).toEqual({
      kind: 'comment',
      text: 'Hi.',
      reason: null,
      duplicateOf: null,
      verdict: null,
    });
    expect(draftFrom({ kind: 'close', text: 'Fixed.' }, ALL)).toMatchObject({ reason: 'completed' });
    expect(draftFrom({ kind: 'close', text: 'Same.', reason: 'duplicate', duplicateOf: 7 }, ALL)).toMatchObject({
      reason: 'duplicate',
      duplicateOf: 7,
    });
    expect(draftFrom({ kind: 'report', text: 'Broken.', verdict: 'fail' }, ALL)).toMatchObject({ verdict: 'fail' });
  });

  it('refuses what is not one', () => {
    for (const [body, error] of [
      [null, 'a draft is an object'],
      [{ kind: 'merge', text: 'x' }, 'kind is one of comment, close, reopen, report'],
      [{ kind: 'comment' }, 'text is the words to post'],
      [{ kind: 'comment', text: '<!-- aurora-hub write 3 -->' }, 'text is the words to post'],
      [{ kind: 'comment', text: 'x'.repeat(MAX_COMMENT + 1) }, `text is at most ${MAX_COMMENT} characters`],
      [{ kind: 'close', text: 'x', reason: 'wontfix' }, 'reason is one of completed, not_planned, duplicate'],
      [{ kind: 'close', text: 'x', reason: 'duplicate' }, 'a duplicate names the issue it repeats: duplicateOf'],
      [{ kind: 'comment', text: 'x', reason: 'completed' }, 'reason and duplicateOf are a close’s'],
      [{ kind: 'report', text: 'x' }, 'verdict is one of pass, fail'],
      [{ kind: 'comment', text: 'x', verdict: 'pass' }, 'verdict is a report’s'],
    ] as const)
      expect(draftFrom(body, ALL)).toEqual({ error });
    expect(draftFrom({ kind: 'report', text: 'x', verdict: 'pass' }, ['comment'])).toEqual({
      error: 'kind is one of comment',
    });
  });
});

describe('the drafts kept', () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => {
    ({ db, close } = await testDb());
  });
  afterEach(async () => {
    await close();
  });
  const comment = { kind: 'comment' as const, text: 'Hi.', reason: null, duplicateOf: null, verdict: null };

  it('wait 14 days unread, then go', async () => {
    const then = new Date('2026-12-01T00:00:00Z');
    await saveDraft(db, 'Dev', 10, comment, 'agent', then);
    expect(await draftOn(db, 'dev', 10, undefined, new Date('2026-12-14T00:00:00Z'))).toMatchObject({ text: 'Hi.' });
    expect(await draftOn(db, 'dev', 10, undefined, new Date('2026-12-16T00:00:00Z'))).toBeNull();
  });

  it('are dropped by kind: a comment posted leaves a close waiting', async () => {
    await saveDraft(db, 'pm', 10, { ...comment, kind: 'close', reason: 'completed' }, 'agent');
    expect(await dropDraft(db, 'pm', 10, ['comment'])).toBe(false);
    expect(await draftOn(db, 'pm', 10, ['close'])).toMatchObject({ kind: 'close' });
    expect(await draftOn(db, 'pm', 10, ['comment'])).toBeNull();
    expect(await dropDraft(db, 'PM', 10)).toBe(true);
  });
});
