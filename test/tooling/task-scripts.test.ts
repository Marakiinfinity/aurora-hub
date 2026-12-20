// scripts/new-task.sh and scripts/end-task.sh on a throwaway repository: a
// bare origin, a clone with the scripts, and a stub `gh` that answers
// `gh pr list` with the pull requests each test sets. end-task.sh deletes
// worktrees and branches, so what it must keep is tested first of all.
// Needs git and jq (CI has them; the scripts/npm.sh container has no git).

import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const has = (tool: string) => spawnSync(tool, ['--version']).status === 0;
const SCRIPTS = join(import.meta.dirname, '../../scripts');

type Pr = {
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  headRefName: string;
  headRefOid: string;
  isCrossRepository?: boolean;
};

let root: string;
let repo: string;
let env: NodeJS.ProcessEnv;

function run(cmd: string, args: string[], cwd = repo) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}
function git(args: string[], cwd = repo): string {
  const r = run('git', args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`);
  return r.out.trim();
}
const endTask = (...args: string[]) => run('bash', ['scripts/end-task.sh', ...args]);
/** end-task.sh run from another folder, as a person in a task's folder would. */
const endTaskFrom = (cwd: string, ...args: string[]) => run('bash', [join(repo, 'scripts/end-task.sh'), ...args], cwd);
const newTask = (...args: string[]) => run('bash', ['scripts/new-task.sh', ...args]);
function prs(list: Pr[]) {
  writeFileSync(join(root, 'prs.json'), JSON.stringify(list.map((p) => ({ isCrossRepository: false, ...p }))));
}
/** A task's worktree on a new branch from main, with one commit of its own. */
function task(name: string, branch = `feat/${name}`): { dir: string; head: string } {
  const dir = join(root, 'work', name);
  git(['worktree', 'add', '-q', '--no-track', '-b', branch, dir, 'main']);
  writeFileSync(join(dir, `${name}.txt`), name);
  git(['add', '.'], dir);
  git(['commit', '-q', '-m', name], dir);
  return { dir, head: git(['rev-parse', 'HEAD'], dir) };
}
const branchExists = (branch: string) =>
  run('git', ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]).code === 0;

describe.skipIf(!has('git') || !has('jq'))('the task scripts', () => {
  beforeEach(() => {
    // Real path: git records a worktree's resolved path.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'hub-tasks-')));
    repo = join(root, 'repo');
    const bin = join(root, 'bin');
    mkdirSync(join(repo, 'scripts'), { recursive: true });
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'gh'),
      `#!/bin/sh\n[ "$1 $2" = "pr list" ] && exec cat "${join(root, 'prs.json')}"\nexit 1\n`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    env = {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@hub.example.org',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@hub.example.org',
      HUB_WORK_DIR: join(root, 'work'),
    };
    prs([]);
    for (const f of ['new-task.sh', 'end-task.sh', 'pr-conventions.mjs'])
      copyFileSync(join(SCRIPTS, f), join(repo, 'scripts', f));
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.scratch/\n.env\ndesktop/target/\ndesktop/gen/\n');
    git(['init', '-q', '--bare', '-b', 'main', join(root, 'origin.git')], root);
    git(['init', '-q', '-b', 'main']);
    git(['add', '.']);
    git(['commit', '-q', '-m', 'start']);
    git(['remote', 'add', 'origin', join(root, 'origin.git')]);
    git(['push', '-q', '-u', 'origin', 'main']);
    git(['remote', 'set-head', 'origin', 'main']);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('starts a task from origin/main on <kind>/<name>, with no upstream', () => {
    expect(newTask('feature', 'x').out).toContain("'feature' is not a title type");
    expect(newTask('feat', 'Bad_Name').out).toContain('lower case words joined by dashes');
    const made = newTask('feat', 'alpha', '--no-install');
    expect(made.code).toBe(0);
    const dir = join(root, 'work', 'alpha');
    expect(git(['branch', '--show-current'], dir)).toBe('feat/alpha');
    expect(run('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], dir).code).not.toBe(0);
    expect(newTask('feat', 'alpha', '--no-install').out).toContain('already exists');
    env.HUB_WORK_DIR = 'relative';
    expect(newTask('feat', 'beta', '--no-install').out).toContain('absolute path');
    env.HUB_WORK_DIR = join(repo, 'inside');
    expect(newTask('feat', 'beta', '--no-install').out).toContain('inside the checkout');
  });

  it('ends a merged task, its worktree and its branch', () => {
    const { dir, head } = task('alpha');
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head }]);
    expect(endTask('--list').out).toMatch(/^end .*alpha\n.*#1 is merged/m);
    const r = endTask('alpha');
    expect(r.out).toContain('#1 is merged');
    expect(existsSync(dir)).toBe(false);
    expect(branchExists('feat/alpha')).toBe(false);
  });

  it('ends a task left at an older commit of its merged PR, read from refs/pull', () => {
    const { dir, head: older } = task('alpha');
    writeFileSync(join(dir, 'more.txt'), 'more');
    git(['add', '.'], dir);
    git(['commit', '-q', '-m', 'more'], dir);
    const merged = git(['rev-parse', 'HEAD'], dir);
    git(['push', '-q', 'origin', `${merged}:refs/pull/3/head`], dir);
    git(['reset', '-q', '--hard', older], dir);
    git(['reflog', 'expire', '--expire=now', '--all']);
    git(['gc', '-q', '--prune=now']);
    expect(run('git', ['cat-file', '-e', `${merged}^{commit}`]).code).not.toBe(0);
    prs([{ number: 3, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: merged }]);
    expect(endTask('alpha').out).toContain('#3 is merged');
  });

  it('keeps commits made after the merge, even when the folder is gone', () => {
    const { dir, head } = task('alpha');
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head }]);
    writeFileSync(join(dir, 'later.txt'), 'later');
    git(['add', '.'], dir);
    git(['commit', '-q', '-m', 'after the merge'], dir);
    expect(endTask('alpha').out).toContain("has commits it didn't have");

    rmSync(dir, { recursive: true, force: true });
    expect(endTask('--list').out).toMatch(/^keep .*alpha\n.*commits it didn't have/m);
    expect(endTask('alpha').code).not.toBe(0);
    expect(branchExists('feat/alpha')).toBe(true);
  });

  it('ends a merged task whose folder is already gone', () => {
    const { dir, head } = task('alpha');
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head }]);
    rmSync(dir, { recursive: true, force: true });
    expect(endTask('alpha').out).toContain('its folder already gone');
    expect(branchExists('feat/alpha')).toBe(false);
  });

  it('keeps uncommitted changes and ignored settings, but not build outputs nor its .scratch/', () => {
    const { dir, head } = task('alpha');
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head }]);
    writeFileSync(join(dir, 'alpha.txt'), 'changed');
    expect(endTask('alpha').out).toContain('uncommitted changes');
    git(['checkout', '-q', '--', 'alpha.txt'], dir);
    writeFileSync(join(dir, '.env'), 'X=1');
    expect(endTask('alpha').out).toContain('ignored files that would go with it: .env');
    rmSync(join(dir, '.env'));
    // What a task leaves behind as a matter of course: its notes and its builds, the desktop app's too.
    for (const folder of ['.scratch', 'node_modules', 'desktop/target', 'desktop/gen']) {
      mkdirSync(join(dir, folder), { recursive: true });
      writeFileSync(join(dir, folder, 'x'), '');
    }
    // Said as it goes: what was left there unmoved is lost.
    const ended = endTask('alpha');
    expect([ended.code, ended.out]).toEqual([
      0,
      expect.stringContaining('#1 is merged, its .scratch/ (1 file) going with it'),
    ]);
    expect(existsSync(dir)).toBe(false);
  });

  it('names a task by folder, branch or path, from anywhere, and refuses an ambiguous name', () => {
    const { head } = task('alpha');
    task('alpha2', 'fix/alpha');
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head }]);
    expect(endTask('alpha').out).toContain('names more than one task');
    expect(endTaskFrom(join(root, 'work'), './alpha/').out).toContain('#1 is merged');
    expect(endTask('fix/alpha').out).toContain('no pull request of this repository yet');
  });

  it('never takes another task along: one nested inside, or one whose folder is gone', () => {
    const { dir: outer, head } = task('outer');
    const inner = join(outer, 'tools', 'inner');
    git(['worktree', 'add', '-q', '-b', 'feat/inner', inner, 'main']);
    writeFileSync(join(inner, 'wip.txt'), 'work in progress');
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/outer', headRefOid: head }]);
    expect(endTask('outer', '--force').out).toContain('it holds another task');
    expect(existsSync(join(inner, 'wip.txt'))).toBe(true);

    const other = join(root, 'work', 'other');
    git(['worktree', 'add', '-q', '--detach', other, 'main']);
    rmSync(other, { recursive: true, force: true });
    const { head: beta } = task('beta');
    prs([{ number: 2, state: 'MERGED', headRefName: 'feat/beta', headRefOid: beta }]);
    expect(endTask('beta').code).toBe(0);
    expect(git(['worktree', 'list', '--porcelain'])).toContain(`worktree ${other}`);
  });

  it("trusts only this repository's own merged PRs", () => {
    const { head } = task('alpha');
    prs([{ number: 9, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head, isCrossRepository: true }]);
    expect(endTask('alpha').out).toContain('no pull request of this repository yet');
    prs([{ number: 2, state: 'OPEN', headRefName: 'feat/alpha', headRefOid: head }]);
    expect(endTask('alpha').out).toContain('#2 is open');
    prs([{ number: 2, state: 'CLOSED', headRefName: 'feat/alpha', headRefOid: head }]);
    expect(endTask('alpha').out).toContain('closed without a merge');
    expect(endTask('alpha', '--force').out).toContain('with --force');
    expect(branchExists('feat/alpha')).toBe(false);
  });

  it('never ends the main checkout, main, a detached or a locked worktree on its own', () => {
    expect(endTask(repo).out).toContain('that is the main checkout');
    expect(endTask('repo').out).toContain('that is the main checkout');

    git(['checkout', '-q', '-b', 'side']);
    const onMain = join(root, 'work', 'on-main');
    git(['worktree', 'add', '-q', onMain, 'main']);
    prs([{ number: 4, state: 'MERGED', headRefName: 'main', headRefOid: git(['rev-parse', 'main']) }]);
    expect(endTask(onMain, '--force').out).toContain('which is never ended');
    expect(existsSync(onMain)).toBe(true);

    const detached = join(root, 'work', 'detached');
    git(['worktree', 'add', '-q', '--detach', detached, 'main']);
    expect(endTask('--list').out).toMatch(/\(detached\), no branch \(detached\)/);

    const { dir, head } = task('alpha');
    git(['worktree', 'lock', '--reason', 'in use', dir]);
    prs([{ number: 1, state: 'MERGED', headRefName: 'feat/alpha', headRefOid: head }]);
    expect(endTask('alpha', '--force').out).toContain('locked: in use');
    expect(existsSync(dir)).toBe(true);
  });
});
