// Parity: the same cases through the port and through the real
// review-queue.ps1 (run by pwsh). Needs pwsh; CI always has it, so it never
// skips there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { orderedQueue, pendingReviews, queueItemOf, reviewQueue } from '../../src/domain/review-queue.js';
import { cases, NOW } from '../fixtures/review-queue/cases.js';

// The review-queue.ps1 the port follows, with the review-claim.ps1 and pr-slots.ps1 it reads. Bump with the port.
export const REVIEW_QUEUE_COMMIT = 'e1be94cdfe937c0b42c9f46e0b8f62a987ac77ec';
const here = dirname(fileURLToPath(import.meta.url));

function hasPwsh(): boolean {
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

async function queueScript(): Promise<string> {
  if (process.env.REVIEW_QUEUE_PS1) return process.env.REVIEW_QUEUE_PS1;
  const dir = join(here, '.cache', `review-queue-${REVIEW_QUEUE_COMMIT}`);
  for (const name of ['review-queue.ps1', 'review-claim.ps1', 'pr-slots.ps1']) {
    const file = join(dir, name);
    if (existsSync(file)) continue;
    const url = `https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/${REVIEW_QUEUE_COMMIT}/scripts/tools/${name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetching ${name}: ${res.status}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, await res.text());
  }
  return join(dir, 'review-queue.ps1');
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the parity test in CI');

/** What the port makes of a case, as the harness prints what the script makes of it. */
function port(c: (typeof cases)[number]) {
  const issues = new Map(Object.entries(c.issues ?? {}).map(([n, i]) => [Number(n), i]));
  const entries = reviewQueue(
    c.nodes.map((n) => queueItemOf(n, issues)),
    c.me,
    new Date(NOW),
  );
  const pend = pendingReviews(entries, c.me);
  return {
    entries: entries.map(({ title: _t, url: _u, author: _a, ...e }) => e),
    order: orderedQueue(entries).map((e) => e.number),
    merge: pend.merge.map((e) => e.number),
    decision: pend.decision.map((e) => e.number),
  };
}

describe.skipIf(!pwsh)('parity with review-queue.ps1', () => {
  it('makes the same of every case', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hub-parity-')), 'cases.json');
    writeFileSync(
      file,
      JSON.stringify(cases.map((c) => ({ nodes: c.nodes, me: c.me, issues: c.issues ?? {}, now: NOW }))),
    );
    const out = execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        join(here, 'run-review-queue.ps1'),
        '-QueueScript',
        await queueScript(),
        '-CasesFile',
        file,
      ],
      { encoding: 'utf8' },
    );
    const theirs = JSON.parse(out) as unknown[];
    for (const [i, c] of cases.entries())
      expect({ case: c.name, ...port(c) }).toEqual({ case: c.name, ...(theirs[i] as object) });
  }, 60_000);
});
