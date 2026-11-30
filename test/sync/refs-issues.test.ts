// The issues a PR's description refers to (`Refs #<n>`): what the migration
// that added them reads from the descriptions already stored.

import { describe, expect, it } from 'vitest';
import { testDbBefore } from '../helpers/db.js';

describe('the refs_issues migration', () => {
  it('reads the Refs lines of the stored descriptions, outside their comments', async () => {
    const { client, migrateRest } = await testDbBefore('0027_pr-refs-issues');
    const bodies: [number, string | null][] = [
      [1, 'Refs #1859\n\n## What it is for\n\nFollows #12.'],
      [2, '<!-- Refs #3 if a part stays pending -->\nCloses #4\nrefs #5\n  Ref: #6\nRefs #5'],
      [3, 'No issue (follow-up to #7)'],
      [4, null],
      // Too long for an issue number, or no number at all: nothing, and no failure.
      [5, 'Refs #99999999999\nRefs #12abc'],
    ];
    for (const [n, body] of bodies)
      await client.query(
        `INSERT INTO pull_requests (repo_id, number, title, url, body, state, updated_at)
         VALUES (1, $1, 'PR', $2, $3, 'open', now())`,
        [n, `https://github.com/o/r/pull/${n}`, body],
      );
    await migrateRest();
    const rows = await client.query<{ number: number; refs_issues: number[] }>(
      'SELECT number, refs_issues FROM pull_requests ORDER BY number',
    );
    expect(rows.rows).toEqual([
      { number: 1, refs_issues: [1859] },
      { number: 2, refs_issues: [5, 6] },
      { number: 3, refs_issues: [] },
      { number: 4, refs_issues: [] },
      { number: 5, refs_issues: [] },
    ]);
    await client.close();
  });
});
