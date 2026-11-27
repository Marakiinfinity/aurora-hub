// The search box's language: free words plus qualifiers, as on GitHub.
//
//   pr:fog author:me label:render -is:draft milestone:"1.0 Release"
//
// Everything combines with AND. `-` before a qualifier excludes. A value with
// spaces goes in quotes. An unknown `key:value` is an ordinary word, so a
// pasted `fix(ui):` or a URL still searches as text.

export type SearchKind = 'pr' | 'issue' | 'milestone' | 'task';
export const ALL_KINDS: SearchKind[] = ['pr', 'issue', 'milestone', 'task'];

/** Qualifiers with a value to match. The web app's search box reads these too. */
export const FILTER_KEYS = [
  'author',
  'assignee',
  'label',
  'status',
  'type',
  'priority',
  'milestone',
  'branch',
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

/**
 * `is:` states; `is:pr`, `is:issue`, `is:milestone` and `is:task` pick kinds
 * instead. As on GitHub, a closed PR is any PR not open, merged ones too.
 */
export const IS_STATES = ['open', 'closed', 'merged', 'draft'] as const;
export type IsState = (typeof IS_STATES)[number];

export interface SearchFilter {
  /** `kind` comes from `pr:`, `issue:` or `is:<kind>`: it narrows `kinds`, not the rows. */
  key: FilterKey | 'is' | 'kind';
  /** Lower case; `me` (or `@me`) is the signed-in person's login. */
  value: string;
  not: boolean;
  /** As typed, and where it starts in the query: the page takes it out again there. */
  raw: string;
  at: number;
}

export interface SearchQuery {
  /** Free words, lower case: each must match somewhere. */
  words: string[];
  filters: SearchFilter[];
  /** The kinds asked for, or every kind. */
  kinds: SearchKind[];
}

/** Words and qualifiers at most: enough for any real query, bounded for the database. */
const MAX_TOKENS = 12;

// key:value, key:"a value", "a phrase", or a word.
const TOKEN = /(-?)([a-z]+):(?:"([^"]*)"?|(\S*))|"([^"]*)"?|(\S+)/gi;

/** A lone `#` or `-` would match nearly everything. */
const meaningful = (w: string) => w.replace(/^[-#]+/, '') !== '';

const isFilterKey = (k: string): k is FilterKey => (FILTER_KEYS as readonly string[]).includes(k);
const isState = (v: string): v is IsState => (IS_STATES as readonly string[]).includes(v);
const isKind = (v: string): v is SearchKind => (ALL_KINDS as readonly string[]).includes(v);

export function parseSearch(q: unknown, me: string | null): SearchQuery {
  const words: string[] = [];
  const filters: SearchFilter[] = [];
  if (typeof q !== 'string') return { words, filters, kinds: ALL_KINDS };
  let n = 0;
  for (const m of q.slice(0, 500).matchAll(TOKEN)) {
    if (++n > MAX_TOKENS) break;
    const [raw, dash, rawKey, quoted, bare, phrase, word] = m;
    const at = m.index;
    if (rawKey === undefined) {
      const w = (phrase ?? word ?? '').trim().toLowerCase();
      if (meaningful(w)) words.push(w);
      continue;
    }
    const key = rawKey.toLowerCase();
    const value = (quoted ?? bare ?? '').trim().toLowerCase();
    const not = dash === '-';
    if (key === 'pr' || key === 'issue') {
      // `pr:fog`: PRs, and the word. `-pr:fog` only leaves PRs out: a word
      // required of everything else would be a surprise.
      filters.push({ key: 'kind', value: key, not, raw, at });
      if (value && !not && meaningful(value)) words.push(value);
    } else if (key === 'is' && isKind(value)) filters.push({ key: 'kind', value, not, raw, at });
    else if (key === 'is' && isState(value)) filters.push({ key: 'is', value, not, raw, at });
    else if (isFilterKey(key) && value) {
      const person = key === 'author' || key === 'assignee';
      const v = person ? value.replace(/^@/, '') : value;
      filters.push({ key, value: person && v === 'me' && me ? me.toLowerCase() : v, not, raw, at });
    }
    // Unknown, or no value yet: ordinary text.
    else words.push(raw.toLowerCase());
  }
  const kindFilters = filters.filter((f) => f.key === 'kind');
  const asked = kindFilters.filter((f) => !f.not).map((f) => f.value);
  const left = kindFilters.filter((f) => f.not).map((f) => f.value);
  const kinds = ALL_KINDS.filter((k) => (!asked.length || asked.includes(k)) && !left.includes(k));
  return { words, filters, kinds };
}

/** Whether a query asks for anything: a word or a qualifier. */
export const searchesSomething = (s: SearchQuery) => s.words.length > 0 || s.filters.length > 0;
