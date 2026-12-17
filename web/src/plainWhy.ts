// The pipeline's raw states (src/domain/pr-state.ts, src/domain/pipeline.ts: "stuck: CI FAIL",
// "decide: REVIEW WARN") in the Hub's words, for the rows a planner or a maintainer reads.
// The server keeps its labels (the API and the agents read them); the web app says them plainly.

/** 1st, 2nd, 3rd, 4th… 11th, 12th, 13th, 21st. */
function ordinal(n: string): string {
  const v = Number(n);
  const teen = v % 100 >= 11 && v % 100 <= 13;
  const end = teen ? 'th' : (({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[v % 10] ?? 'th');
  return `${v}${end}`;
}

const WORDS: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^CI FAIL(?: (.+))?$/, (m) => (m[1] ? `Red CI on ${m[1]}` : 'Red CI')],
  [/^CI RUN$|^CI running$/, () => 'CI running'],
  [/^CHANGES ASKED$/, () => 'Changes asked'],
  [/^REVIEW PENDING$/, () => 'No review'],
  [/^REVIEW WARN$/, () => 'A review that needs a decision'],
  [/^REVIEW FAIL$/, () => 'A review that found blockers'],
  [/^REVIEW OK$/, () => 'Approved'],
  [/^REVIEWED$/, () => 'Reviewed'],
  [/^DRAFT$/, () => 'Draft'],
  [/^QUEUE BLOCKED$/, () => 'Blocked in the merge queue'],
  // A place, said as one ("2nd"): "#2" would read as PR #2 on a row that names its own number.
  [/^QUEUE #(\d+) TESTS$/, (m) => `${ordinal(m[1])} in the merge queue, testing`],
  [/^QUEUE #(\d+) MERGING$/, (m) => `${ordinal(m[1])} in the merge queue, merging`],
  [/^QUEUE #(\d+)$/, (m) => `${ordinal(m[1])} in the merge queue`],
  [/^AUTO-MERGE$/, () => 'Set to merge on its own'],
];

/** One raw state in words; a word it doesn't know stays as it is. */
function plain(state: string): string {
  for (const [re, say] of WORDS) {
    const m = re.exec(state);
    if (m) return say(m);
  }
  return state;
}

/**
 * A planner's or a maintainer's reason in words: "stuck: CI FAIL" waiting 23 days is
 * "Red CI for 23 days"; "decide: REVIEW WARN" is "A review that needs a decision".
 */
export function plainWhy(why: string, days?: number | null): string {
  const stuck = /^stuck: (.+)$/.exec(why);
  if (stuck) {
    const words = plain(stuck[1] as string);
    return days && days > 0 ? `${words} for ${days} day${days === 1 ? '' : 's'}` : words;
  }
  const decide = /^decide: (.+)$/.exec(why);
  if (decide) return plain(decide[1] as string);
  return plain(why);
}
