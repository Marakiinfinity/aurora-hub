// The issues a PR's description names on a `Refs #<n>` line. The Viewer's
// template asks for one issue line per issue: `Closes #<n>` when the PR
// resolves it, `Refs #<n>` when a part or a validation stays pending. GitHub
// links only the first kind (closingIssuesReferences), so without this a PR
// that refers to an issue is nowhere to be seen from it: the Hub links both.
//
// Only the references right after the keyword count (`Refs #1, #2 and #3`),
// not the issues the rest of the line mentions (`Refs #5 (follows #4)`).
// The migration that added refs_issues backfills them with a simpler SQL
// pattern (the first `#<n>` of each line); the reconcile, every 10 minutes,
// reads every open PR again with this one.

import { removeComments } from './pr-description.js';

const LINE = /^[ \t]*refs?[ \t]*:?[ \t]+(.+)$/gim;
// One reference at the start of the text: #n, owner/name#n or an issue's URL. At most nine
// digits: issue numbers are Postgres integers, and a longer one is no issue.
const REF =
  /^(?:#(\d{1,9})|([\w.-]+\/[\w.-]+)#(\d{1,9})|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d{1,9}))(?![\w/])/i;
// `, ` `&` `and`, and the list's last `, and`.
const SEPARATOR = /^[ \t]*(?:,[ \t]*(?:and\b)?|&|\band\b)[ \t]*/i;
const REPO_OF_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/\d+/i;

/**
 * The issue numbers a `Refs` line of `body` names, in order, without
 * repeats. `prUrl` tells its repository: a reference to another one is not
 * an issue of this repository (without a URL, only `#n` counts).
 */
export function refsIssues(body: string | null | undefined, prUrl?: string | null): number[] {
  const repo = prUrl ? REPO_OF_URL.exec(prUrl)?.[1]?.toLowerCase() : undefined;
  const out: number[] = [];
  for (const line of removeComments(body).matchAll(LINE)) {
    let rest = line[1] ?? '';
    for (;;) {
      const m = REF.exec(rest);
      if (!m) break;
      const other = m[2] ?? m[4];
      const n = Number(m[1] ?? m[3] ?? m[5]);
      if ((!other || other.toLowerCase() === repo) && !out.includes(n)) out.push(n);
      rest = rest.slice(m[0].length);
      const sep = SEPARATOR.exec(rest);
      if (!sep) break;
      rest = rest.slice(sep[0].length);
    }
  }
  return out;
}

/** The issues a PR is for: those it closes, then those it refers to. */
export function linkedIssues(p: { closesIssues?: readonly number[]; refsIssues?: readonly number[] }): number[] {
  const out = [...(p.closesIssues ?? [])];
  for (const n of p.refsIssues ?? []) if (!out.includes(n)) out.push(n);
  return out;
}
