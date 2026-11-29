// The people the planners let sign in by their login: kept by GitHub
// account, let in through the same membership check as the teams.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recentAccessLog } from '../../src/access/store.js';
import { createApiToken } from '../../src/auth/api-tokens.js';
import { createSession } from '../../src/auth/sessions.js';
import {
  githubAccount,
  hasHubPeople,
  loadHubPeople,
  membersWithHubPeople,
  removeHubPerson,
  renameHubPerson,
  setHubPerson,
  withHubPeople,
} from '../../src/auth/sign-in-people.js';
import type { Membership } from '../../src/auth/team.js';
import type { Db } from '../../src/db/client.js';
import { apiTokens, sessions } from '../../src/db/schema.js';
import { testDb } from '../helpers/db.js';

let db: Db;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await testDb());
});
afterEach(async () => {
  await close();
});

const CARLA = { id: 7, login: 'Carla' };
const history = async () => (await recentAccessLog(db)).map((l) => `${l.by} ${l.text}`);

describe('the list', () => {
  it('keeps each person once, by account, with the history of each change', async () => {
    expect(await hasHubPeople(db)).toBe(false);
    expect(await setHubPerson(db, { ...CARLA, role: 'contributor' }, 'pm')).toBe('added');
    expect(await setHubPerson(db, { ...CARLA, role: 'contributor' }, 'pm')).toBe('same');
    expect(await setHubPerson(db, { ...CARLA, role: 'docs' }, 'pm')).toBe('changed');
    // A rename alone is no change of theirs to record.
    expect(await setHubPerson(db, { id: 7, login: 'carla-b', role: 'docs' }, 'pm')).toBe('same');
    expect(await hasHubPeople(db)).toBe(true);
    expect((await loadHubPeople(db)).map((p) => [p.githubId, p.login, p.role, p.addedBy])).toEqual([
      [7, 'carla-b', 'docs', 'pm'],
    ]);
    // Their sign-in gives the list the login GitHub has now.
    await renameHubPerson(db, 7, 'carla-c');
    await renameHubPerson(db, 8, 'someone-else');
    expect((await loadHubPeople(db)).map((p) => p.login)).toEqual(['carla-c']);
    await renameHubPerson(db, 7, 'carla-b');
    // Taken off: their sessions and API tokens end with it.
    await createSession(db, { id: 7, login: 'carla-b', name: null, avatarUrl: null }, new Date(), ['docs']);
    await createApiToken(db, 7, 'read', new Date());
    await createSession(db, { id: 8, login: 'other', name: null, avatarUrl: null }, new Date(), ['dev']);
    expect(await removeHubPerson(db, 'Carla', 'pm')).toBeNull();
    expect(await removeHubPerson(db, 'CARLA-B', 'pm')).toMatchObject({ githubId: 7, login: 'carla-b' });
    expect(await loadHubPeople(db)).toEqual([]);
    expect((await db.select().from(sessions)).map((s) => s.userId)).toEqual([8]);
    expect(await db.select().from(apiTokens)).toEqual([]);
    expect((await history()).slice(0, 3)).toEqual([
      'pm no longer lets carla-b sign in (docs)',
      'pm gave Carla the role docs (was contributor)',
      'pm let Carla sign in, as contributor',
    ]);
  });
});

describe('the membership check', () => {
  let teams: Record<string, Membership | 'throw'>;
  beforeEach(() => {
    teams = {};
  });
  const check = () =>
    withHubPeople(db, async (login) => {
      const m = teams[login] ?? { state: 'none' };
      if (m === 'throw') throw Object.assign(new Error('GitHub is down'), { status: 502 });
      return m;
    });

  it('lets a listed account in with its role, besides its teams', async () => {
    await setHubPerson(db, { ...CARLA, role: 'contributor' }, 'pm');
    expect(await check()('Carla', 7)).toEqual({ state: 'active', roles: ['contributor'] });
    teams.Carla = { state: 'active', roles: ['qa', 'contributor'] };
    expect(await check()('Carla', 7)).toEqual({ state: 'active', roles: ['qa', 'contributor'] });
    teams.Carla = { state: 'pending' };
    expect(await check()('Carla', 7)).toEqual({ state: 'active', roles: ['contributor'] });
  });

  it('goes by the account, never the login alone', async () => {
    await setHubPerson(db, { ...CARLA, role: 'contributor' }, 'pm');
    expect(await check()('Carla', 8)).toEqual({ state: 'none' });
    expect(await check()('Carla')).toEqual({ state: 'none' });
    // Renamed on GitHub: still them. The check writes nothing: the list
    // follows at their sign-in.
    expect(await check()('carla-b', 7)).toEqual({ state: 'active', roles: ['contributor'] });
    expect((await loadHubPeople(db)).map((p) => p.login)).toEqual(['Carla']);
  });

  it("fails as the teams' check does while GitHub can't answer", async () => {
    await setHubPerson(db, { ...CARLA, role: 'contributor' }, 'pm');
    teams.Carla = 'throw';
    await expect(check()('Carla', 7)).rejects.toThrow('GitHub is down');
  });

  it('lists them among the members, with their role', async () => {
    await setHubPerson(db, { ...CARLA, role: 'contributor' }, 'pm');
    await setHubPerson(db, { id: 9, login: 'dan', role: 'contributor' }, 'pm');
    const members = membersWithHubPeople(db, async () => [
      { login: 'dan', roles: ['dev'] },
      { login: 'eve', roles: ['qa'] },
    ]);
    expect(await members()).toEqual([
      { login: 'dan', roles: ['dev', 'contributor'] },
      { login: 'eve', roles: ['qa'] },
      { login: 'Carla', roles: ['contributor'] },
    ]);
    expect(await membersWithHubPeople(db)()).toEqual([
      { login: 'Carla', roles: ['contributor'] },
      { login: 'dan', roles: ['contributor'] },
    ]);
  });
});

