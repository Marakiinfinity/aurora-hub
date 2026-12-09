// GraphQL documents, kept as .graphql files so scripts/record-github.sh can
// send the very same queries with `gh api graphql`.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { queriesFolder } from '../paths.js';

const read = (name: string) => readFileSync(join(queriesFolder, `${name}.graphql`), 'utf8');

export const PR_FIELDS = read('pr-fields');
const CLAIM_FIELDS = read('claim-fields');
export const OPEN_PRS = `${read('open-prs')}\n${PR_FIELDS}\n${CLAIM_FIELDS}`;
export const MERGED_PRS = `${read('merged-prs')}\n${PR_FIELDS}`;
export const MERGED_HISTORY = read('merged-history');
export const RELEASE_HISTORY = read('release-history');
export const ISSUE_FIELDS = read('issue-fields');
export const OPEN_ISSUES = `${read('open-issues')}\n${ISSUE_FIELDS}`;
const HEAD_FIELDS = read('head-fields');
export const REPO_STATE = `${read('repo-state')}\n${HEAD_FIELDS}`;
export const CRASH_ISSUES = `${read('crash-issues')}\n${read('crash-fields')}`;
const QA_FIELDS = read('qa-fields');
export const QA_ISSUES = `${read('qa-issues')}\n${ISSUE_FIELDS}\n${QA_FIELDS}`;
export const MAIN_HEAD = `${read('main-head')}\n${HEAD_FIELDS}`;

/**
 * Issues by node id: a board change names the item's issue by its node id,
 * and so does a comment on a QA's issue.
 */
export const ISSUES_BY_NODE = `query IssuesByNode($ids: [ID!]!) {
  rateLimit { cost remaining }
  nodes(ids: $ids) {
    ... on Issue { ...IssueFields ...QaFields repository { databaseId } }
  }
}
${ISSUE_FIELDS}
${QA_FIELDS}`;

/** Several PRs by number in one request, as aliases p<number>. */
export function prsByNumber(numbers: number[]): string {
  const fields = numbers
    .map((n) => `p${n}: pullRequest(number: ${Math.trunc(n)}) { ...PrFields ...ClaimFields }`)
    .join('\n    ');
  return `query PrsByNumber($owner: String!, $name: String!) {
  rateLimit { cost remaining }
  repository(owner: $owner, name: $name) {
    ${fields}
  }
}
${PR_FIELDS}
${CLAIM_FIELDS}`;
}

/** The operation name of a document: replay files are keyed by it. */
export function operationName(query: string): string {
  return /^\s*(?:#.*\n\s*)*query\s+(\w+)/m.exec(query)?.[1] ?? 'anonymous';
}
