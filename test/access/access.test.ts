import { describe, expect, it } from 'vitest';
import {
  accessKey,
  EVERYTHING,
  isMaintainer,
  OWN,
  type Rule,
  resolveAccess,
  scopeSnapshot,
  Visibility,
  visibilityFor,
  widest,
} from '../../src/access/access.js';
import { cleanRule, describeRule } from '../../src/access/store.js';
import type { Snapshot } from '../../src/widgets/model.js';

const rule = (prs: Rule['prs'], issues: Rule['issues'], qa: Rule['qa']): Rule => ({ prs, issues, qa });
const none = { level: 'none' as const, labels: [] };
const all = { level: 'all' as const, labels: [] };
const mine = { level: 'mine' as const, labels: [] };
/** The QA who sees only QA work, and the mac issues. */
const QA_MAC = rule(none, { level: 'none', labels: ['mac'] }, 'mine');

describe('resolveAccess', () => {
  const rules = {
    roles: { dev: rule(all, all, 'none'), qa: QA_MAC },
    people: { carol: rule(all, none, 'none') },
  };

  it('gives a planner everything, whatever the rules', () => {
    expect(resolveAccess('PM', ['qa'], rules, ['pm'])).toMatchObject({ from: 'planner', ...EVERYTHING });
  });

  it('gives someone their own rule instead of their roles', () => {
    expect(resolveAccess('Carol', ['dev'], rules, [])).toMatchObject({ from: 'person', prs: all, issues: none });
  });

  it('gives the widest of their roles', () => {
    expect(resolveAccess('dan', ['dev', 'qa'], rules, [])).toMatchObject({
      from: 'roles',
      prs: all,
      issues: all,
      qa: 'mine',
    });
  });

  it('gives a role without a rule, and no role at all, only their own', () => {
    expect(resolveAccess('erin', ['docs'], rules, [])).toMatchObject(OWN);
    expect(resolveAccess('erin', [], rules, [])).toMatchObject(OWN);
  });

  it("reads a role or a login named like an object's own property as any other name", () => {
    const empty = { roles: {}, people: {} };
    expect(resolveAccess('erin', ['constructor', 'toString'], empty, [])).toMatchObject({ from: 'roles', ...OWN });
    expect(resolveAccess('constructor', [], empty, [])).toMatchObject({ from: 'roles', ...OWN });
  });

  it('keeps the labels of the narrower roles together', () => {
    const r = widest([
      rule({ level: 'none', labels: ['mac'] }, mine, 'none'),
      rule(mine, { level: 'none', labels: ['Mac', 'ui'] }, 'none'),
    ]);
    expect(r).toEqual(rule({ level: 'mine', labels: ['mac'] }, { level: 'mine', labels: ['Mac', 'ui'] }, 'none'));
  });

  it('shares one key for everything, one per rule, and a key of their own where it shows their own', () => {
    expect(accessKey(resolveAccess('pm', [], rules, ['pm']))).toBe('full');
    expect(accessKey(resolveAccess('ann', ['qa'], rules, []))).not.toBe(
      accessKey(resolveAccess('ben', ['qa'], rules, [])),
    );
    // The devs' rule has no "their own": every dev shares the same models.
    expect(accessKey(resolveAccess('bob', ['dev'], rules, []))).toBe(
      accessKey(resolveAccess('dan', ['dev'], rules, [])),
    );
  });
});

describe('isMaintainer', () => {
  it('is the maintainer role, on top of any other', () => {
    expect(isMaintainer({ roles: ['dev', 'maintainer'] })).toBe(true);
    expect(isMaintainer({ roles: ['dev'] })).toBe(false);
    expect(isMaintainer({ roles: undefined })).toBe(false);
    // A planner is the project manager, not a maintainer by that alone.
    expect(isMaintainer(resolveAccess('pm', [], { roles: {}, people: {} }, ['pm']))).toBe(false);
  });
});

