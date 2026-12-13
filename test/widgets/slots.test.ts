import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
let db: Db;
let close: () => Promise<void>;
// The database starts in a hook: its start-up is slow while the other files run.
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

/** An outside contributor's PR, with comments by these logins. */
function outsidePr(n: number, comments: [string | null, string][]): GqlPullRequest {
  const node = pr(n, { rollup: 'SUCCESS' });
  return {
    ...node,
    author: { login: 'visitor' },
    authorAssociation: 'CONTRIBUTOR',
    comments: {
      nodes: comments.map(([login, body], i) => ({
        databaseId: n * 100 + i,
        createdAt: `2026-11-2${i}T09:00:00Z`,
        body,
        author: login ? { login } : null,
        // As GitHub gives it: the maintainer's the team's, the author's and the bots' not.
        authorAssociation: login === 'maintainer' ? 'MEMBER' : login === 'visitor' ? 'CONTRIBUTOR' : 'NONE',
      })),
    },
  };
}

describe("an outside contributor's PR a maintainer started reviewing", () => {
  it('is read from its review comments, as the slot workflow reads them', async () => {
    await upsertRepoInfo(db, REPO);
    const nodes = [
      // Changes asked, then answered: still reviewed (the PR state no longer says so).
      outsidePr(50, [
        ['maintainer', '## Changes requested\n\nRename it.'],
        ['visitor', 'Done, thanks.'],
      ]),
      // The author's own "review" and a bot's don't count.
      outsidePr(51, [
        ['visitor', '## Review\n\nSelf-check.'],
        ['github-actions', '## Review\n\nAutomatic.'],
        ['ci-helper[bot]', '## Maintainer review\n\nAutomatic.'],
      ]),
      // A heading in another case, after spaces, as -match reads it.
      outsidePr(52, [['maintainer', '  ## relecture\n\nOK.']]),
      outsidePr(53, []),
      // Another outsider's review doesn't give it its slot (the workflow asks for a team member's).
      outsidePr(54, [['passer-by', '## Review\n\n**Verdict: ✅**']]),
    ];
    for (const n of nodes) await db.transaction((tx) => storePrNode(tx, REPO.id, n, '2026-11-19T00:00:00Z'));
    await recomputePrStates(db, REPO.id, []);
    const s = await loadSnapshot(db, REPO.id, { bots: [] });
    const reviewed = (n: number) => s.prs.find((p) => p.number === n)?.slotReviewed;
    expect([reviewed(50), reviewed(51), reviewed(52), reviewed(53), reviewed(54)]).toEqual([
      true,
      false,
      true,
      false,
      false,
    ]);
  });
});
