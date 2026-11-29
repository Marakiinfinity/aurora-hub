// The shared filter (the "lens"): one query, in the search box's language
// (./search-query.ts), that narrows the PRs every view shows: the
// dashboard's cards and Pull requests. `author:circuskid label:render
// -is:draft fog` keeps that person's render PRs that aren't drafts and say
// "fog".
//
// A PR row has its number, title, author, labels and draft flag, so those are
// what the lens reads: `author:`, `label:`, `is:draft` and `is:open` (every
// PR on a card is open), and words against the title or `#number`. Other
// filters (`status:`, `milestone:`…) are about issues: ignored here, and the
// page says so.

import { parseSearch, type SearchFilter, type SearchQuery } from './search-query.js';

export interface LensPr {
  number: number;
  title: string;
  author: string | null;
  labels: string[];
  draft: boolean;
}

export const lensUses = (f: SearchFilter) =>
  f.key === 'author' || f.key === 'label' || (f.key === 'is' && (f.value === 'draft' || f.value === 'open'));

export function parseLens(text: string, me: string | null): SearchQuery {
  return parseSearch(text, me);
}

/** Whether the lens narrows anything. */
export const lensActive = (q: SearchQuery) => q.words.length > 0 || q.filters.some(lensUses);

/** Whether a PR passes the lens: every word and every filter it reads. */
export function lensMatches(pr: LensPr, q: SearchQuery): boolean {
  const hay = `#${pr.number} ${pr.title}`.toLowerCase();
  for (const w of q.words) {
    // A number is that PR's: `#46` doesn't keep #460.
    const n = /^#?(\d+)$/.exec(w);
    if (n ? pr.number !== Number(n[1]) : !hay.includes(w)) return false;
  }
  for (const f of q.filters) {
    if (!lensUses(f)) continue;
    const hit =
      f.key === 'author'
        ? pr.author?.toLowerCase() === f.value
        : f.key === 'label'
          ? pr.labels.some((l) => l.toLowerCase() === f.value)
          : f.value === 'draft'
            ? pr.draft
            : true; // is:open: every PR a card shows is open.
    if (hit === f.not) return false;
  }
  return true;
}
