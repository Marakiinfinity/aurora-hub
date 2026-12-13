// The PowerShell the reporter's hook and service are started with
// (hub-reporter.ps1, Get-PwshPath): with Homebrew's, its launcher, never the
// program behind it, which can't find .NET alone. Needs pwsh, like the parity
// tests; CI always has it, so it never skips there.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, '../../web/public/reporter/hub-reporter.ps1');

function run(command: string): string {
  return execFileSync('pwsh', ['-NoProfile', '-Command', command], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

function hasPwsh(): boolean {
  try {
    run('1');
    return true;
  } catch {
    return false;
  }
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the reporter test in CI');

const quoted = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** Runs a command with the script's functions defined, and nothing else of it run. */
function withFunctions(names: string[], command: string): string {
  const load = `
    $ast = [System.Management.Automation.Language.Parser]::ParseFile(${quoted(SCRIPT)}, [ref]$null, [ref]$null)
    foreach ($name in ${names.map(quoted).join(', ')}) {
      $found = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name }, $true)
      Invoke-Expression $found.Extent.Text
    }`;
  return run(`$ErrorActionPreference = 'Stop'\n${load}\n${command}`);
}

const pwshPath = (running: string) => withFunctions(['Get-PwshPath'], `Get-PwshPath ${quoted(running)}`);

/** A Homebrew folder with a PowerShell running from it, and its launcher unless left out. */
function homebrew(formula: string, { launcher = true } = {}) {
  const prefix = mkdtempSync(join(tmpdir(), 'hub-brew-'));
  const path = join(prefix, 'opt', formula, 'bin/pwsh');
  if (launcher) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
  }
  return { running: join(prefix, 'Cellar', formula, '7.7.0/libexec/pwsh'), launcher: path };
}

describe.skipIf(!pwsh)('the PowerShell the reporter starts with', { timeout: 60_000 }, () => {
  it("is Homebrew's launcher, at a path with no version", () => {
    const brew = homebrew('powershell');
    expect(pwshPath(brew.running)).toBe(brew.launcher);
  });

  it('is the one of the same formula', () => {
    const brew = homebrew('powershell@7.4');
    expect(pwshPath(brew.running)).toBe(brew.launcher);
  });

  it('is the running one when Homebrew has no launcher', () => {
    const brew = homebrew('powershell', { launcher: false });
    expect(pwshPath(brew.running)).toBe(brew.running);
  });

  it.each(['/usr/local/microsoft/powershell/7/pwsh', '/opt/microsoft/powershell/7/pwsh', '/snap/powershell/1/pwsh'])(
    'is the running one anywhere else: %s',
    (path) => {
      expect(pwshPath(path)).toBe(path);
    },
  );

  it("is in the hook's command", () => {
    const command = withFunctions(
      ['Get-HookCommand'],
      `function Get-PwshPath { '/a/launcher' }
       $OnWindows = $false; $Installed = '/a/hub-reporter.ps1'
       Get-HookCommand`,
    );
    expect(command).toBe('"/a/launcher" -NoProfile -File "/a/hub-reporter.ps1" -Hook');
  });

  it("is never the running program's path taken as it is", () => {
    const uses = readFileSync(SCRIPT, 'utf8').split('(Get-Process -Id $PID).Path').length - 1;
    expect(uses).toBe(1);
  });
});

function hasGit(): boolean {
  try {
    execFileSync('git', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function git(dir: string, ...args: string[]) {
  execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
}

/** A checkout with an identity, its first commit holding `files`. */
function checkout(dir: string, files: Record<string, string>) {
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'dev@example.org');
  git(dir, 'config', 'user.name', 'Dev');
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'Start');
}

/** What a function returns, as JSON: `null` for $null, an empty list kept as []. */
const json = (call: string) =>
  `$r = ${call}; if ($null -eq $r) { 'null' } else { ConvertTo-Json -InputObject $r -Compress -Depth 5 }`;

const GIT_FUNCTIONS = ['Invoke-Git', 'Invoke-GitZ', 'Limit-Text', 'Get-Upstream', 'Get-RulesBehind', 'Get-ChangedPaths'];

// The desktop app's tests of the same reading (desktop/src/git.rs): the script sends what the app sends.
describe.skipIf(!pwsh || !hasGit())('what the reporter reads from git', { timeout: 60_000 }, () => {
  it('tells unpushed work and the agent rules main changed', () => {
    const root = mkdtempSync(join(tmpdir(), 'hub-git-'));
    const remote = join(root, 'remote.git');
    const repo = join(root, 'aurora');
    git(root, 'init', '-q', '--bare', remote);
    checkout(repo, { 'AGENTS.md': 'v1' });
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', '-u', 'origin', 'main');
    const wt = join(root, 'work', 'chat-fix');
    git(repo, 'worktree', 'add', '-q', '-b', 'fix/chat', wt);
    git(wt, 'push', '-q', '-u', 'origin', 'HEAD');
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'One');
    git(wt, 'commit', '-q', '--allow-empty', '-m', 'Two');
    const upstream = (dir: string, branch: string) =>
      JSON.parse(withFunctions(GIT_FUNCTIONS, json(`Get-Upstream ${quoted(dir)} ${quoted(branch)} 'origin/main'`)));
    expect(upstream(wt, 'fix/chat')).toEqual({ state: 'set', unpushed: 2 });

    // Made from origin/main as new-task.ps1 does: following main is no remote branch of its own.
    git(repo, 'fetch', '-q', 'origin');
    const fresh = join(root, 'work', 'fresh');
    git(repo, 'worktree', 'add', '-q', '--track', '-b', 'feat/fresh', fresh, 'origin/main');
    git(fresh, 'commit', '-q', '--allow-empty', '-m', 'Local only');
    expect(upstream(fresh, 'feat/fresh')).toEqual({ state: 'none', unpushed: 1 });
    // Pushed without -u: still following main, but nothing is on this PC alone.
    git(fresh, 'push', '-q', 'origin', 'HEAD:feat/fresh');
    git(repo, 'fetch', '-q', 'origin');
    expect(upstream(fresh, 'feat/fresh')).toEqual({ state: 'none', unpushed: 0 });

    // main's rules change after the task left it, as does a file that isn't one.
    writeFileSync(join(repo, 'AGENTS.md'), 'v2');
    mkdirSync(join(repo, '.claude/hooks'), { recursive: true });
    writeFileSync(join(repo, '.claude/hooks/rules.sh'), 'x');
    writeFileSync(join(repo, 'README.md'), 'x');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'New rules');
    const rules = (dir: string, base: string) =>
      JSON.parse(withFunctions(GIT_FUNCTIONS, json(`Get-RulesBehind ${quoted(dir)} ${quoted(base)}`)));
    expect(rules(wt, 'main')).toEqual(['.claude/hooks/rules.sh', 'AGENTS.md']);
    // The task's own change to a rule file is not main's.
    expect(rules(repo, 'main')).toEqual([]);
    expect(rules(wt, 'no-such-branch')).toBeNull();

    // Its remote branch deleted, as after a merge: gone, its commits not counted.
    git(repo, 'push', '-q', 'origin', '--delete', 'fix/chat');
    git(repo, 'fetch', '-q', '--prune');
    expect(upstream(wt, 'fix/chat')).toEqual({ state: 'gone', unpushed: null });
  });

  it('names the files a task changes that main has', () => {
    const root = mkdtempSync(join(tmpdir(), 'hub-git-'));
    const repo = join(root, 'aurora');
    const files = ['src/hud.rs', 'src/ui.rs', 'src/net.rs', 'src/old.rs', 'src/staged.rs', ':!odd', 'README.md'];
    checkout(repo, Object.fromEntries(files.map((f) => [f, 'a'])));
    const wt = join(root, 'work', 'hud');
    git(repo, 'worktree', 'add', '-q', '-b', 'fix/hud', wt);
    // Committed: one changed, one new, one renamed; uncommitted: one changed, one staged,
    // one deleted, one new, and one whose name looks like pathspec magic.
    writeFileSync(join(wt, 'src/hud.rs'), 'b');
    writeFileSync(join(wt, 'src/new.rs'), 'b');
    git(wt, 'mv', 'src/old.rs', 'src/renamed.rs');
    git(wt, 'add', '-A');
    git(wt, 'commit', '-q', '-m', 'Scale');
    writeFileSync(join(wt, 'src/ui.rs'), 'b');
    writeFileSync(join(wt, 'src/staged.rs'), 'b');
    git(wt, 'add', 'src/staged.rs');
    writeFileSync(join(wt, ':!odd'), 'b');
    rmSync(join(wt, 'README.md'));
    writeFileSync(join(wt, 'scratch.txt'), 'b');
    // main moves on: its own changes are not the task's.
    writeFileSync(join(repo, 'src/net.rs'), 'b');
    git(repo, 'commit', '-q', '-am', 'Net');

    const paths = (base: string) =>
      JSON.parse(withFunctions(GIT_FUNCTIONS, json(`Get-ChangedPaths ${quoted(wt)} ${quoted(base)}`)));
    expect(paths('main')).toEqual([':!odd', 'README.md', 'src/hud.rs', 'src/old.rs', 'src/staged.rs', 'src/ui.rs']);
    expect(paths('no-such-branch')).toBeNull();
  });

  it('sends them with each task, and the main checkout its rules behind', () => {
    const root = mkdtempSync(join(tmpdir(), 'hub-git-'));
    const repo = join(root, 'aurora');
    checkout(repo, { 'src/hud.rs': 'a' });
    git(repo, 'remote', 'add', 'origin', 'https://github.com/Aurora-Viewer/Aurora-Viewer.git');
    const wt = join(root, 'work', 'hud');
    git(repo, 'worktree', 'add', '-q', '-b', 'fix/hud', wt);
    writeFileSync(join(wt, 'src/hud.rs'), 'b');
    const config = JSON.stringify({ machine: 'desk', repo, base: 'main', githubRepo: 'Aurora-Viewer/Aurora-Viewer' });
    const report = JSON.parse(
      withFunctions(
        [
          ...GIT_FUNCTIONS,
          'Write-Log',
          'ConvertTo-Iso',
          'ConvertTo-Utc',
          'Get-Worktrees',
          'Get-TaskInfo',
          'Get-Sessions',
          'Test-Checkout',
          'Get-Report',
        ],
        `$Version = '10'; $MaxTasks = 100; $MaxSessions = 20; $SessionHideHours = 12; $MaxReportPaths = 3000
         $AgentDir = ${quoted(join(root, 'agent'))}; $SessionDir = ${quoted(join(root, 'sessions'))}; $LogFile = ${quoted(join(root, 'log'))}
         function Get-ExpectedRepo { 'Aurora-Viewer/Aurora-Viewer' }
         function Get-HookState { 'on' }
         Get-Report (${quoted(config)} | ConvertFrom-Json) | ConvertTo-Json -Depth 6 -Compress`,
      ),
    );
    expect(report.version).toBe('10');
    expect(report.rulesBehind).toEqual([]);
    expect(report.tasks[0]).toMatchObject({
      name: 'hud',
      upstream: 'none',
      unpushed: 1,
      rulesBehind: [],
      paths: ['src/hud.rs'],
    });
  });
});
