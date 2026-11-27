// Parity: the same cases through the port and through the real pr-slots.ps1
// (run by pwsh). Needs pwsh; CI always has it, so it never skips there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { slotPlan } from '../../src/domain/pr-slots.js';
import { cases } from '../fixtures/pr-slots/cases.js';

// The pr-slots.ps1 the port follows. Bump with the port when the rules change.
export const PR_SLOTS_COMMIT = '3628e859815a24359763330d0f80b9f72ddb6953';
const here = dirname(fileURLToPath(import.meta.url));

function hasPwsh(): boolean {
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function slotsScript(): Promise<string> {
  if (process.env.PR_SLOTS_PS1) return process.env.PR_SLOTS_PS1;
  const cached = join(here, '.cache', `pr-slots-${PR_SLOTS_COMMIT}.ps1`);
  if (!existsSync(cached)) {
    const url = `https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/${PR_SLOTS_COMMIT}/scripts/tools/pr-slots.ps1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetching pr-slots.ps1: ${res.status}`);
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, await res.text());
  }
  return cached;
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the parity test in CI');

describe.skipIf(!pwsh)('parity with pr-slots.ps1', () => {
  it('plans the same for every case, in the same order', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hub-parity-')), 'cases.json');
    writeFileSync(file, JSON.stringify(cases.map((c) => ({ items: c.items, limit: c.limit, preferred: c.preferred }))));
    const out = execFileSync(
      'pwsh',
      ['-NoProfile', '-File', join(here, 'run-pr-slots.ps1'), '-SlotsScript', await slotsScript(), '-CasesFile', file],
      { encoding: 'utf8' },
    );
    expect(cases.map((c) => slotPlan(c.items, c.limit, c.preferred))).toEqual(JSON.parse(out));
  }, 60_000);
});
