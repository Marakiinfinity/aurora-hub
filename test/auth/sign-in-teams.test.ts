// The sign-in teams: those the planners list, the config's added once at
// start, which every membership check reads again.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recentAccessLog } from '../../src/access/store.js';
import {
  loadHubTeams,
  removeHubTeam,
  seedConfigTeams,
  setHubTeam,
  signInTeamsOf,
} from '../../src/auth/sign-in-teams.js';
import {
  cachedTeamMembers,
  orgTeams,
  teamLogins,
  teamMembers,
  teamMembership,
  withoutWaiting,
} from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { signInTeams } from '../../src/db/schema.js';
import { testDb } from '../helpers/db.js';

const CONFIG = [
  { team: 'Devs', role: 'dev' },
  { team: 'QA', role: 'qa' },
];

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

describe('the sign-in teams', () => {
  it('keeps the teams the planners add, by slug', async () => {
    expect(await setHubTeam(db, { team: 'QA-Mac', name: 'QA Mac', role: 'qa' }, 'pm')).toBe('added');
    expect(await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'qa' }, 'pm')).toBe('same');
    expect(await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'mac' }, 'pm')).toBe('changed');
    expect((await loadHubTeams(db)).map((t) => [t.team, t.name, t.role, t.addedBy])).toEqual([
      ['qa-mac', 'QA Mac', 'mac', 'pm'],
    ]);
    expect(await signInTeamsOf(db)()).toEqual([{ team: 'qa-mac', role: 'mac' }]);
    expect(await removeHubTeam(db, 'QA-MAC', 'pm')).toBe(true);
    expect(await removeHubTeam(db, 'qa-mac', 'pm')).toBe(false);
    expect(await signInTeamsOf(db)()).toEqual([]);
  });

  it('lets in the members of a team as soon as it is added, and no longer once it is removed', async () => {
    const onQaMac = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        if (params?.team_slug !== 'qa-mac') throw Object.assign(new Error('Not Found'), { status: 404 });
        return { state: 'active' } as T;
      },
    };
    const isMember = teamMembership(onQaMac, 'Aurora-Viewer', signInTeamsOf(db));
    expect(await isMember('ann')).toEqual({ state: 'none' });
    await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'qa' }, 'pm');
    expect(await isMember('ann')).toEqual({ state: 'active', roles: ['qa'] });
    await removeHubTeam(db, 'qa-mac', 'pm');
    expect(await isMember('ann')).toEqual({ state: 'none' });
  });
});

describe("the config's teams", () => {
  it('are added when the list lacks them, unless a planner removed them', async () => {
    // A team the planners already list keeps its role.
    await setHubTeam(db, { team: 'qa', name: 'QA', role: 'tester' }, 'pm');
    expect(await seedConfigTeams(db, CONFIG)).toEqual(['devs']);
    expect(await signInTeamsOf(db)()).toEqual([
      { team: 'devs', role: 'dev' },
      { team: 'qa', role: 'tester' },
    ]);
    expect((await loadHubTeams(db)).find((t) => t.team === 'devs')).toMatchObject({
      name: 'Devs',
      addedBy: 'hub.config.yaml',
    });
    expect((await recentAccessLog(db))[0]).toMatchObject({
      by: 'hub',
      text: 'added the sign-in team Devs, as dev, from hub.config.yaml',
    });
    expect(await seedConfigTeams(db, CONFIG)).toEqual([]);

    // Removed by a planner: not back at the next start, even with a new team beside it.
    await removeHubTeam(db, 'devs', 'pm');
    expect(await seedConfigTeams(db, [...CONFIG, { team: 'Docs', role: 'docs' }])).toEqual(['docs']);
    expect((await signInTeamsOf(db)()).map((t) => t.team)).toEqual(['docs', 'qa']);
    // A role from before they were fixed: the narrowest, said in the history.
    expect((await signInTeamsOf(db)()).find((t) => t.team === 'docs')?.role).toBe('contributor');
    expect((await recentAccessLog(db))[0]?.text).toBe(
      "added the sign-in team Docs, as contributor, from hub.config.yaml (it says docs, not one of the Hub's roles)",
    );
    // Until a planner adds it again: then it is theirs, and the config adds it again if it is lost.
    await setHubTeam(db, { team: 'devs', name: 'Devs', role: 'dev' }, 'pm');
    await db.delete(signInTeams);
    expect(await seedConfigTeams(db, CONFIG)).toEqual(['devs', 'qa']);
  });

  it('keep removals made at the same time', async () => {
    await seedConfigTeams(db, CONFIG);
    await Promise.all([removeHubTeam(db, 'devs', 'pm'), removeHubTeam(db, 'qa', 'lee')]);
    expect(await seedConfigTeams(db, CONFIG)).toEqual([]);
  });

  it('come back once a rollback dropped them from the list', async () => {
    await seedConfigTeams(db, CONFIG);
    // An image before the roster forgot the teams its config named.
    await db.delete(signInTeams);
    expect(await seedConfigTeams(db, CONFIG)).toEqual(['devs', 'qa']);
  });
});

