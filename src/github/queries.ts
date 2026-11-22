// GraphQL documents, kept as .graphql files so scripts/record-github.sh can
// send the very same queries with `gh api graphql`.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), 'queries');
const read = (name: string) => readFileSync(join(dir, `${name}.graphql`), 'utf8');

export const PR_FIELDS = read('pr-fields');
export const OPEN_PRS = `${read('open-prs')}\n${PR_FIELDS}`;
export const MERGED_PRS = `${read('merged-prs')}\n${PR_FIELDS}`;
export const OPEN_ISSUES = read('open-issues');

/** Several PRs by number in one request, as aliases p<number>. */
export function prsByNumber(numbers: number[]): string {
  const fields = numbers.map((n) => `p${n}: pullRequest(number: ${Math.trunc(n)}) { ...PrFields }`).join('\n    ');
  return `query PrsByNumber($owner: String!, $name: String!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}
${PR_FIELDS}`;
}

/** The operation name of a document: replay files are keyed by it. */
export function operationName(query: string): string {
  return /^\s*(?:#.*\n\s*)*query\s+(\w+)/m.exec(query)?.[1] ?? 'anonymous';
}
