import { describe, expect, it } from 'vitest';
import {
  accessKey,
  EPIC_CLAIM_STATUSES,
  EVERYTHING,
  epicOpenIn,
  fixesGiven,
  givenToTest,
  isMaintainer,
  OWN,
  type Rule,
  resolveAccess,
  scopeSnapshot,
  Visibility,
  visibilityFor,
  widest,
} from '../../src/access/access.js';
import { cleanExceptions, cleanRule, describeExceptions, describeRule } from '../../src/access/store.js';
import type { Snapshot } from '../../src/widgets/model.js';

const rule = (prs: Rule['prs'], issues: Rule['issues'], qa: Rule['qa']): Rule => ({ prs, issues, qa });
const none = { level: 'none' as const, labels: [] };
const all = { level: 'all' as const, labels: [] };
const mine = { level: 'mine' as const, labels: [] };
const areas = { level: 'areas' as const, labels: [] };
const focus = { level: 'focus' as const, labels: [] };
/** The QA who sees only QA work, and the mac issues. */
const QA_MAC = rule(none, { level: 'none', labels: ['mac'] }, 'mine');

describe('resolveAccess', () => {
  const rules = {
    roles: { dev: rule(all, all, 'none'), qa: QA_MAC },
    people: { carol: rule(all, none, 'none') },
  };

  it('gives a planner everything, whatever the rules', () => {
    expect(resolveAccess('PM', ['qa', 'planner'], rules)).toMatchObject({ from: 'planner', ...EVERYTHING });
  });

  it('gives someone a full rule of their own, from before exceptions, as exceptions setting every level', () => {
    expect(resolveAccess('Carol', ['dev'], rules)).toMatchObject({ from: 'exceptions', prs: all, issues: none });
  });

  it("applies a person's exceptions to their roles' rule: their levels instead, their labels added", () => {
    const ex = {
      roles: rules.roles,
      people: {
        // QA: another level for issues only; PR labels on top of none.
        quinn: { prs: { labels: ['ci'] }, issues: { level: 'mine' as const, labels: [] } },
        // Labels on a level that becomes all add nothing.
        dan: {
          prs: { level: 'none' as const, labels: [] },
          issues: { level: 'all' as const, labels: [] },
          qa: 'all' as const,
        },
      },
    };
    expect(resolveAccess('quinn', ['qa'], ex)).toMatchObject({
      from: 'exceptions',
      prs: { level: 'none', labels: ['ci'] },
      issues: { level: 'mine', labels: ['mac'] },
      qa: 'mine',
    });
    expect(resolveAccess('Dan', ['qa'], ex)).toMatchObject({ prs: none, issues: all, qa: 'all' });
    // A full rule from before exceptions: their roles' labels now add up with theirs.
    const before = { roles: rules.roles, people: { quinn: rule(none, none, 'mine') } };
    expect(resolveAccess('quinn', ['qa'], before)).toMatchObject({ issues: { level: 'none', labels: ['mac'] } });
    // Exceptions that change nothing: their roles'.
    const empty = { roles: rules.roles, people: { erin: { prs: { labels: [] }, issues: { labels: [] } } } };
    expect(resolveAccess('erin', ['dev'], empty)).toMatchObject({ from: 'roles', prs: all, issues: all, qa: 'none' });
  });

  it('gives the widest of their roles', () => {
    expect(resolveAccess('dan', ['dev', 'qa'], rules)).toMatchObject({
      from: 'roles',
      prs: all,
      issues: all,
      qa: 'mine',
    });
  });

  it('gives a role without a rule, and no role at all, only their own', () => {
    expect(resolveAccess('erin', ['docs'], rules)).toMatchObject(OWN);
    expect(resolveAccess('erin', [], rules)).toMatchObject(OWN);
  });

  it("reads a role or a login named like an object's own property as any other name", () => {
    const empty = { roles: {}, people: {} };
    expect(resolveAccess('erin', ['constructor', 'toString'], empty)).toMatchObject({ from: 'roles', ...OWN });
    expect(resolveAccess('constructor', [], empty)).toMatchObject({ from: 'roles', ...OWN });
  });

  it('keeps the labels of the narrower roles together', () => {
    const r = widest([
      rule({ level: 'none', labels: ['mac'] }, mine, 'none'),
      rule(mine, { level: 'none', labels: ['Mac', 'ui'] }, 'none'),
    ]);
    expect(r).toEqual(rule({ level: 'mine', labels: ['mac'] }, { level: 'mine', labels: ['Mac', 'ui'] }, 'none'));
  });

  it('shares one key for everything, one per rule, and a key of their own where it shows their own', () => {
    expect(accessKey(resolveAccess('pm', ['planner'], rules))).toBe('full');
    expect(accessKey(resolveAccess('ann', ['qa'], rules))).not.toBe(accessKey(resolveAccess('ben', ['qa'], rules)));
    // The devs' rule has no "their own": every dev shares the same models.
    expect(accessKey(resolveAccess('bob', ['dev'], rules))).toBe(accessKey(resolveAccess('dan', ['dev'], rules)));
  });

  it("keeps every person's drafts on the issues shown, not the first reader's: the scoped snapshot is shared", () => {
    // A rule that isn't everything, without "their own": bob and dan share one scoped snapshot.
    const shared = { roles: { dev: rule(none, all, 'none') }, people: {} };
    const bob = resolveAccess('bob', ['dev'], shared);
    expect(accessKey(bob)).toBe(accessKey(resolveAccess('dan', ['dev'], shared)));
    const snap = {
      computedAt: '2026-12-06T00:00:00Z',
      prs: [],
      issues: [{ number: 7, assignees: [], labels: [], author: 'cy' }],
      board: [],
      activity: { merged: [], opened: [] },
      drafts: [
        { login: 'dan', number: 7, kind: 'comment', at: '2026-12-06T00:00:00Z', title: 'x', url: 'u' },
        { login: 'bob', number: 7, kind: 'close', at: '2026-12-06T00:00:00Z', title: 'x', url: 'u' },
      ],
    } as unknown as Snapshot;
    expect(scopeSnapshot(snap, visibilityFor(bob, snap)).drafts?.map((d) => d.login)).toEqual(['dan', 'bob']);
  });

  it('lets a founder see a PR that waits on the founders, outside their Areas: their move', () => {
    const devs = { roles: { dev: rule(areas, all, 'none') }, people: {} };
    const pr = (number: number, founderReview: 'waiting' | 'approved' | null) => ({
      number,
      author: 'cy',
      labels: [],
      closesIssues: [],
      founderReview,
    });
    const snap = {
      computedAt: '2026-12-16T00:00:00Z',
      prs: [pr(1, 'waiting'), pr(2, 'approved'), pr(3, null)],
      issues: [],
      board: [],
      activity: { merged: [], opened: [] },
      founders: ['bob'],
    } as unknown as Snapshot;
    const seen = (login: string, r = devs) =>
      scopeSnapshot(snap, visibilityFor(resolveAccess(login, ['dev'], r), snap)).prs.map((p) => p.number);
    expect(seen('Bob')).toEqual([1]);
    expect(seen('dan')).toEqual([]);
    // No PR at all stays none, founder or not.
    expect(seen('bob', { roles: { dev: rule(none, all, 'none') }, people: {} })).toEqual([]);
    // The PR panel, search and the Showcase check a database row, without the founders' review: the same answer.
    const v = visibilityFor(resolveAccess('bob', ['dev'], devs), snap);
    expect([1, 2, 3].map((number) => v.pr({ number, author: 'cy', labels: [] }))).toEqual([true, false, false]);
  });

  it("keeps a session's Hub calls, each naming an issue or a PR only where the reader sees it", () => {
    // Issues of the mac label only, and no PR.
    const qa = resolveAccess('qa-ann', ['qa'], { roles: { qa: QA_MAC }, people: {} });
    const at = '2026-12-10T00:00:00Z';
    const session = {
      id: 'aaaa1111',
      state: 'working',
      startedAt: at,
      lastAt: at,
      hub: [
        { tool: 'issue', number: 7, at },
        { tool: 'issue', number: 8, at },
        { tool: 'pull_request', number: 9, at },
        { tool: 'search', number: null, at },
      ],
    };
    const snap = {
      computedAt: at,
      prs: [],
      issues: [
        { number: 7, assignees: [], labels: ['mac'], author: 'cy' },
        { number: 8, assignees: [], labels: [], author: 'cy' },
      ],
      board: [],
      activity: { merged: [], opened: [] },
      agents: [
        {
          login: 'bob',
          machine: 'desk',
          reportedAt: at,
          sessions: [session],
          task: { name: 't', sessions: [session] },
        },
      ],
    } as unknown as Snapshot;
    const scoped = scopeSnapshot(snap, visibilityFor(qa, snap));
    const numbers = (list?: { hub?: { number?: number | null }[] }[]) => list?.[0]?.hub?.map((c) => c.number ?? null);
    expect(numbers(scoped.agents[0]?.task?.sessions)).toEqual([7, null, null, null]);
    expect(numbers(scoped.agents[0]?.sessions)).toEqual([7, null, null, null]);
    // The full snapshot keeps them, for the rules computed on it.
    expect(numbers(snap.agents[0]?.sessions)).toEqual([7, 8, 9, null]);
  });

  it("keeps a session's status only where its live marker shows: on a task whose PR or issue the reader sees", () => {
    const qa = resolveAccess('qa-ann', ['qa'], { roles: { qa: QA_MAC }, people: {} });
    const at = '2026-12-10T00:00:00Z';
    const said = (text: string) => ({
      id: 'aaaa1111',
      state: 'working',
      startedAt: at,
      lastAt: at,
      status: { text, at },
    });
    const row = (branch: string, text: string) => ({
      login: 'bob',
      machine: 'desk',
      reportedAt: at,
      sessions: [said(`main: ${text}`)],
      task: { name: branch, branch, sessions: [said(text)] },
    });
    const snap = {
      computedAt: at,
      prs: [],
      issues: [
        { number: 7, assignees: [], labels: ['mac'], author: 'cy' },
        { number: 8, assignees: [], labels: [], author: 'cy' },
      ],
      board: [],
      activity: { merged: [], opened: [] },
      // On #7, which they see; on #8, which they don't; on nothing.
      agents: [row('fix/dock-7', 'on seven'), row('fix/fog-8', 'on eight'), row('feat/gaze', 'on nothing')],
    } as unknown as Snapshot;
    const scoped = scopeSnapshot(snap, visibilityFor(qa, snap));
    const texts = (s: Snapshot) => s.agents.map((r) => r.task?.sessions?.[0]?.status?.text ?? null);
    expect(texts(scoped)).toEqual(['on seven', null, null]);
    // A main checkout session is on no card.
    expect(scoped.agents.map((r) => r.sessions?.[0]?.status ?? null)).toEqual([null, null, null]);
    expect(texts(snap)).toEqual(['on seven', 'on eight', 'on nothing']);
  });

  it("keeps a collision's other PRs and shared issues the reader sees; its login and files always", () => {
    const qa = resolveAccess('qa-ann', ['qa'], { roles: { qa: QA_MAC }, people: {} });
    const at = '2026-12-10T00:00:00Z';
    const c = (issues: number[], prs: number[], pathCount: number) => ({
      login: 'qa-ann',
      machine: 'desk',
      task: 't',
      with: 'bo',
      tasks: [],
      prs,
      issuePrs: prs,
      issues,
      paths: pathCount ? ['src/hud.rs'] : [],
      pathCount,
    });
    const snap = {
      computedAt: at,
      prs: [],
      issues: [
        { number: 7, assignees: [], labels: ['mac'], author: 'cy' },
        { number: 8, assignees: [], labels: [], author: 'cy' },
      ],
      board: [],
      activity: { merged: [], opened: [] },
      agents: [],
      collisions: [c([7, 8], [45], 0), c([8], [45], 1), c([8], [45], 0)],
    } as unknown as Snapshot;
    expect(scopeSnapshot(snap, visibilityFor(qa, snap)).collisions).toEqual([c([7], [], 0), c([], [], 1)]);
  });
});

