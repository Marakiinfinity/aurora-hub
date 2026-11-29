// A person's work on the UI smoke test's fixtures (test/e2e/fixtures.ts),
// for each fixture user, with and without a reporter.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Snapshot } from '../../src/widgets/model.js';
import { buildMyWork, type MyWork, STAGES } from '../../src/widgets/my-work.js';
import { loadSnapshot } from '../../src/widgets/snapshot.js';
import type { SnapshotAgentRow } from '../../src/widgets/work.js';
import { FIXTURE_USERS, PLANNERS, REPO, seedFixtures } from '../e2e/fixtures.js';
import { testDb } from '../helpers/db.js';

const NOW = new Date('2026-11-28T10:00:00.000Z');
const roles = (login: string) => FIXTURE_USERS.find((u) => u.login === login)?.roles ?? [];
const stages = (m: MyWork) =>
  Object.fromEntries(STAGES.map((s) => [s, m.items.filter((i) => i.stage === s).map((i) => i.key)]));

let snap: Snapshot;
let close: () => Promise<void>;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  await seedFixtures(t.db, NOW);
  snap = await loadSnapshot(t.db, REPO.id, { bots: [] }, NOW);
  snap.planners = PLANNERS;
});
afterAll(async () => close());

describe('a person’s work on the fixtures', () => {
  it('gives the planner, a dev, her reviews, her issues, her tests and the project’s items', () => {
    const m = buildMyWork('tester', snap, { roles: roles('tester') });
    expect(m).toMatchObject({ planner: true, maintainer: false, roles: ['dev', 'planner'] });
    const by = Object.fromEntries(m.items.map((i) => [i.key, [i.stage, i.reason, i.role]]));
    // Her test (#929 she has had her say on), her urgent Todo issue, the PRs to review.
    expect(by['test-928']).toEqual(['act', 'to-test', 'qa']);
    expect(by['test-929']).toBeUndefined();
    expect(by['issue-901']).toEqual(['next', 'urgent', 'dev']);
    // #45 is eight days in review: stuck, so a project item before it is a review for her, once.
    expect(by['pr-45']).toEqual(['act', 'stuck-pr', 'planner']);
    expect(m.items.filter((i) => i.key === 'pr-45')).toHaveLength(1);
    const asDev = buildMyWork('tester', { ...snap, planners: [] }, { roles: roles('tester') });
    expect(asDev.items.find((i) => i.key === 'pr-45')).toMatchObject({ stage: 'next', reason: 'next-review' });
    // Her own PR #42 waits for a review.
    expect(by['pr-42']).toEqual(['others', 'in-review', 'dev']);
    // The project's: Triage with no Priority, In progress with nobody on it; never the epic.
    expect(by['issue-900']).toEqual(['act', 'triage', 'planner']);
    expect(by['issue-904']).toEqual(['act', 'nobody-on-it', 'planner']);
    expect(by['issue-903']).toBeUndefined();
    // A planner is not a maintainer: #44's decision and #47's runs are not hers.
    expect(m.items.some((i) => i.relation === 'maintainer')).toBe(false);
    expect(Object.values(m.counts).reduce((a, b) => a + b, 0)).toBe(m.items.length);
  });

  it('gives a maintainer dev the maintainer’s moves', () => {
    const m = buildMyWork('someone', snap, { roles: ['dev', 'maintainer'] });
    const act = m.items.filter((i) => i.stage === 'act').map((i) => [i.key, i.reason]);
    expect(act).toContainEqual(['pr-44', 'decision']);
    // Her own PRs: #43's red CI and #46's conflict wait on her.
    expect(act).toContainEqual(['pr-43', 'ci-failed']);
    expect(act).toContainEqual(['pr-46', 'conflict']);
    expect(buildMyWork('someone', snap, { roles: ['dev'] }).items.some((i) => i.relation === 'maintainer')).toBe(false);
  });

  it('gives a QA their tests and a contributor their PRs’ outlook', () => {
    const ann = buildMyWork('qa-ann', snap, { roles: roles('qa-ann') });
    expect(ann.roles).toEqual(['qa']);
    expect(stages(ann).act).toEqual(['test-920']);
    const cleo = buildMyWork('Cleo', snap, { roles: roles('Cleo') });
    expect(cleo.roles).toEqual(['contributor']);
    expect(cleo.counts.act).toBe(0);
  });

  it('adds a reporter’s sessions and tasks, and changes nothing else', () => {
    const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
    const agents: SnapshotAgentRow[] = [
      {
        login: 'tester',
        machine: 'desk',
        reportedAt: at(1),
        sessions: [{ id: 'q1', state: 'waiting', lastAt: at(10), startedAt: at(40), waitingFor: 'permission' }],
        task: {
          name: 'a-pr-to-review',
          branch: 'feat/a-pr-to-review',
          lastCommitAt: at(30),
          lastCommit: 'feat(ui): a PR to review',
          lastChangeAt: at(5),
          agentAt: at(5),
          changedFiles: 1,
          ahead: 1,
          firstSeenAt: at(600),
        },
      },
      {
        login: 'tester',
        machine: 'desk',
        reportedAt: at(1),
        task: {
          name: 'fog-colour',
          branch: 'feat/fog-colour',
          lastCommitAt: at(5 * 24 * 60),
          lastCommit: 'feat(render): fog colour',
          lastChangeAt: null,
          agentAt: null,
          changedFiles: 0,
          ahead: 3,
          firstSeenAt: at(6 * 24 * 60),
        },
      },
    ];
    const plain = buildMyWork('tester', snap, { roles: ['dev'] });
    const m = buildMyWork('tester', { ...snap, agents }, { roles: ['dev'] });
    expect(m.items[0]).toMatchObject({ key: 'session-desk-q1', stage: 'act', why: 'Claude asks for your approval' });
    expect(m.items.find((i) => i.key === 'pr-42')?.tasks.map((t) => t.name)).toEqual(['a-pr-to-review']);
    expect(m.items.find((i) => i.key === 'task-desk-fog-colour')).toMatchObject({
      stage: 'flight',
      reason: 'no-pr',
      why: 'Open a PR?',
    });
    const rest = (x: MyWork) => x.items.filter((i) => !/^(session|task)-/.test(i.key)).map((i) => [i.key, i.stage]);
    expect(rest(m)).toEqual(rest(plain));
  });
});
