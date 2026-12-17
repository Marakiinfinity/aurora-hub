// A PR's team reviews, kept by the sync (src/sync/store.ts) and read into the
// snapshot as its founders' review (src/widgets/snapshot.ts).

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../../src/db/client.js';
import { pullRequests } from '../../src/db/schema.js';
import type { GqlPullRequest } from '../../src/domain/pr-input.js';
import { localBus } from '../../src/redis.js';
import { recomputePrStates } from '../../src/state/pr-state-store.js';
import { storePrNode, upsertRepoInfo } from '../../src/sync/store.js';
import type { Snapshot } from '../../src/widgets/model.js';
import { WidgetService } from '../../src/widgets/service.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import { pr } from '../fixtures/prs/cases.js';
import { testDb } from '../helpers/db.js';

const REPO = { id: 1000001, owner: 'Aurora-Viewer', name: 'Aurora-Viewer', defaultBranch: 'main' };
const AT = '2026-12-16T00:00:00Z';

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
  await upsertRepoInfo(db, REPO);
});
afterEach(async () => close());

/** An open PR read with its team fields: the founders asked, approved or not. */
function asked(number: number, approved: boolean): GqlPullRequest {
  return {
    ...pr(number, { rollup: 'SUCCESS' }),
    teamRequests: { nodes: [] },
    teamRequestedEvents: { nodes: [{ requestedReviewer: { __typename: 'Team', slug: 'founders' } }] },
    teamReviews: {
      nodes: approved
        ? [{ state: 'APPROVED', author: { login: 'bob' }, onBehalfOf: { nodes: [{ slug: 'founders' }] } }]
        : [],
    },
  };
}

async function store(...nodes: GqlPullRequest[]) {
  await db.transaction(async (tx) => {
    for (const n of nodes) await storePrNode(tx, REPO.id, n, AT);
  });
  await recomputePrStates(db, REPO.id, []);
}

const column = async (number: number) =>
  (await db.select().from(pullRequests).where(eq(pullRequests.number, number)))[0]?.teamReviews;

describe("a PR's team reviews", () => {
  it('are stored from an open PR read with them', async () => {
    await store(asked(1, false));
    expect(await column(1)).toEqual([{ team: 'founders', approved: false }]);
  });

  it('are left as stored by a read without them', async () => {
    await store(asked(1, true));
    await store(pr(1, { rollup: 'SUCCESS' }));
    expect(await column(1)).toEqual([{ team: 'founders', approved: true }]);
  });

  it("give the snapshot each PR's founders' review", async () => {
    await store(asked(1, false), asked(2, true), pr(3, { rollup: 'SUCCESS' }));
    const s = await loadSnapshot(db, REPO.id, { bots: [] });
    const of = (n: number) => s.prs.find((p) => p.number === n)?.founderReview;
    expect([of(1), of(2), of(3)]).toEqual(['waiting', 'approved', null]);
  });

  it('read the team hub.config.yaml names', async () => {
    await store(asked(1, false));
    const s = await loadSnapshot(db, REPO.id, { bots: [], founders: { team: 'owners' } });
    expect(s.prs[0]?.founderReview).toBeNull();
  });
});

describe("the founders team's logins", () => {
  const snapshotWith = async (founders?: () => Promise<string[]>) => {
    let seen: Snapshot | null = null;
    const widgets = new WidgetService({
      db,
      bus: localBus(),
      config: { repo: REPO, bots: [] },
      founders,
      onSnapshot: (s) => {
        seen = s;
      },
    });
    await widgets.refresh();
    return seen as Snapshot | null;
  };

  it('are in the snapshot, lower-cased', async () => {
    expect((await snapshotWith(async () => ['Alice', 'bob']))?.founders).toEqual(['alice', 'bob']);
  });

  it('are none when they cannot be read', async () => {
    expect((await snapshotWith(async () => Promise.reject(new Error('down'))))?.founders).toEqual([]);
    expect((await snapshotWith())?.founders).toEqual([]);
  });
});