describe('Visibility', () => {
  const qa = (r: Rule, login = 'ann') => new Visibility({ login, from: 'roles', ...r });

  it('shows their own PRs: written, being reviewed, or reviewed by them', () => {
    const v = new Visibility({ login: 'ann', from: 'roles', ...OWN }, { reviewed: (n) => n === 3 });
    expect(v.pr({ number: 1, author: 'Ann', labels: [] })).toBe(true);
    expect(v.pr({ number: 2, author: 'bob', labels: [], reviewing: ['ann'] })).toBe(true);
    expect(v.pr({ number: 3, author: 'bob', labels: [] })).toBe(true);
    expect(v.pr({ number: 4, author: 'bob', labels: [] })).toBe(false);
  });

  it('shows a PR by its labels or those of the issues it closes', () => {
    const v = new Visibility(
      { login: 'ann', from: 'roles', ...rule({ level: 'none', labels: ['mac'] }, none, 'none') },
      { issueLabels: (n) => (n === 9 ? ['Mac'] : []) },
    );
    expect(v.pr({ number: 1, author: 'bob', labels: ['MAC'] })).toBe(true);
    expect(v.pr({ number: 2, author: 'bob', labels: [], closesIssues: [9] })).toBe(true);
    expect(v.pr({ number: 3, author: 'bob', labels: [], closesIssues: [8] })).toBe(false);
  });

  it('shows their issues, the labelled ones, and the QA work their level shows', () => {
    const v = qa(QA_MAC);
    expect(v.issue({ number: 1, assignees: ['ann'], labels: [] })).toBe(false);
    expect(v.issue({ number: 2, assignees: [], labels: ['mac'] })).toBe(true);
    expect(v.issue({ number: 3, assignees: [], labels: ['qa-assigned'], qa: 'Ann' })).toBe(true);
    // Named on the board but not given yet (no label), or someone else's.
    expect(v.issue({ number: 4, assignees: [], labels: [], qa: 'ann' })).toBe(false);
    expect(v.issue({ number: 5, assignees: [], labels: ['qa-assigned'], qa: 'ben' })).toBe(false);
    expect(qa(rule(none, mine, 'none')).issue({ number: 1, assignees: ['ann'], labels: [] })).toBe(true);
  });

  it('shows all QA work at all, and none at none', () => {
    expect(qa(rule(none, none, 'all')).qa({ number: 1, assignees: [], labels: [], qa: 'ben' })).toBe(true);
    expect(qa(rule(none, none, 'all')).qa({ number: 2, assignees: [], labels: ['QA-Assigned'] })).toBe(true);
    expect(qa(rule(all, all, 'none')).qa({ number: 3, assignees: [], labels: ['qa-assigned'], qa: 'ann' })).toBe(false);
  });
});

describe('scopeSnapshot', () => {
  const snap = {
    computedAt: '2026-11-27T12:00:00Z',
    prs: [
      { number: 10, author: 'ann', labels: [], closesIssues: [1, 2] },
      { number: 11, author: 'bob', labels: [], closesIssues: [2] },
    ],
    issues: [
      { number: 1, assignees: [], labels: ['mac'] },
      { number: 2, assignees: ['bob'], labels: [] },
      { number: 3, assignees: [], labels: ['qa-assigned'] },
    ],
    board: [
      { number: 2, assignees: ['bob'], labels: [], qa: null },
      { number: 3, assignees: [], labels: ['qa-assigned'], qa: 'ann', qaCommentedAt: null },
      { number: 4, assignees: [], labels: [], qa: 'ben', qaCommentedAt: '2026-11-26T00:00:00Z' },
    ],
    linkedIssues: [
      { number: 1, priority: null, priorityRank: null, labels: ['mac'] },
      { number: 2, priority: null, priorityRank: null, labels: [] },
    ],
    crashes: [{ number: 2 }, { number: 7 }],
    reviewsPosted: [
      { pr: 10, author: 'ben', at: '2026-11-26T00:00:00Z' },
      { pr: 11, author: 'ben', at: '2026-11-26T00:00:00Z' },
    ],
    queueRuns: [{ id: 1, headBranch: 'gh-readonly-queue/main/pr-11-abc' }],
    activity: {
      merged: [
        { number: 8, author: 'ann', title: '', url: '', at: '' },
        { number: 9, author: 'bob', title: '', url: '', at: '' },
      ],
      opened: [
        { number: 1, author: 'x', title: '', url: '', at: '' },
        { number: 2, author: 'x', title: '', url: '', at: '' },
      ],
    },
  } as unknown as Snapshot;

  it('keeps what the QA sees: their PR, the mac issue, their issue to test', () => {
    const access = { login: 'ann', from: 'roles' as const, ...QA_MAC };
    // Her own PRs at "mine".
    access.prs = mine;
    const s = scopeSnapshot(snap, visibilityFor(access, snap));
    expect(s.prs.map((p) => [p.number, p.closesIssues])).toEqual([[10, [1]]]);
    expect(s.issues.map((i) => i.number)).toEqual([1, 3]);
    expect(s.board.map((b) => b.number)).toEqual([3]);
    expect(s.linkedIssues?.map((l) => l.number)).toEqual([1]);
    expect(s.crashes).toEqual([]);
    expect(s.reviewsPosted?.map((r) => r.pr)).toEqual([10]);
    expect(s.queueRuns).toEqual([]);
    expect(s.activity.merged.map((m) => m.number)).toEqual([8]);
    expect(s.activity.opened.map((o) => o.number)).toEqual([1]);
  });

  it('keeps the issues but not their QA work for the devs', () => {
    const access = { login: 'bob', from: 'roles' as const, ...rule(all, all, 'none') };
    const s = scopeSnapshot(snap, visibilityFor(access, snap));
    expect(s.prs).toHaveLength(2);
    expect(s.board.map((b) => [b.number, b.qa ?? null, b.qaCommentedAt ?? null])).toEqual([
      [2, null, null],
      [3, null, null],
      [4, null, null],
    ]);
    expect(s.crashes).toHaveLength(2);
    expect(s.queueRuns).toHaveLength(1);
  });

  it('is the snapshot itself for everything', () => {
    const access = { login: 'pm', from: 'planner' as const, ...EVERYTHING };
    expect(scopeSnapshot(snap, visibilityFor(access, snap))).toBe(snap);
  });
});

