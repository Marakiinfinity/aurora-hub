// The roster: everyone who may sign in, once each, with their roles and how
// they get in; and the owners, planners whatever the teams say unless they
// turn it off.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ownerRoles, ownersOf, rosterOf, withOwners } from '../../src/auth/roster.js';
import { createSession } from '../../src/auth/sessions.js';
import { setHubPerson } from '../../src/auth/sign-in-people.js';
import type { Membership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { syncMeta } from '../../src/db/schema.js';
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
    const roster = rosterOf(db, ownersOf(db, ['pat', 'zoe']), async () => [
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
        sources: [
          { kind: 'team', team: 'devs' },
          { kind: 'team', team: 'qa' },
          { kind: 'owner', planner: true },
        ],
        lastSignInAt: AT.toISOString(),
      },
      // An owner on no team, before their first sign-in.
      { login: 'zoe', roles: ['planner'], sources: [{ kind: 'owner', planner: true }], lastSignInAt: null },
    ]);
  });

  it('spells a login as GitHub does once they have signed in', async () => {
    await createSession(db, { id: 1, login: 'Pat', name: null, avatarUrl: null }, AT, []);
    expect((await rosterOf(db, ownersOf(db, ['PAT']))()).map((e) => e.login)).toEqual(['Pat']);
  });
});

describe('the owners', () => {
  const none: Membership = { state: 'none' };
  const PAT = { id: 1, login: 'Pat' };

  it('are let in on no team, their planner role added on each read', async () => {
    const owners = ownersOf(db, ['pat']);
    await owners.pin('Pat', 1);
    const check = withOwners(owners, async (login) => (login === 'bob' ? { state: 'active', roles: ['dev'] } : none));
    // The role isn't stored with the membership: taking them out of the config holds at the next start.
    expect(await check('Pat', 1)).toEqual({ state: 'active', roles: [] });
    expect(await check('bob', 2)).toEqual({ state: 'active', roles: ['dev'] });
    expect(await check('eve', 3)).toEqual(none);
    expect(await ownerRoles(owners, PAT, ['dev'])).toEqual(['dev', 'planner']);
    expect(await ownerRoles(owners, PAT, ['planner'])).toEqual(['planner']);
    expect(await ownerRoles(owners, { id: 2, login: 'bob' }, ['dev'])).toEqual(['dev']);
    // Out of the config: no longer a planner, whatever their session holds.
    expect(await ownerRoles(ownersOf(db, []), PAT, ['dev'])).toEqual(['dev']);
  });

  it('are pinned at sign-in to the first account with the login, never by a session', async () => {
    const owners = ownersOf(db, ['pat']);
    // A session from before a rename still says `pat`: reading it pins nothing.
    expect(await owners.has('pat', 66)).toBe(false);
    expect(await ownerRoles(owners, { id: 66, login: 'pat' }, [])).toEqual([]);
    // The owner signs in through GitHub: their account takes the pin, in every process.
    await owners.pin('Pat', 1);
    const again = ownersOf(db, ['pat']);
    expect(await again.has('pat', 1)).toBe(true);
    // Someone who takes up the login later is not an owner, even signing in.
    await again.pin('pat', 99);
    expect(await again.has('pat', 99)).toBe(false);
    expect(await withOwners(again, async () => none)('pat', 99)).toEqual(none);
    // A login no owner has is never pinned; without an account to check, nobody is an owner.
    await again.pin('bob', 2);
    expect(await again.has('bob', 2)).toBe(false);
    expect(await again.has('pat', undefined)).toBe(false);
  });

  it('turn their planner role off and on, each for themselves, still let in', async () => {
    const owners = ownersOf(db, ['pat', 'zoe']);
    await owners.pin('Pat', 1);
    const check = withOwners(owners, async () => none);
    expect(await owners.planner('Pat', 1)).toBe(true);

    expect(await owners.setPlanner('Pat', 1, false)).toBe(true);
    // Read again by every process, as the pins are.
    const again = ownersOf(db, ['pat', 'zoe']);
    expect(await again.planner('pat', 1)).toBe(false);
    expect(await ownerRoles(again, PAT, ['dev'])).toEqual(['dev']);
    // A planner role from a team or a login stays: the switch is only the owners'.
    expect(await ownerRoles(again, PAT, ['planner'])).toEqual(['planner']);
    expect(await check('Pat', 1)).toEqual({ state: 'active', roles: [] });
    // The roster says so too, before anyone else signs in.
    const roster = await rosterOf(db, again)();
    expect(roster.map((e) => [e.login, e.roles, e.sources])).toEqual([
      ['pat', [], [{ kind: 'owner', planner: false }]],
      ['zoe', ['planner'], [{ kind: 'owner', planner: true }]],
    ]);

    expect(await again.setPlanner('pat', 1, true)).toBe(true);
    expect(await ownerRoles(owners, PAT, ['dev'])).toEqual(['dev', 'planner']);
    expect(await again.setPlanner('pat', 1, true)).toBe(true);
  });

  it('give the switch to no one else, and start it on for an account the pin moves to', async () => {
    const owners = ownersOf(db, ['pat']);
    await owners.pin('pat', 1);
    expect(await owners.setPlanner('bob', 2, false)).toBe(false);
    expect(await owners.setPlanner('pat', 66, false)).toBe(false);
    expect(await owners.planner('pat', 66)).toBe(false);
    expect(await owners.planner('pat', 1)).toBe(true);

    await owners.setPlanner('pat', 1, false);
    // The pin moved (its row deleted, as docs/access.md says), and the new account signed in.
    await db.delete(syncMeta).where(eq(syncMeta.key, 'owner-id:pat'));
    await owners.pin('pat', 2);
    expect(await owners.planner('pat', 2)).toBe(true);
  });

  it("fail as the teams' check does while GitHub can't answer", async () => {
    const owners = ownersOf(db, ['pat']);
    await owners.pin('pat', 1);
    const check = withOwners(owners, async () => {
      throw new Error('GitHub is down');
    });
    await expect(check('pat', 1)).rejects.toThrow('GitHub is down');
  });
});
