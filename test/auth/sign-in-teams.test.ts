// The sign-in teams: the config's, and those the planners add, which every
// membership check reads again.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recentAccessLog } from '../../src/access/store.js';
import {
  dropConfigTeams,
  loadHubTeams,
  mergeTeams,
  removeHubTeam,
  setHubTeam,
  signInTeamsOf,
} from '../../src/auth/sign-in-teams.js';
import { cachedTeamMembers, orgTeams, teamMembers, teamMembership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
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
  it("puts the config's first, and lets it win over a planner's team of the same name", () => {
    expect(
      mergeTeams(CONFIG, [
        { team: 'qa', role: 'tester' },
        { team: 'qa-mac', role: 'qa' },
      ]),
    ).toEqual([...CONFIG, { team: 'qa-mac', role: 'qa' }]);
  });

  it('keeps the teams the planners add, by slug', async () => {
    expect(await setHubTeam(db, { team: 'QA-Mac', name: 'QA Mac', role: 'qa' }, 'pm')).toBe('added');
    expect(await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'qa' }, 'pm')).toBe('same');
    expect(await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'mac' }, 'pm')).toBe('changed');
    expect((await loadHubTeams(db)).map((t) => [t.team, t.name, t.role, t.addedBy])).toEqual([
      ['qa-mac', 'QA Mac', 'mac', 'pm'],
    ]);
    expect(await signInTeamsOf(db, CONFIG)()).toEqual([...CONFIG, { team: 'qa-mac', role: 'mac' }]);
    expect(await removeHubTeam(db, 'QA-MAC', 'pm')).toBe(true);
    expect(await removeHubTeam(db, 'qa-mac', 'pm')).toBe(false);
    expect(await signInTeamsOf(db, CONFIG)()).toEqual(CONFIG);
  });

  it('lets in the members of a team as soon as it is added, and no longer once it is removed', async () => {
    const onQaMac = {
      get: async <T>(_route: string, params?: Record<string, unknown>) => {
        if (params?.team_slug !== 'qa-mac') throw Object.assign(new Error('Not Found'), { status: 404 });
        return { state: 'active' } as T;
      },
    };
    const isMember = teamMembership(onQaMac, 'Aurora-Viewer', signInTeamsOf(db, CONFIG));
    expect(await isMember('ann')).toEqual({ state: 'none' });
    await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'qa' }, 'pm');
    expect(await isMember('ann')).toEqual({ state: 'active', roles: ['qa'] });
    await removeHubTeam(db, 'qa-mac', 'pm');
    expect(await isMember('ann')).toEqual({ state: 'none' });
  });
});

describe('a team the config takes over', () => {
  it('is forgotten at start, so taking it out of the config again takes its members out', async () => {
    await setHubTeam(db, { team: 'contractors', name: 'Contractors', role: 'qa' }, 'pm');
    await setHubTeam(db, { team: 'qa-mac', name: 'QA Mac', role: 'qa' }, 'pm');
    expect(await dropConfigTeams(db, [...CONFIG, { team: 'Contractors', role: 'dev' }])).toEqual(['contractors']);
    expect((await loadHubTeams(db)).map((t) => t.team)).toEqual(['qa-mac']);
    expect(await signInTeamsOf(db, CONFIG)()).toEqual([...CONFIG, { team: 'qa-mac', role: 'qa' }]);
    expect((await recentAccessLog(db))[0]).toMatchObject({
      by: 'hub',
      text: 'forgot the sign-in team Contractors (qa) added here: hub.config.yaml now names it',
    });
    expect(await dropConfigTeams(db, CONFIG)).toEqual([]);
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
    ).toEqual([{ login: 'ann', roles: ['qa'] }]);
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
