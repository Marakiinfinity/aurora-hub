// Collisions (src/widgets/collisions.ts): two people's work running into each
// other, on an issue or a file, before a merge conflict tells them.

import { describe, expect, it } from 'vitest';
import { FileConfig } from '../../src/config/config.js';
import {
  type Collision,
  collisionWords,
  findCollisions,
  ignoredFile,
  MAX_SHARED,
  pathKey,
  stillSeen,
} from '../../src/widgets/collisions.js';
import type { MergedPr, Snapshot, SnapshotPr } from '../../src/widgets/model.js';
import type { SnapshotAgentRow } from '../../src/widgets/work.js';

const NOW = '2026-12-10T12:00:00Z';
const pr = (n: number, author: string, headRef: string, extra: Partial<SnapshotPr> = {}): SnapshotPr =>
  ({
    number: n,
    author,
    headRef,
    headSha: `${n}`.padStart(40, 'a'),
    isBot: false,
    closesIssues: [],
    refsIssues: [],
    ...extra,
  }) as unknown as SnapshotPr;
const row = (
  login: string,
  machine: string,
  branch: string,
  extra: Partial<NonNullable<SnapshotAgentRow['task']>> = {},
): SnapshotAgentRow => ({
  login,
  machine,
  reportedAt: NOW,
  task: {
    name: branch.split('/').at(-1) as string,
    branch,
    lastCommitAt: '2026-12-10T10:00:00Z',
    lastCommit: 'Work',
    lastChangeAt: null,
    agentAt: null,
    changedFiles: 1,
    ahead: 1,
    firstSeenAt: '2026-12-09T00:00:00Z',
    ...extra,
  },
});
const snap = (agents: SnapshotAgentRow[], prs: SnapshotPr[] = [], issues = [904, 905]) =>
  ({
    computedAt: NOW,
    prs,
    issues: issues.map((number) => ({ number, assignees: [] })),
    claims: [],
    agents,
  }) as unknown as Snapshot;
const paths = (...list: [string, string, string, string[]][]) =>
  new Map(list.map(([login, machine, name, p]) => [pathKey(login, machine, name), p]));