describe('isMaintainer', () => {
  it('is the maintainer role, on top of any other', () => {
    expect(isMaintainer({ roles: ['dev', 'maintainer'] })).toBe(true);
    expect(isMaintainer({ roles: ['dev'] })).toBe(false);
    expect(isMaintainer({ roles: undefined })).toBe(false);
    // A planner is the project manager, not a maintainer by that alone.
    expect(isMaintainer(resolveAccess('pm', ['planner'], { roles: {}, people: {} }))).toBe(false);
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

  it('gives a QA the fixes of the issues given to them, and only those, whatever their QA level', () => {
    const board = [
      { number: 3, qa: 'Ann', labels: ['qa-assigned'] },
      { number: 4, qa: 'ben', labels: ['qa-assigned'] },
      // Named but not labelled: not given yet.
      { number: 5, qa: 'ann', labels: [] },
    ];
    const given = givenToTest('ann', board);
    expect([...given]).toEqual([3]);
    expect(fixesGiven({ closesIssues: [9, 3] }, given)).toBe(true);
    expect(fixesGiven({ closesIssues: [4] }, given)).toBe(false);
    // A PR referring to it (Refs #n) is one of its fixes too.
    expect(fixesGiven({ closesIssues: [4], refsIssues: [3] }, given)).toBe(true);
    expect(fixesGiven({}, given)).toBe(false);
  });

  it('shows all QA work at all, and none at none', () => {
    expect(qa(rule(none, none, 'all')).qa({ number: 1, assignees: [], labels: [], qa: 'ben' })).toBe(true);
    expect(qa(rule(none, none, 'all')).qa({ number: 2, assignees: [], labels: ['QA-Assigned'] })).toBe(true);
    expect(qa(rule(all, all, 'none')).qa({ number: 3, assignees: [], labels: ['qa-assigned'], qa: 'ann' })).toBe(false);
  });
});

describe('the areas and focus levels', () => {
  const issues = new Map([
    [7, { author: 'bob', labels: ['Mac'], milestone: null, epic: null }],
    [8, { author: 'bob', labels: [], milestone: 3, epic: null }],
    [9, { author: 'bob', labels: [], milestone: null, epic: 40 }],
  ]);
  const at = (prs: Rule['prs'], iss: Rule['issues']) =>
    new Visibility(
      { login: 'ann', from: 'roles', ...rule(prs, iss, 'none') },
      { issueOf: (n) => issues.get(n), areas: ['mac'], focus: [{ milestone: 3 }, { label: 'perf' }, { epic: 40 }] },
    );

  it('shows their own PRs, those in their areas, and with focus those the Focus names', () => {
    for (const v of [at(areas, none), at(focus, none)]) {
      expect(v.pr({ number: 1, author: 'Ann', labels: [] })).toBe(true);
      expect(v.pr({ number: 2, author: 'bob', labels: ['mac'] })).toBe(true);
      // By the issue it closes, or refers to.
      expect(v.pr({ number: 3, author: 'bob', labels: [], closesIssues: [7] })).toBe(true);
      expect(v.pr({ number: 4, author: 'bob', labels: [], refsIssues: [7] })).toBe(true);
      expect(v.pr({ number: 5, author: 'bob', labels: ['linux'] })).toBe(false);
    }
    // The Focus: a label, an issue's milestone, an issue's epic, an epic closed directly.
    expect(at(focus, none).pr({ number: 6, author: 'bob', labels: ['perf'] })).toBe(true);
    expect(at(focus, none).pr({ number: 7, author: 'bob', labels: [], closesIssues: [8] })).toBe(true);
    expect(at(focus, none).pr({ number: 8, author: 'bob', labels: [], closesIssues: [9] })).toBe(true);
    expect(at(focus, none).pr({ number: 9, author: 'bob', labels: [], closesIssues: [40] })).toBe(true);
    expect(at(areas, none).pr({ number: 6, author: 'bob', labels: ['perf'] })).toBe(false);
    expect(at(areas, none).pr({ number: 7, author: 'bob', labels: [], closesIssues: [8] })).toBe(false);
  });

  it('shows the issues assigned to them, opened by them, and in their areas', () => {
    const v = at(none, areas);
    expect(v.issue({ number: 1, assignees: ['ANN'], labels: [] })).toBe(true);
    expect(v.issue({ number: 2, assignees: [], labels: [], author: 'ann' })).toBe(true);
    // A database row names its author authorLogin.
    expect(v.issue({ number: 3, assignees: [], labels: [], authorLogin: 'Ann' })).toBe(true);
    expect(v.issue({ number: 4, assignees: [], labels: ['MAC'] })).toBe(true);
    expect(v.issue({ number: 5, assignees: [], labels: ['perf'] })).toBe(false);
    expect(v.issue({ number: 8, assignees: [], labels: [] })).toBe(false);
    // With focus, the Focus's label, milestone and epic, read from the row or the snapshot.
    expect(at(none, focus).issue({ number: 5, assignees: [], labels: ['perf'] })).toBe(true);
    expect(at(none, focus).issue({ number: 8, assignees: [], labels: [] })).toBe(true);
    expect(at(none, focus).issue({ number: 10, assignees: [], labels: [], milestoneNumber: 3 })).toBe(true);
    expect(at(none, focus).issue({ number: 11, assignees: [], labels: [], parentNumber: 40 })).toBe(true);
  });

  it('shows the issues and PRs under an epic of their areas, at areas and focus, not at mine', () => {
    const withEpics = (prs: Rule['prs'], iss: Rule['issues']) =>
      new Visibility(
        { login: 'ann', from: 'roles', ...rule(prs, iss, 'none') },
        { issueOf: (n) => issues.get(n), areas: [], areaEpics: [40] },
      );
    for (const level of [areas, focus]) {
      expect(withEpics(none, level).issue({ number: 12, assignees: [], labels: [], parentNumber: 40 })).toBe(true);
      expect(withEpics(none, level).issue({ number: 9, assignees: [], labels: [] })).toBe(true);
      expect(withEpics(none, level).issue({ number: 13, assignees: [], labels: [], parentNumber: 41 })).toBe(false);
      // A PR by the epic of the issue it closes, or the epic it closes itself.
      expect(withEpics(level, none).pr({ number: 20, author: 'bob', labels: [], closesIssues: [9] })).toBe(true);
      expect(withEpics(level, none).pr({ number: 21, author: 'bob', labels: [], closesIssues: [40] })).toBe(true);
      expect(withEpics(level, none).pr({ number: 22, author: 'bob', labels: [], closesIssues: [8] })).toBe(false);
    }
    expect(withEpics(none, mine).issue({ number: 12, assignees: [], labels: [], parentNumber: 40 })).toBe(false);
  });

  it('counts an issue they opened as their own at mine too, and not at none', () => {
    const v = (iss: Rule['issues']) => new Visibility({ login: 'ann', from: 'roles', ...rule(none, iss, 'none') });
    expect(v(mine).issue({ number: 1, assignees: [], labels: [], author: 'ann' })).toBe(true);
    expect(v(none).issue({ number: 1, assignees: [], labels: [], author: 'ann' })).toBe(false);
  });

  it('ranks the levels all, focus, areas, mine, none for someone with several roles', () => {
    expect(widest([rule(focus, areas, 'none'), rule(all, all, 'none')])).toEqual(rule(all, all, 'none'));
    expect(widest([rule(mine, areas, 'none'), rule(focus, mine, 'mine')])).toEqual(rule(focus, areas, 'mine'));
  });

  it("ranks a level it does not know (a later version's) as none: it never widens", () => {
    const odd = { level: 'later' as unknown as 'none', labels: [] };
    expect(widest([rule(odd, odd, 'none'), rule(mine, none, 'none')]).prs).toEqual(mine);
  });

  it('builds a view per person at areas and focus, whose areas differ', () => {
    const a = { login: 'ann', from: 'roles' as const, ...rule(focus, areas, 'none') };
    expect(accessKey(a)).not.toBe(accessKey({ ...a, login: 'bob' }));
  });

  it('takes areas and focus for PRs and issues, not for QA work', () => {
    expect(cleanRule(rule(focus, areas, 'none'))).toEqual(rule(focus, areas, 'none'));
    expect(cleanRule({ ...rule(all, all, 'none'), qa: 'areas' })).toBe('QA: the level is all, mine or none');
    expect(cleanExceptions({ prs: { level: 'focus' }, qa: 'focus' })).toMatch(/^QA:/);
    expect(describeRule(rule(focus, areas, 'none'))).toBe(
      'PRs their own, labels and Team Focus, issues their own and labels, QA none',
    );
  });

  it('reads their areas and the Focus in force from the snapshot', () => {
    const FOCUS = {
      items: [{ milestone: 2 }],
      follow: false,
      only: false,
      endsAt: null,
      untilMilestone: null,
      setBy: 'p',
      setAt: '',
    };
    const snap = {
      computedAt: '2026-12-06T00:00:00Z',
      issues: [{ number: 7, assignees: [], labels: ['ios'], author: 'cy', milestone: 2 }],
      board: [],
      milestones: [{ number: 2, title: 'M2', state: 'open' }],
      priorities: {
        focus: FOCUS,
        reviewsFirst: false,
        areas: { ann: ['mac'] },
      },
    } as unknown as Snapshot;
    const v = visibilityFor({ login: 'Ann', from: 'roles', ...rule(focus, areas, 'none') }, snap);
    expect(v.pr({ number: 1, author: 'bob', labels: ['mac'] })).toBe(true);
    expect(v.pr({ number: 2, author: 'bob', labels: [], closesIssues: [7] })).toBe(true);
    expect(v.issue({ number: 7, assignees: [], labels: ['ios'] })).toBe(false);
    // An ended Focus names nothing.
    const ended = {
      ...snap,
      priorities: { focus: { ...FOCUS, endsAt: '2026-12-01T00:00:00Z' }, reviewsFirst: false, areas: { ann: ['mac'] } },
    };
    const w = visibilityFor({ login: 'ann', from: 'roles', ...rule(focus, areas, 'none') }, ended);
    expect(w.pr({ number: 2, author: 'bob', labels: [], closesIssues: [7] })).toBe(false);
  });
});

describe('the dev areas migration', () => {
  it('changes only the seeded dev rule, and keeps a maintainer rule a planner set', async () => {
    const { testDbBefore } = await import('../helpers/db.js');
    const { client, migrateRest } = await testDbBefore('0034_dev-areas-access');
    await client.query(
      `UPDATE access_rules SET rule = '{"prs":{"level":"all","labels":[]},"issues":{"level":"mine","labels":[]},"qa":"none"}'::jsonb WHERE scope = 'role:dev'`,
    );
    await client.query(
      `INSERT INTO access_rules (scope, rule, set_by) VALUES ('role:maintainer', '{"prs":{"level":"all","labels":[]},"issues":{"level":"mine","labels":[]},"qa":"mine"}'::jsonb, 'pat')`,
    );
    await migrateRest();
    const rules = await client.query<{ scope: string; rule: unknown }>(
      `SELECT scope, rule FROM access_rules WHERE scope IN ('role:dev', 'role:maintainer') ORDER BY scope`,
    );
    expect(rules.rows).toEqual([
      { scope: 'role:dev', rule: rule(all, mine, 'none') },
      { scope: 'role:maintainer', rule: rule(all, mine, 'mine') },
    ]);
    const log = await client.query(
      `SELECT 1 FROM access_log WHERE text LIKE '%dev role%their own, areas%' OR text LIKE '%maintainer role%'`,
    );
    expect(log.rows).toHaveLength(0);
    await client.close();
  });
});

describe('the community role migration', () => {
  it('gives the community role every PR and issue and no QA work, the first time only', async () => {
    const { testDbBefore } = await import('../helpers/db.js');
    const { client, migrateRest } = await testDbBefore('0052_community-role');
    await migrateRest();
    const rules = await client.query(`SELECT rule, set_by FROM access_rules WHERE scope = 'role:community'`);
    expect(rules.rows).toEqual([{ rule: rule(all, all, 'none'), set_by: 'hub' }]);
    const log = await client.query(`SELECT 1 FROM access_log WHERE text LIKE '%community role%'`);
    expect(log.rows).toHaveLength(1);
    await client.close();
  });

  it('keeps a rule a planner set for the role before', async () => {
    const { testDbBefore } = await import('../helpers/db.js');
    const { client, migrateRest } = await testDbBefore('0052_community-role');
    await client.query(
      `INSERT INTO access_rules (scope, rule, set_by) VALUES ('role:community', '{"prs":{"level":"mine","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}'::jsonb, 'pat')`,
    );
    await migrateRest();
    const rules = await client.query(`SELECT rule, set_by FROM access_rules WHERE scope = 'role:community'`);
    expect(rules.rows).toEqual([{ rule: rule(mine, all, 'none'), set_by: 'pat' }]);
    const log = await client.query(`SELECT 1 FROM access_log WHERE text LIKE '%community role%'`);
    expect(log.rows).toHaveLength(0);
    await client.close();
  });
});

describe('epicOpenIn', () => {
  const at = (number: number, o: Partial<Snapshot['board'][number]> = {}) => ({
    number,
    title: `Issue ${number}`,
    url: '',
    assignees: [],
    labels: [],
    createdAt: null,
    boardStatus: 'Todo',
    ...o,
  });
  const snap = {
    board: [
      at(1, { issueType: 'Epic', boardStatus: 'In progress' }),
      at(2, { parentNumber: 1 }),
      at(3, { parentNumber: 1, boardStatus: 'In progress' }),
      at(4, { parentNumber: 1, boardStatus: 'Triage' }),
      at(5, { parentNumber: 1, boardStatus: 'Waiting Review' }),
      at(6, { parentNumber: 1, assignees: ['bob'] }),
      // Under an issue that isn't an epic, under an epic the reader doesn't see, under none.
      at(7, { parentNumber: 2 }),
      at(8, { parentNumber: 99 }),
      at(9),
      // An epic under an epic is a landmark, not work.
      at(10, { parentNumber: 1, issueType: 'Epic' }),
    ],
  };

  it('gives a dev, a maintainer or a contributor the free sub-issues of an epic in Todo or In progress', () => {
    expect(EPIC_CLAIM_STATUSES).toEqual(['Todo', 'In progress']);
    for (const roles of [['dev'], ['maintainer'], ['contributor'], ['qa', 'contributor']])
      expect([...epicOpenIn(roles, snap)]).toEqual([2, 3]);
  });

  it('gives nothing to a QA, a community manager or a planner alone', () => {
    for (const roles of [['qa'], ['community'], ['planner'], [], undefined])
      expect(epicOpenIn(roles, snap).size).toBe(0);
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
    mergedRecent: [
      { number: 8, author: 'ann', labels: [], issues: [1, 2] },
      { number: 9, author: 'bob', labels: [], issues: [2] },
    ],
    assignedMerged: [
      { number: 8, author: 'ann', labels: [], issues: [1, 2] },
      { number: 9, author: 'bob', labels: [], issues: [2] },
      { number: 12, author: 'ann', labels: [], issues: [2] },
    ],
    qaIssues: [{ number: 3 }],
    recentBugs: [{ number: 1 }],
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
    // A contributor's next issue reads the merges: hers, with the issues she sees; the Control room's history not.
    expect(s.mergedRecent?.map((p) => [p.number, p.issues])).toEqual([[8, [1]]]);
    // The merged PRs of held issues alike, and none left naming no issue she sees.
    expect(s.assignedMerged?.map((p) => [p.number, p.issues])).toEqual([[8, [1]]]);
    expect([s.qaIssues, s.recentBugs]).toEqual([[], []]);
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

  it("leaves the fix of a QA's issue to test out of their snapshot: their PR level still decides", () => {
    const withFixes = {
      ...snap,
      prs: [...snap.prs, { number: 12, author: 'bob', labels: [], closesIssues: [3] }],
    } as unknown as Snapshot;
    const access = { login: 'ann', from: 'roles' as const, ...QA_MAC };
    const s = scopeSnapshot(withFixes, visibilityFor(access, withFixes));
    expect(s.prs.map((p) => p.number)).not.toContain(12);
  });

  it('is the snapshot itself for everything', () => {
    const access = { login: 'pm', from: 'planner' as const, ...EVERYTHING };
    expect(scopeSnapshot(snap, visibilityFor(access, snap))).toBe(snap);
  });
});

describe('cleanExceptions', () => {
  it("keeps the levels set, their roles' where none, and tidies the labels", () => {
    expect(
      cleanExceptions({
        prs: { level: null, labels: [' mac ', 'MAC'] },
        issues: { level: 'all', labels: ['x'] },
        qa: null,
      }),
    ).toEqual({ prs: { labels: ['mac'] }, issues: { level: 'all', labels: [] } });
    expect(cleanExceptions({ qa: 'none' })).toEqual({ prs: { labels: [] }, issues: { labels: [] }, qa: 'none' });
  });

  it('refuses what it cannot read', () => {
    expect(cleanExceptions(null)).toMatch(/exceptions are/);
    expect(cleanExceptions({ prs: { level: 'some' } })).toMatch(/^PRs: the level/);
    expect(cleanExceptions({ issues: { labels: 'mac' } })).toMatch(/^issues: the labels are a list/);
    expect(cleanExceptions({ qa: 'yes' })).toMatch(/^QA: the level/);
  });

  it('says only what they change, in the history', () => {
    expect(describeExceptions({ prs: { labels: ['ci'] }, issues: { level: 'mine', labels: [] }, qa: 'all' })).toBe(
      'PRs + ci, issues their own, QA all',
    );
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
    // Only this test needs a database: the rest of the file loads none.
    const { testDbBefore } = await import('../helpers/db.js');
    const { client, migrateRest } = await testDbBefore('0020_access-rules');
    await client.query(`INSERT INTO users (github_id, login) VALUES (1, 'alice'), (2, 'bob')`);
    await migrateRest();
    const users = await client.query<{ login: string; roles: unknown }>(
      'SELECT login, roles FROM users ORDER BY login',
    );
    expect(users.rows).toEqual([
      { login: 'alice', roles: ['dev'] },
      { login: 'bob', roles: ['dev'] },
    ]);
    const rules = await client.query<{ scope: string; rule: unknown }>('SELECT scope, rule FROM access_rules');
    // 0034 moves the seeded dev rule to their own work and their areas', and gives maintainers everything; 0052 seeds the community managers'.
    expect(rules.rows).toEqual(
      expect.arrayContaining([
        { scope: 'role:dev', rule: rule(focus, areas, 'none') },
        { scope: 'role:contributor', rule: rule(mine, mine, 'none') },
        { scope: 'role:maintainer', rule: rule(all, all, 'none') },
        { scope: 'role:community', rule: rule(all, all, 'none') },
      ]),
    );
    expect(rules.rows).toHaveLength(4);
    await client.close();
  });
});

describe('the fixed roles migration', () => {
  it("makes any other role a contributor's, drops its rule, and says so in the history", async () => {
    const { testDbBefore } = await import('../helpers/db.js');
    const { client, migrateRest } = await testDbBefore('0030_fixed-roles');
    await client.query(`INSERT INTO sign_in_teams (team, name, role, added_by) VALUES
      ('devs', 'Devs', 'dev', 'pm'), ('qa-mac', 'QA Mac', 'mac-testers', 'pm'), ('leads', 'Leads', 'planner', 'pm')`);
    await client.query(`INSERT INTO sign_in_people (github_id, login, role, added_by) VALUES
      (7, 'Carla', 'docs', 'pm'), (9, 'dan', 'maintainer', 'pm')`);
    await client.query(`DELETE FROM access_rules`);
    await client.query(`INSERT INTO access_rules (scope, rule, set_by) VALUES
      ('role:dev', '{"prs":{"level":"all","labels":[]},"issues":{"level":"all","labels":[]},"qa":"none"}', 'pm'),
      ('role:mac-testers', '{"prs":{"level":"none","labels":["mac"]},"issues":{"level":"none","labels":[]},"qa":"mine"}', 'pm'),
      ('carla', '{"prs":{"level":"all","labels":[]},"issues":{"level":"none","labels":[]},"qa":"none"}', 'pm')`);
    await client.query(`INSERT INTO users (github_id, login, roles) VALUES
      (1, 'ann', '["dev","mac-testers"]'), (2, 'bob', '["docs","frontend"]'), (3, 'pat', '["qa"]')`);
    await migrateRest();
    const rows = async (sql: string) => (await client.query(sql)).rows;
    expect(await rows('SELECT team, role FROM sign_in_teams ORDER BY team')).toEqual([
      { team: 'devs', role: 'dev' },
      { team: 'leads', role: 'planner' },
      { team: 'qa-mac', role: 'contributor' },
    ]);
    expect(await rows('SELECT login, role FROM sign_in_people ORDER BY login')).toEqual([
      { login: 'Carla', role: 'contributor' },
      { login: 'dan', role: 'maintainer' },
    ]);
    // A person's rule stays: it reads as exceptions now.
    expect(
      (await rows('SELECT scope FROM access_rules ORDER BY scope')).map((r) => (r as { scope: string }).scope),
      // role:maintainer comes with 0034, role:community with 0052.
    ).toEqual(['carla', 'role:community', 'role:dev', 'role:maintainer']);
    expect(await rows('SELECT login, roles FROM users ORDER BY login')).toEqual([
      { login: 'ann', roles: ['contributor', 'dev'] },
      { login: 'bob', roles: ['contributor'] },
      { login: 'pat', roles: ['qa'] },
    ]);
    const log = (await rows('SELECT text FROM access_log ORDER BY id')).map((r) => (r as { text: string }).text);
    expect(log.filter((t) => t.endsWith('fixed now'))).toEqual([
      'gave the team QA Mac the role contributor (was mac-testers): the roles are fixed now',
      'gave Carla the role contributor (was docs): the roles are fixed now',
      "removed the mac-testers role's rule: the roles are fixed now",
    ]);
    await client.close();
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

  it('takes no team: the Access page lists them', async () => {
    const { FileConfig } = await import('../../src/config/config.js');
    expect(FileConfig.parse({ ...base, signIn: { org: 'o' } }).signIn).toEqual({ org: 'o', teams: [] });
  });

  it('reads the older planners as owners, each once', async () => {
    const { FileConfig } = await import('../../src/config/config.js');
    const c = FileConfig.parse({ ...base, signIn: { org: 'o' }, owners: ['Pat'], planners: ['pat', 'lee'] });
    expect(c.owners).toEqual(['Pat', 'lee']);
    expect(c).not.toHaveProperty('planners');
  });

  it('reads a role from before they were fixed: added as a contributor (src/auth/sign-in-teams.ts)', async () => {
    const { FileConfig } = await import('../../src/config/config.js');
    const teams = [{ team: 'QA Mac', role: 'mac-testers' }];
    expect(FileConfig.parse({ ...base, signIn: { org: 'o', teams } }).signIn.teams).toEqual(teams);
  });

  it('refuses a role that is not lower-case words, and both forms', async () => {
    const { FileConfig } = await import('../../src/config/config.js');
    expect(() => FileConfig.parse({ ...base, signIn: { org: 'o', teams: [{ team: 'QA', role: 'Q A' }] } })).toThrow();
    // Both forms at once: neither is ignored silently.
    expect(() =>
      FileConfig.parse({ ...base, signIn: { org: 'o', team: 'Devs', teams: [{ team: 'QA', role: 'qa' }] } }),
    ).toThrow();
  });
});