describe("the organisation's teams", () => {
  it('leaves out the secret ones, which the public sign-in page would name', async () => {
    const gh = {
      get: async <T>() =>
        [
          { slug: 'devs', name: 'Devs', privacy: 'closed' },
          { slug: 'board', name: 'Board', privacy: 'secret' },
        ] as T,
    };
    expect(await orgTeams(gh, 'Aurora-Viewer')).toEqual([{ slug: 'devs', name: 'Devs' }]);
  });

  it("lists the other teams' members when one is gone from GitHub", async () => {
    const gh = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        if (params?.team_slug === 'gone') throw Object.assign(new Error('Not Found'), { status: 404 });
        return [{ login: 'ann' }] as T;
      },
    };
    expect(
      await teamMembers(gh, 'Aurora-Viewer', [
        { team: 'gone', role: 'dev' },
        { team: 'qa', role: 'qa' },
      ]),
    ).toEqual([{ login: 'ann', roles: ['qa'], teams: ['qa'] }]);
  });
});

describe("one team's members", () => {
  it('are its logins, and none once GitHub has no such team', async () => {
    const gh = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        if (params?.team_slug === 'gone') throw Object.assign(new Error('Not Found'), { status: 404 });
        return [{ login: 'ann' }, { login: 'Ben' }] as T;
      },
    };
    expect(await teamLogins(gh, 'Aurora-Viewer', 'founders')).toEqual(['ann', 'Ben']);
    expect(await teamLogins(gh, 'Aurora-Viewer', 'gone')).toEqual([]);
  });

  it('read the slug lower-cased, as GitHub has it', async () => {
    const asked: unknown[] = [];
    const gh = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        asked.push(params?.team_slug);
        return [] as T;
      },
    };
    await teamLogins(gh, 'Aurora-Viewer', 'Founders');
    expect(asked).toEqual(['founders']);
  });
});

describe('a list read without waiting', () => {
  it('is empty until the first read lands, then says so once and answers the list', async () => {
    let land: (v: string[]) => void = () => {};
    let reads = 0;
    let ready = 0;
    const list = withoutWaiting(
      () => {
        reads++;
        return reads === 1 ? new Promise<string[]>((r) => (land = r)) : Promise.resolve(['ann']);
      },
      () => ready++,
    );
    expect(await list()).toEqual([]);
    expect(await list()).toEqual([]);
    expect([reads, ready]).toEqual([1, 0]);
    land(['ann']);
    await new Promise((r) => setTimeout(r, 0));
    expect(ready).toBe(1);
    expect(await list()).toEqual(['ann']);
    expect(ready).toBe(1);
  });
});

describe("the teams' members, refreshed in the background", () => {
  it('say when a refresh brings another list, and only then', async () => {
    let t = 0;
    let list = ['ann'];
    const changed: string[][] = [];
    const cached = cachedTeamMembers(
      async () => list,
      1000,
      () => t,
      undefined,
      (m) => changed.push(m),
    );
    expect(await cached()).toEqual(['ann']);
    expect(changed).toEqual([]);
    t = 2000;
    await cached();
    await new Promise((r) => setTimeout(r, 0));
    expect(changed).toEqual([]);
    list = ['ann', 'ben'];
    t = 4000;
    expect(await cached()).toEqual(['ann']);
    await new Promise((r) => setTimeout(r, 0));
    expect(changed).toEqual([['ann', 'ben']]);
  });
});

describe("the teams' members, once cleared", () => {
  it('keep the last list if GitHub fails then', async () => {
    let down = false;
    const cached = cachedTeamMembers(async () => {
      if (down) throw new Error('down');
      return ['ann'];
    });
    expect(await cached()).toEqual(['ann']);
    down = true;
    cached.clear();
    expect(await cached()).toEqual(['ann']);
  });

  it('wait for a new list, and keep none read before the clear', async () => {
    let t = 0;
    let read = 0;
    let finishSlow: (l: string[]) => void = () => {};
    const cached = cachedTeamMembers(
      () => {
        read++;
        if (read === 1) return Promise.resolve(['ann']);
        // The second read is slow: still on its way at the clear.
        if (read === 2) return new Promise<string[]>((r) => (finishSlow = r));
        return Promise.resolve(['ann', 'ben']);
      },
      60_000,
      () => t,
    );
    expect(await cached()).toEqual(['ann']);
    t = 60_000;
    // Due: answered with the last list while the slow read runs.
    expect(await cached()).toEqual(['ann']);
    cached.clear();
    expect(await cached()).toEqual(['ann', 'ben']);
    finishSlow(['from before the clear']);
    await new Promise((r) => setTimeout(r, 0));
    expect(await cached()).toEqual(['ann', 'ben']);
    expect(read).toBe(3);
  });
});
