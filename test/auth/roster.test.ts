// The roster: everyone who may sign in, once each, with their roles and how
// they get in; and the owners, planners whatever the teams say.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownerRoles, rosterOf, withOwners } from '../../src/auth/roster.js';
import { createSession } from '../../src/auth/sessions.js';
import { setHubPerson } from '../../src/auth/sign-in-people.js';
import type { Membership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { testDb } from '../helpers/db.js';

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

const AT = new Date('2026-12-01T10:00:00Z');

describe('the roster', () => {
  it('lists the teams, the logins and the owners once each, with every way in', async () => {
    await setHubPerson(db, { id: 9, login: 'dan', role: 'contributor' }, 'pm');
    await setHubPerson(db, { id: 7, login: 'Carla', role: 'contributor' }, 'pm');
    await createSession(db, { id: 1, login: 'Pat', name: null, avatarUrl: null }, AT, ['dev']);
    const roster = rosterOf(db, ['pat', 'zoe'], async () => [
      { login: 'dan', roles: ['dev'], teams: ['devs'] },
      { login: 'Pat', roles: ['dev', 'qa'], teams: ['devs', 'qa'] },
    ]);
    expect(await roster()).toEqual([
      { login: 'Carla', roles: ['contributor'], sources: [{ kind: 'login', addedBy: 'pm' }], lastSignInAt: null },
      {
        login: 'dan',
        roles: ['dev', 'contributor'],
        sources: [
          { kind: 'team', team: 'devs' },
          { kind: 'login', addedBy: 'pm' },
        ],
        lastSignInAt: null,
      },
      {
        login: 'Pat',
        roles: ['dev', 'qa', 'planner'],
        sources: [{ kind: 'team', team: 'devs' }, { kind: 'team', team: 'qa' }, { kind: 'owner' }],
        lastSignInAt: AT.toISOString(),
      },
      // An owner on no team, before their first sign-in.
      { login: 'zoe', roles: ['planner'], sources: [{ kind: 'owner' }], lastSignInAt: null },
    ]);
  });

  it('spells a login as GitHub does once they have signed in', async () => {
    await createSession(db, { id: 1, login: 'Pat', name: null, avatarUrl: null }, AT, []);
    expect((await rosterOf(db, ['PAT'])()).map((e) => e.login)).toEqual(['Pat']);
  });
});

describe('the owners', () => {
  const none: Membership = { state: 'none' };

  it('are let in with the planner role, on top of what the teams give', async () => {
    const check = withOwners(['Pat'], async (login) => (login === 'pat' ? { state: 'active', roles: ['dev'] } : none));
    expect(await check('pat')).toEqual({ state: 'active', roles: ['dev', 'planner'] });
    expect(await check('PAT')).toEqual({ state: 'active', roles: ['planner'] });
    expect(await check('bob')).toEqual(none);
  });

  it("fail as the teams' check does while GitHub can't answer", async () => {
    const check = withOwners(['pat'], async () => {
      throw new Error('GitHub is down');
    });
    await expect(check('pat')).rejects.toThrow('GitHub is down');
  });

  it('get the planner role once, whatever their session says', () => {
    expect(ownerRoles(['Pat'], 'pat', ['dev'])).toEqual(['dev', 'planner']);
    expect(ownerRoles(['Pat'], 'pat', ['planner'])).toEqual(['planner']);
    expect(ownerRoles(['Pat'], 'bob', ['dev'])).toEqual(['dev']);
  });
});