describe('collisions', () => {
  it("tells two people's tasks on the same issue, each to the other, with the other's branch", () => {
    const found = findCollisions(
      snap([row('ann', 'desk', 'fix/hud-904'), row('bo', 'pc', 'feat/hud-scale-904')]),
      paths(),
    );
    expect(found).toEqual([
      {
        login: 'ann',
        machine: 'desk',
        task: 'hud-904',
        with: 'bo',
        tasks: [{ machine: 'pc', name: 'hud-scale-904', branch: 'feat/hud-scale-904', issue: true }],
        prs: [],
        issuePrs: [],
        issues: [904],
        paths: [],
        pathCount: 0,
        allPaths: [],
      },
      {
        login: 'bo',
        machine: 'pc',
        task: 'hud-scale-904',
        with: 'ann',
        tasks: [{ machine: 'desk', name: 'hud-904', branch: 'fix/hud-904', issue: true }],
        prs: [],
        issuePrs: [],
        issues: [904],
        paths: [],
        pathCount: 0,
        allPaths: [],
      },
    ]);
    expect(collisionWords(found.slice(0, 1))).toBe('bo is on #904 too');
  });

  it('tells two people changing the same file: only the files both change', () => {
    const found = findCollisions(
      snap([row('ann', 'desk', 'feat/gaze'), row('bo', 'pc', 'feat/fog')]),
      paths(
        ['ann', 'desk', 'gaze', ['src/hud.rs', 'src/gaze.rs', 'src/ui.rs', 'src/net.rs']],
        ['bo', 'pc', 'fog', ['src/ui.rs', 'src/fog.rs', 'src/hud.rs', 'src/net.rs']],
      ),
    );
    expect(found.map((c) => [c.login, c.with, c.paths, c.pathCount, c.issues])).toEqual([
      ['ann', 'bo', ['src/hud.rs', 'src/net.rs', 'src/ui.rs'], 3, []],
      ['bo', 'ann', ['src/hud.rs', 'src/net.rs', 'src/ui.rs'], 3, []],
    ]);
    expect(collisionWords(found.slice(0, 1))).toBe('bo changes src/hud.rs, src/net.rs +1 too');
  });

  it("tells someone else's open PR on the task's issue, and keeps one collision per person", () => {
    const found = findCollisions(
      snap(
        [row('ann', 'desk', 'fix/hud-904'), row('bo', 'pc', 'feat/hud-904')],
        [
          pr(45, 'bo', 'feat/hud-904', { closesIssues: [904], updatedAt: NOW }),
          pr(46, 'cy', 'fix/other', { refsIssues: [904], updatedAt: NOW }),
        ],
      ),
      paths(['ann', 'desk', 'hud-904', ['src/hud.rs']], ['bo', 'pc', 'hud-904', ['src/hud.rs']]),
    );
    const ann = found.filter((c) => c.login === 'ann');
    expect(ann.map((c) => [c.with, c.tasks.length, c.prs, c.issues, c.paths])).toEqual([
      ['bo', 1, [45], [904], ['src/hud.rs']],
      // No task of cy's reported: their PR names the issue.
      ['cy', 0, [46], [904], []],
    ]);
    expect(collisionWords(ann.slice(0, 1))).toBe('bo is on #904 too, and changes src/hud.rs too');
    // The task's item says everyone at once.
    expect(collisionWords(ann)).toBe('bo and cy are on #904 too, and change src/hud.rs too');
    expect(collisionWords([...ann, { ...ann[1], with: 'dee' } as Collision])).toBe(
      'bo, cy and 1 other are on #904 too, and change src/hud.rs too',
    );
  });

  it("leaves out a single-branch clone's task once its PR merged, as a pruned branch is", () => {
    const shared = ['src/hud.rs'];
    // `set` with no count: a clone that fetches main alone, which never sees its branch deleted.
    const single = { upstream: 'set' as const, unpushed: null };
    const found = (mergedAt: string) =>
      findCollisions(
        {
          ...snap([row('ann', 'desk', 'fix/hud-904'), row('cy', 'pc', 'fix/old-905', single)]),
          mergedRecent: [{ number: 60, author: 'cy', headRef: 'fix/old-905', mergedAt, isBot: false } as MergedPr],
        },
        paths(['ann', 'desk', 'hud-904', shared], ['cy', 'pc', 'old-905', shared]),
      ).map((c) => c.login);
    // Merged after cy's last commit (10:00): done.
    expect(found('2026-12-10T11:00:00Z')).toEqual([]);
    // Merged before it: cy works on the same branch again, and the file is shared.
    expect(found('2026-12-10T09:00:00Z')).toEqual(['ann', 'cy']);
  });

  it("never one person's own tasks, a review checkout, a merged branch, or a task idle a week", () => {
    const shared = ['src/hud.rs'];
    const found = findCollisions(
      snap(
        [
          row('ann', 'desk', 'fix/hud-904'),
          // Their own second task: theirs to organize.
          row('ANN', 'laptop', 'fix/hud-more-904'),
          // Ann's PR checked out by bo to review it.
          row('bo', 'pc', 'review/pr-50'),
          // Merged: its branch is gone on the remote.
          row('cy', 'pc', 'fix/old-904', { upstream: 'gone' }),
          // Nothing moved for eight days, though the Hub first saw it today (a PC reporting anew).
          row('dee', 'pc', 'fix/stale-904', {
            lastCommitAt: '2026-12-02T00:00:00Z',
            firstSeenAt: '2026-12-10T11:00:00Z',
          }),
        ],
        [pr(50, 'ann', 'fix/hud-904', { closesIssues: [904] })],
      ),
      paths(
        ['ann', 'desk', 'hud-904', shared],
        ['ann', 'laptop', 'hud-more-904', shared],
        ['bo', 'pc', 'pr-50', shared],
        ['cy', 'pc', 'old-904', shared],
        ['dee', 'pc', 'stale-904', shared],
      ),
    );
    expect(found).toEqual([]);
  });

  it('never on an epic, nor through a PR untouched for a week', () => {
    const issues = [
      { number: 900, assignees: [], issueType: 'Epic' },
      { number: 904, assignees: [] },
    ];
    const found = findCollisions(
      {
        ...snap(
          [row('ann', 'desk', 'fix/hud-904'), row('bo', 'pc', 'feat/epic-900')],
          [
            // Ann's PR refers to the epic; bo's branch names it.
            pr(50, 'ann', 'fix/hud-904', { closesIssues: [904], refsIssues: [900], updatedAt: NOW }),
            // Cy's PR on #904, left alone since November.
            pr(46, 'cy', 'fix/old', { closesIssues: [904], updatedAt: '2026-11-20T00:00:00Z' }),
          ],
        ),
        issues,
      } as unknown as Snapshot,
      paths(),
    );
    expect(found).toEqual([]);
  });

  it('leaves out the files every task edits: TASKS.md anywhere by default, or the list given', () => {
    expect(ignoredFile('TASKS.md', ['TASKS.md'])).toBe(true);
    expect(ignoredFile('docs/TASKS.md', ['TASKS.md'])).toBe(true);
    expect(ignoredFile('docs/index.md', ['docs/index.md'])).toBe(true);
    expect(ignoredFile('web/docs/index.md', ['docs/index.md'])).toBe(false);
    expect(ignoredFile('MYTASKS.md', ['TASKS.md'])).toBe(false);
    const agents = [row('ann', 'desk', 'feat/a'), row('bo', 'pc', 'feat/b')];
    const both = paths(
      ['ann', 'desk', 'a', ['TASKS.md', 'CHANGELOG.md', 'docs/index.md']],
      ['bo', 'pc', 'b', ['TASKS.md', 'CHANGELOG.md', 'docs/index.md']],
    );
    expect(findCollisions(snap(agents), both).map((c) => c.paths)).toEqual([['docs/index.md'], ['docs/index.md']]);
    expect(findCollisions(snap(agents), both, { ignore: ['docs/index.md'] }).map((c) => c.paths)).toEqual([
      ['CHANGELOG.md', 'TASKS.md'],
      ['CHANGELOG.md', 'TASKS.md'],
    ]);
  });

  it('reads collisions.ignore from hub.config.yaml: TASKS.md and CHANGELOG.md when absent, names and paths only', () => {
    const base = { repo: { owner: 'o', name: 'n' }, signIn: { org: 'o', teams: [] } };
    expect(FileConfig.parse(base).collisions.ignore).toEqual(['TASKS.md', 'CHANGELOG.md']);
    expect(FileConfig.parse({ ...base, collisions: { ignore: ['docs/index.md', 'a'] } }).collisions.ignore).toEqual([
      'docs/index.md',
      'a',
    ]);
    for (const bad of ['./TASKS.md', '/TASKS.md', 'docs/', ''])
      expect(FileConfig.safeParse({ ...base, collisions: { ignore: [bad] } }).success).toBe(false);
  });

  it("tells someone else's open PR changing a file the task changes, from GitHub's list of its files", () => {
    const found = findCollisions(
      snap(
        [row('ann', 'desk', 'feat/gaze')],
        [pr(47, 'cy', 'fix/hud', { updatedAt: NOW }), pr(48, 'dee', 'fix/net', { updatedAt: NOW })],
      ),
      paths(['ann', 'desk', 'gaze', ['src/hud.rs', 'TASKS.md']]),
      {
        prFiles: new Map([
          [47, ['src/hud.rs', 'src/x.rs', 'TASKS.md']],
          [48, ['src/net.rs']],
        ]),
      },
    );
    expect(found.map((c) => [c.with, c.prs, c.paths, c.issues])).toEqual([['cy', [47], ['src/hud.rs'], []]]);
  });

  it('keeps a seen collision seen until it holds something new', () => {
    const c = {
      ...findCollisions(snap([row('ann', 'desk', 'fix/hud-904'), row('bo', 'pc', 'fix/x-904')]), paths())[0],
    };
    const seen = {
      login: 'ann',
      key: 'k',
      logins: ['bo'],
      issues: [904],
      prs: [],
      paths: ['src/a.rs'],
      pathCount: 1,
      seenAt: NOW,
    };
    const at = c as Collision;
    const seenOne = (x: Collision) => stillSeen([x], seen);
    expect(stillSeen([at], undefined)).toBe(false);
    expect(seenOne(at)).toBe(true);
    expect(seenOne({ ...at, issues: [904, 905] })).toBe(false);
    expect(seenOne({ ...at, prs: [45] })).toBe(false);
    expect(seenOne({ ...at, paths: ['src/b.rs'], pathCount: 1, allPaths: ['src/b.rs'] })).toBe(false);
    expect(seenOne({ ...at, paths: ['src/a.rs'], pathCount: 2, allPaths: ['src/a.rs', 'src/c.rs'] })).toBe(false);
    // Someone new: grown, whatever they share; one gone: still seen.
    expect(stillSeen([at, { ...at, with: 'cy' }], seen)).toBe(false);
    expect(stillSeen([], seen)).toBe(true);
  });

  it('keeps a seen collision on every shared file, past the 20 named', () => {
    const files = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, k) => `src/f${String(from + k).padStart(2, '0')}.rs`);
    const at = (all: string[]) =>
      ({
        issues: [],
        prs: [],
        paths: all.slice(0, MAX_SHARED),
        pathCount: all.length,
        allPaths: all,
        with: 'bo',
      }) as unknown as Collision;
    const seen = {
      login: 'ann',
      key: 'k',
      logins: ['bo'],
      issues: [],
      prs: [],
      paths: files(1, 22),
      pathCount: 22,
      seenAt: NOW,
    };
    // One gone from the named: f21 slides in, seen all the same.
    expect(stillSeen([at([...files(1, 4), ...files(6, 22)])], seen)).toBe(true);
    // A new one past the named, the count the same: grown.
    expect(stillSeen([at([...files(1, 21), 'src/z.rs'])], seen)).toBe(false);
  });

  it(`names at most ${MAX_SHARED} shared files, and counts them all`, () => {
    const many = Array.from({ length: 30 }, (_, k) => `src/f${String(k).padStart(2, '0')}.rs`);
    const [c] = findCollisions(
      snap([row('ann', 'desk', 'feat/a'), row('bo', 'pc', 'feat/b')]),
      paths(['ann', 'desk', 'a', many], ['bo', 'pc', 'b', many]),
    );
    expect(c?.paths).toHaveLength(MAX_SHARED);
    expect(c?.pathCount).toBe(30);
  });
});