describe('cleanRule', () => {
  it('tidies a rule, and drops labels where everything shows', () => {
    expect(
      cleanRule({
        prs: { level: 'all', labels: ['x'] },
        issues: { level: 'none', labels: [' mac ', 'Mac', 'ui'] },
        qa: 'mine',
      }),
    ).toEqual(rule(all, { level: 'none', labels: ['mac', 'ui'] }, 'mine'));
  });

  it('says what is wrong', () => {
    expect(cleanRule(null)).toMatch(/a rule is/);
    expect(cleanRule({ prs: { level: 'some' }, issues: all, qa: 'all' })).toMatch(/^PRs: the level/);
    expect(cleanRule({ prs: all, issues: { level: 'none', labels: 'mac' }, qa: 'all' })).toMatch(
      /^issues: the labels are a list/,
    );
    expect(cleanRule({ prs: all, issues: all, qa: 'yes' })).toMatch(/^QA: the level/);
  });

  it('describes a rule for the history', () => {
    expect(describeRule(QA_MAC)).toBe('PRs none, issues none + mac, QA their own');
  });
});

describe('the access migration', () => {
  it('makes everyone signed in so far a dev, and keeps QA work from the devs', async () => {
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
      const at = journal.entries.findIndex((e: { tag: string }) => e.tag === '0020_access-rules');
      journal.entries = journal.entries.slice(0, at);
      await writeFile(join(before, 'meta/_journal.json'), JSON.stringify(journal));
      const client = new PGlite();
      const db = drizzle(client);
      await migrate(db, { migrationsFolder: before });
      await client.query(`INSERT INTO users (github_id, login) VALUES (1, 'alice'), (2, 'bob')`);
      await migrate(db, { migrationsFolder });
      const users = await client.query<{ login: string; roles: unknown }>(
        'SELECT login, roles FROM users ORDER BY login',
      );
      expect(users.rows).toEqual([
        { login: 'alice', roles: ['dev'] },
        { login: 'bob', roles: ['dev'] },
      ]);
      const rules = await client.query<{ scope: string; rule: unknown }>('SELECT scope, rule FROM access_rules');
      expect(rules.rows).toEqual([
        { scope: 'role:dev', rule: rule(all, all, 'none') },
        { scope: 'role:contributor', rule: rule(mine, mine, 'none') },
      ]);
      await client.close();
    } finally {
      await rm(before, { recursive: true, force: true });
    }
  });
});

describe('the sign-in config', () => {
  const base = { repo: { owner: 'o', name: 'r' } };

  it('reads the teams with their roles, and the older one team as dev', async () => {
    const { FileConfig } = await import('../../src/config/config.js');
    const teams = [
      { team: 'Devs', role: 'dev' },
      { team: 'QA', role: 'qa' },
    ];
    expect(FileConfig.parse({ ...base, signIn: { org: 'o', teams } }).signIn).toEqual({ org: 'o', teams });
    expect(FileConfig.parse({ ...base, signIn: { org: 'o', team: 'Devs' } }).signIn).toEqual({
      org: 'o',
      teams: [{ team: 'Devs', role: 'dev' }],
    });
  });

  it('refuses a role that is not lower-case words, no team, and both forms', async () => {
    const { FileConfig } = await import('../../src/config/config.js');
    expect(() => FileConfig.parse({ ...base, signIn: { org: 'o', teams: [{ team: 'QA', role: 'Q A' }] } })).toThrow();
    expect(() => FileConfig.parse({ ...base, signIn: { org: 'o', teams: [] } })).toThrow();
    // Both forms at once: neither is ignored silently.
    expect(() =>
      FileConfig.parse({ ...base, signIn: { org: 'o', team: 'Devs', teams: [{ team: 'QA', role: 'qa' }] } }),
    ).toThrow();
  });
});
