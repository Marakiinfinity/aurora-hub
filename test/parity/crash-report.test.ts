// Parity: the same bodies through the port and through the real
// crash-triage.ps1 (run by pwsh). Needs pwsh; CI always has it, so it never
// skips there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { osFamily, readCrashReport, triageSignature } from '../../src/domain/crash-report.js';
import { cases } from '../fixtures/crash-reports/cases.js';

// The crash-triage.ps1 the port follows. Bump with the port when the rules change.
export const CRASH_TRIAGE_COMMIT = 'fbfb5952325343e4b2510f10e06ff43ae790838d';
const here = dirname(fileURLToPath(import.meta.url));

function hasPwsh(): boolean {
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function triageScript(): Promise<string> {
  if (process.env.CRASH_TRIAGE_PS1) return process.env.CRASH_TRIAGE_PS1;
  const cached = join(here, '.cache', `crash-triage-${CRASH_TRIAGE_COMMIT}.ps1`);
  if (!existsSync(cached)) {
    const url = `https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/${CRASH_TRIAGE_COMMIT}/scripts/tools/crash-triage.ps1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetching crash-triage.ps1: ${res.status}`);
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, await res.text());
  }
  return cached;
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the parity test in CI');

describe.skipIf(!pwsh)('parity with crash-triage.ps1', () => {
  it('reads the same rows, system family and signature in every body', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hub-parity-')), 'bodies.json');
    writeFileSync(file, JSON.stringify(cases.map((c) => ({ body: c.body }))));
    const out = execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        join(here, 'run-crash-report.ps1'),
        '-TriageScript',
        await triageScript(),
        '-BodiesFile',
        file,
      ],
      { encoding: 'utf8' },
    );
    const ps = JSON.parse(out);
    const port = cases.map((c) => {
      const report = readCrashReport(c.body);
      return { report, os: report ? osFamily(report.system) : null, signature: triageSignature(c.body) };
    });
    expect(port).toEqual(ps);
  }, 60_000);
});