describe('looking a login up', () => {
  const gh = (answer: unknown) => ({
    get: async <T>(route: string, params?: Record<string, unknown>) => {
      expect(route).toBe('/users/{username}');
      expect(params).toEqual({ username: 'carla' });
      if (answer instanceof Error) throw answer;
      return answer as T;
    },
  });

  it("gives a user's account, and nothing for an organisation, a bot or no one", async () => {
    expect(await githubAccount(gh({ id: 7, login: 'Carla', type: 'User' }), 'carla')).toEqual(CARLA);
    expect(await githubAccount(gh({ id: 8, login: 'carla', type: 'Organization' }), 'carla')).toBeNull();
    expect(await githubAccount(gh({ id: 9, login: 'carla', type: 'Bot' }), 'carla')).toBeNull();
    expect(await githubAccount(gh(Object.assign(new Error('Not Found'), { status: 404 })), 'carla')).toBeNull();
    await expect(githubAccount(gh(Object.assign(new Error('Server Error'), { status: 502 })), 'carla')).rejects.toThrow(
      'Server Error',
    );
  });
});

describe('the contributor rule', () => {
  // It starts three databases and runs every migration on them, each one
  // more as the schema grows: past the default 5 s on 2-CPU runners.
  it('is seeded once, and never over a rule a planner gave the role, nor a team that gives it', async () => {
    const { cp, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { PGlite } = await import('@electric-sql/pglite');
    const { drizzle } = await import('drizzle-orm/pglite');
    const { migrate } = await import('drizzle-orm/pglite/migrator');
    const { migrationsFolder } = await import('../../src/db/client.js');
    const before = await mkdtemp(join(tmpdir(), 'hub-migrations-'));
    try {
      await cp(migrationsFolder, before, { recursive: true });
      const journal = JSON.parse(await readFile(join(before, 'meta/_journal.json'), 'utf8'));
      const at = journal.entries.findIndex((e: { tag: string }) => e.tag === '0022_sign-in-people');
      journal.entries = journal.entries.slice(0, at);
      await writeFile(join(before, 'meta/_journal.json'), JSON.stringify(journal));
      // A team the planners added gives the role: its members keep what they see.
      const withTeam = new PGlite();
      await migrate(drizzle(withTeam), { migrationsFolder: before });
      await withTeam.query(
        "INSERT INTO sign_in_teams (team, name, role, added_by) VALUES ('helpers', 'Helpers', 'contributor', 'pm')",
      );
      await migrate(drizzle(withTeam), { migrationsFolder });
      expect((await withTeam.query("SELECT 1 FROM access_rules WHERE scope = 'role:contributor'")).rows).toEqual([]);
      await withTeam.close();

      const client = new PGlite();
      const old = drizzle(client);
      await migrate(old, { migrationsFolder: before });
      const theirs = '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}';
      await client.query(
        `INSERT INTO access_rules (scope, rule, set_by) VALUES ('role:contributor', '${theirs}', 'pm')`,
      );
      await migrate(old, { migrationsFolder });
      const rules = await client.query<{ rule: unknown; set_by: string }>(
        "SELECT rule, set_by FROM access_rules WHERE scope = 'role:contributor'",
      );
      expect(rules.rows).toEqual([{ rule: JSON.parse(theirs), set_by: 'pm' }]);
      const log = await client.query<{ text: string }>('SELECT text FROM access_log');
      expect(log.rows.map((r) => r.text)).not.toContain(
        "set the contributor role's rule: PRs their own, issues their own, QA none",
      );
      await client.close();
    } finally {
      await rm(before, { recursive: true, force: true });
    }
  }, 20_000);
});
