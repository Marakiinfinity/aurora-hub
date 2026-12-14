// The pipeline's raw states (src/domain/pr-state.ts, src/domain/pipeline.ts: "stuck: CI FAIL",
// "decide: REVIEW WARN") in the Hub's words, for the rows a planner or a maintainer reads.
// The server keeps its labels (the API and the agents read them); the web app says them plainly.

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
  [/^QUEUE #(\d+) TESTS$/, (m) => `#${m[1]} in the merge queue, testing`],
  [/^QUEUE #(\d+) MERGING$/, (m) => `#${m[1]} in the merge queue, merging`],
  [/^QUEUE #(\d+)$/, (m) => `#${m[1]} in the merge queue`],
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
