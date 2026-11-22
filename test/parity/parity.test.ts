// Parity: the same fixtures through the port and through the real prs.ps1
// (run by pwsh). Needs pwsh; CI always has it, so it never skips there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fromGraphQl } from '../../src/domain/pr-input.js';
import { classify, orderPrs } from '../../src/domain/pr-state.js';
import { cases, orderingNodes } from '../fixtures/prs/cases.js';

// The prs.ps1 the port follows. Bump with the port when the rules change.
export const PRS_PS1_COMMIT = '84df8fc7c7fa80dd36b293fc372a2b0d215aae59';
const here = dirname(fileURLToPath(import.meta.url));

function hasPwsh(): boolean {
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function prsScript(): Promise<string> {
  if (process.env.PRS_PS1) return process.env.PRS_PS1;
  const cached = join(here, '.cache', `prs-${PRS_PS1_COMMIT}.ps1`);
  if (!existsSync(cached)) {
    const url = `https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/${PRS_PS1_COMMIT}/scripts/tools/prs.ps1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetching prs.ps1: ${res.status}`);
    mkdirSync(dirname(cached), { recursive: true });
    writeFileSync(cached, await res.text());
  }
  return cached;
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the parity test in CI');

describe.skipIf(!pwsh)('parity with prs.ps1', () => {
  it('decides the same for every fixture and orders the panel the same', async () => {
    const nodes = [...cases.map((c) => c.node), ...orderingNodes];
    const file = join(mkdtempSync(join(tmpdir(), 'hub-parity-')), 'nodes.json');
    writeFileSync(file, JSON.stringify(nodes));
    const out = execFileSync(
      'pwsh',
      ['-NoProfile', '-File', join(here, 'run-prs.ps1'), '-PrsScript', await prsScript(), '-NodesFile', file],
      { encoding: 'utf8' },
    );
    const ps = JSON.parse(out) as { rows: Record<string, unknown>[]; order: number[] };

    const port = nodes.map((n) => {
      const input = fromGraphQl(n);
      const s = classify(input);
      return {
        input,
        state: s,
        row: {
          number: s.number,
          ciState: s.ci.state,
          ciLabel: s.ci.label,
          ciSince: s.ci.since ? new Date(s.ci.since).toISOString().replace('.000Z', 'Z') : null,
          queueState: s.queue.state,
          queueLabel: s.queue.label,
          queuePosition: s.queue.position,
          reviewState: s.review.state,
          reviewLabel: s.review.label,
          waiting: s.waiting,
          status: s.status,
          hidden: s.hidden,
        },
      };
    });

    expect(port.map((p) => p.row)).toEqual(ps.rows);
    // Get-PanelRows ordered every node; compare the ordering fixture's subset.
    const ordering = port.slice(cases.length);
    const mine = new Set(ordering.map((p) => p.input.number));
    expect(orderPrs(ordering).map((p) => p.input.number)).toEqual(ps.order.filter((n) => mine.has(n)));
  }, 60_000);
});
