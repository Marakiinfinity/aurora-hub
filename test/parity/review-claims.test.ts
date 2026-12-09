// Parity: the same cases through the port and through the real
// review-claim.ps1 (run by pwsh). Needs pwsh; CI always has it, so it never
// skips there.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  claimedBy,
  claimItemOf,
  claimRefusal,
  claimStatus,
  earlierClaim,
  reReviewHold,
} from '../../src/domain/review-claims.js';
import { cases, NOW } from '../fixtures/review-claims/cases.js';

// The review-claim.ps1 the port follows, and the pr-slots.ps1 it reads. Bump with the port when the rules change.
export const REVIEW_CLAIM_COMMIT = '7c53d5178d7886848da56dd3a07a0cce6f6f1e84';
const here = dirname(fileURLToPath(import.meta.url));

function hasPwsh(): boolean {
  try {
    execFileSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/** review-claim.ps1, with the pr-slots.ps1 it dot-sources beside it, at the pinned commit. */
async function claimScript(): Promise<string> {
  if (process.env.REVIEW_CLAIM_PS1) return process.env.REVIEW_CLAIM_PS1;
  const dir = join(here, '.cache', `review-claim-${REVIEW_CLAIM_COMMIT}`);
  for (const name of ['review-claim.ps1', 'pr-slots.ps1']) {
    const file = join(dir, name);
    if (existsSync(file)) continue;
    const url = `https://raw.githubusercontent.com/Aurora-Viewer/Aurora-Viewer/${REVIEW_CLAIM_COMMIT}/scripts/tools/${name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`fetching ${name}: ${res.status}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, await res.text());
  }
  return join(dir, 'review-claim.ps1');
}

const pwsh = hasPwsh();
if (!pwsh && process.env.CI) throw new Error('pwsh is required for the parity test in CI');

/** What the port makes of a case, as the harness prints what the script makes of it. */
function port(c: (typeof cases)[number]) {
  const now = new Date(NOW);
  const item = claimItemOf(c.node);
  return {
    claims: item.claims,
    hold: reReviewHold(item, now),
    refusal: claimRefusal(item, c.me, now),
    claimed: claimedBy(item, c.me),
    earlier: earlierClaim(item, c.me),
    status: claimStatus(item, now),
  };
}

describe.skipIf(!pwsh)('parity with review-claim.ps1', () => {
  it('makes the same of every case', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'hub-parity-')), 'cases.json');
    writeFileSync(file, JSON.stringify(cases.map((c) => ({ node: c.node, me: c.me, now: NOW }))));
    const out = execFileSync(
      'pwsh',
      [
        '-NoProfile',
        '-File',
        join(here, 'run-review-claims.ps1'),
        '-ClaimScript',
        await claimScript(),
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
