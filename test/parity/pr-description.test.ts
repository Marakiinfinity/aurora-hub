// Parity: the same bodies through the port and through the real
// pr-description.ps1 (run by pwsh). Needs pwsh; CI always has it, so it
// never skips there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  descriptionProblems,
  findSection,
  prSections,
  TEST_SECTION,
  testSteps,
} from '../../src/domain/pr-description.js';
import { cases } from '../fixtures/pr-description/cases.js';

// The pr-description.ps1 the port follows. Bump with the port when the rules change.
export const PR_DESCRIPTION_COMMIT = '0ae10fe82ca861cbe62b021d78f88b069808978d';
const here = dirname(fileURLToPath(import.meta.url));

function hasPwsh(): boolean {
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function rulesScript(): Promise<string> {
  if (process.env.PR_DESCRIPTION_PS1) return process.env.PR_DESCRIPTION_PS1;
  const cached = join(here, '.cache', `pr-description-${PR_DESCRIPTION_COMMIT}.ps1`);
  if (!existsSync(cached)) {
    const url = `https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/${PR_DESCRIPTION_COMMIT}/scripts/tools/pr-description.ps1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetching pr-description.ps1: ${res.status}`);
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, await res.text());
  }
  return cached;
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the parity test in CI');

describe.skipIf(!pwsh)('parity with pr-description.ps1', () => {
  it('finds the same problems, word for word, in every body', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hub-parity-')), 'bodies.json');
    writeFileSync(file, JSON.stringify(cases.map((c) => ({ body: c.body, asked: c.asked ?? true }))));
    const out = execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        join(here, 'run-pr-description.ps1'),
        '-RulesScript',
        await rulesScript(),
        '-BodiesFile',
        file,
      ],
      { encoding: 'utf8' },
    );
    const ps = JSON.parse(out) as { problems: string[]; steps: { number: number; step: string; expect: string }[] }[];
    const port = cases.map((c) => {
      const sections = prSections(c.body);
      const key = findSection(sections, TEST_SECTION);
      return {
        problems: descriptionProblems(c.body, c.asked ?? true).map((p) => p.text),
        steps: testSteps(key === null ? '' : sections.get(key)),
      };
    });
    expect(port).toEqual(ps);
  }, 60_000);
});
