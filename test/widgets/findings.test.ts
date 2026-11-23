import { describe, expect, it } from 'vitest';
import { humanDecisions, verdictNote } from '../../src/widgets/findings.js';

const review = `## Review

**Verdict: ⚠️ needs a decision**

| Check | Result |
|---|---|
| CI | ✅ |

### Findings
- Fixed: a typo in the tooltip.
- For the human to decide: keep the Legacy default or turn it on
  for new users (proposed solutions: A / B)
* for the human to decide - whether to ship it before 1.0
- Fixed: the clippy warning.

### Screenshots
- For the human to decide: not a finding, outside the section
`;

describe('human decisions', () => {
  it('takes the "For the human to decide" bullets of the Findings section, wrapped lines joined', () => {
    expect(humanDecisions(review)).toEqual([
      'For the human to decide: keep the Legacy default or turn it on for new users (proposed solutions: A / B)',
      'for the human to decide - whether to ship it before 1.0',
    ]);
  });

  it('reads CRLF bodies and other heading levels', () => {
    expect(humanDecisions('## Review\r\n## Findings\r\n- For the human to decide: X\r\n')).toEqual([
      'For the human to decide: X',
    ]);
  });

  it('also takes the bullets addressed to a maintainer', () => {
    expect(humanDecisions('### Findings\n- Fixed: x\n- For a maintainer: approve the CI runs.\n')).toEqual([
      'For a maintainer: approve the CI runs.',
    ]);
  });

  it('reads the reason written after a warning or failing verdict', () => {
    expect(verdictNote('## Review\n\n**Verdict: ⚠️ needs a decision**: the runs wait for approval.')).toBe(
      'the runs wait for approval.',
    );
    expect(verdictNote('**Verdict: ⚠️ needs a decision** — ready once #4629 is merged')).toBe(
      'ready once #4629 is merged',
    );
    expect(verdictNote('**Verdict: ❌ blocked**')).toBeNull();
    expect(verdictNote('**Verdict: ✅ ready to merge**: all good')).toBeNull();
    expect(verdictNote(null)).toBeNull();
  });

  it('gives nothing without a Findings section or a body', () => {
    expect(humanDecisions('## Review\n- For the human to decide: X')).toEqual([]);
    expect(humanDecisions(null)).toEqual([]);
  });
});
