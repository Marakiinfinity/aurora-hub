// What a ⚠️ or ❌ review asks of a human (AGENTS.md section 11), for the
// Needs a decision widget: the reason written after the verdict, and the
// `### Findings` bullets addressed to a human. The template's wording is
// "For the human to decide"; reviews also write "For a maintainer".

const FINDINGS = /^#{2,4}\s+Findings\s*$/i;
const HEADING = /^#{1,4}\s/;
const BULLET = /^\s*[-*+]\s+/;
const DECIDE = /^(for the human to decide|for (a|the) maintainers?)\b/i;
const VERDICT = /Verdict ?: ?(⚠|❌)/i;

/** Each matching bullet with its wrapped continuation lines, bullet marker removed. */
export function humanDecisions(body: string | null | undefined): string[] {
  if (!body) return [];
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let inFindings = false;
  let current: string[] | null = null;
  const flush = () => {
    if (current) out.push(current.join(' ').replace(/\s+/g, ' ').trim());
    current = null;
  };
  for (const line of lines) {
    if (HEADING.test(line)) {
      flush();
      inFindings = FINDINGS.test(line.trim());
      continue;
    }
    if (!inFindings) continue;
    if (BULLET.test(line)) {
      flush();
      const text = line.replace(BULLET, '');
      if (DECIDE.test(text)) current = [text];
    } else if (current && line.trim()) {
      current.push(line.trim()); // a wrapped line of the same bullet (indented or not)
    } else {
      flush();
    }
  }
  flush();
  return out;
}

/**
 * The reason after a ⚠️ or ❌ verdict on its line, e.g. "**Verdict: ⚠️ needs
 * a decision**: ready once #4629 is merged" gives "ready once #4629 is merged".
 */
export function verdictNote(body: string | null | undefined): string | null {
  if (!body) return null;
  const line = body
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .find((l) => VERDICT.test(l));
  if (!line) return null;
  const at = line.search(VERDICT);
  // After the bold verdict when there is one, else after the verdict words.
  const close = line.indexOf('**', at);
  const rest = close >= 0 ? line.slice(close + 2) : '';
  const note = rest.replace(/^[\s:—–-]+/, '').trim();
  return note || null;
}
