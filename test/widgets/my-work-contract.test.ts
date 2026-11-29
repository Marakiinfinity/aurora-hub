// The contract of the personal views: Today, My queue and a person's page
// select nothing of their own. For every fixture user, each item they show is
// in buildMyWork's output, in the same stage, and every count they show is
// the engine's. A view that starts choosing items again fails here.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveAccess, scopeSnapshot, visibilityFor } from '../../src/access/access.js';
import { buildPerUser, ME_TOP, type MeModel, type Snapshot } from '../../src/widgets/model.js';
import { buildMyWork, STAGES } from '../../src/widgets/my-work.js';
import { buildPerson } from '../../src/widgets/pages.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import type { TodayModel } from '../../src/widgets/today.js';
import type { SnapshotAgentRow } from '../../src/widgets/work.js';
import { FIXTURE_USERS, PLANNERS, REPO, seedFixtures } from '../e2e/fixtures.js';
import { testDb } from '../helpers/db.js';

const NOW = new Date('2026-11-28T10:00:00.000Z');
const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
/** A reporter for the planner: a waiting session and a task with no PR, so those kinds are covered too. */
const AGENTS: SnapshotAgentRow[] = [
  {
    login: 'tester',
    machine: 'desk',
    reportedAt: at(1),
    sessions: [{ id: 'q1', state: 'waiting', lastAt: at(10), startedAt: at(40), waitingFor: 'question' }],
    task: {
      name: 'fog',
      branch: 'feat/fog',
      lastCommitAt: at(60),
      lastCommit: 'x',
      lastChangeAt: null,
      agentAt: null,
      changedFiles: 0,
      ahead: 2,
      firstSeenAt: at(600),
    },
  },
];
/** Every fixture user, and a maintainer dev among them. */
const READERS = [...FIXTURE_USERS, { login: 'someone', roles: ['dev', 'maintainer'] }];

let full: Snapshot;
let close: () => Promise<void>;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  await seedFixtures(t.db, NOW);
  full = { ...(await loadSnapshot(t.db, REPO.id, { bots: [] }, NOW)), agents: AGENTS, planners: PLANNERS };
});
afterAll(async () => close());

/** The snapshot as `login`'s own access scopes it: what every view of theirs is built from. */
const viewOf = (login: string, roles: string[]) =>
  scopeSnapshot(full, visibilityFor(resolveAccess(login, roles, { roles: {}, people: {} }, PLANNERS), full));

describe('the personal views follow one engine', () => {
  for (const { login, roles } of READERS)
    it(`for ${login} (${roles.join(', ')})`, () => {
      const snap = viewOf(login, roles);
      const work = buildMyWork(login, snap, { roles });
      const stageOf = new Map(work.items.map((i) => [i.key, i.stage]));
      expect(work.items.length).toBe(stageOf.size);

      // Today: its groups are the engine's stages, item for item, in order; parked counted.
      const today = buildPerUser('today', { login, roles }, snap) as unknown as TodayModel;
      for (const g of today.groups) {
        expect(g.items.map((i) => i.key)).toEqual(work.items.filter((i) => i.stage === g.id).map((i) => i.key));
        expect(g.items.length).toBe(work.counts[g.id]);
      }
      const listed = new Set(today.groups.flatMap((g) => g.items.map((i) => i.key)));
      for (const i of work.items) expect(listed.has(i.key)).toBe(i.stage !== 'parked');
      expect(today.count).toBe(work.counts.act);
      expect(today.parked).toBe(work.counts.parked);
      const limited = work.items.filter((i) => i.limited).length;
      expect(today.limited).toBe(limited);
      expect(today.tagRoles).toBe(work.roles.length > 1);

      // My queue: the engine's counts, and the first of Act now then Up next, as Today lists them.
      const me = buildPerUser('me', { login, roles }, snap) as unknown as MeModel;
      expect(me.counts).toEqual(work.counts);
      expect(me.limited).toBe(limited);
      const first = today.groups.filter((g) => g.id === 'act' || g.id === 'next').flatMap((g) => g.items);
      expect(me.top.map((i) => i.key)).toEqual(first.slice(0, ME_TOP).map((i) => i.key));
      for (const i of me.top) expect(['act', 'next']).toContain(stageOf.get(i.key));

      // Their page, read by themselves: the same items in the same stages.
      const page = buildPerson(login, snap, [], NOW, roles);
      expect(page.myWork.items.map((i) => [i.key, i.stage])).toEqual(work.items.map((i) => [i.key, i.stage]));
      expect(page.myWork.counts).toEqual(work.counts);
      for (const s of STAGES) expect(page.myWork.items.filter((i) => i.stage === s)).toHaveLength(work.counts[s]);
    });

  it('shows a person’s page to a planner as that person’s own work, on what the planner sees', () => {
    for (const { login, roles } of READERS) {
      const page = buildPerson(login, full, [], NOW, roles);
      expect(page.myWork.items.map((i) => [i.key, i.stage])).toEqual(
        buildMyWork(login, full, { roles }).items.map((i) => [i.key, i.stage]),
      );
    }
  });

  it('gives the maintainer reader a maintainer’s move, so those are covered too', () => {
    const work = buildMyWork('someone', viewOf('someone', ['dev', 'maintainer']), { roles: ['dev', 'maintainer'] });
    expect(work.items.some((i) => i.relation === 'maintainer')).toBe(true);
  });

  it('covers every kind of item on the fixtures', () => {
    const kinds = new Set(
      READERS.flatMap(({ login, roles }) =>
        buildMyWork(login, viewOf(login, roles), { roles }).items.map((i) => i.kind),
      ),
    );
    expect([...kinds].sort()).toEqual(['issue', 'pr', 'session', 'task', 'test'].sort());
  });
});
