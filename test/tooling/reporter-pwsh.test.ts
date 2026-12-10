// The PowerShell the reporter's hook and service are started with
// (hub-reporter.ps1, Get-PwshPath): with Homebrew's, its launcher, never the
// program behind it, which can't find .NET alone. Needs pwsh, like the parity
// tests; CI always has it, so it never skips there.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
