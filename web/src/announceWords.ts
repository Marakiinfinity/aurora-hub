// The words of what the page says aloud (./announce.ts), pure, for the tests
// (test/web/announce.test.ts).

/** What is said at once: the changes in their own words, then the rows that arrived, named or counted. */
export function wordsOf(said: string[], arrived: string[]): string {
  const words = [...said];
  if (arrived.length === 1) words.push(`New: ${arrived[0]}`);
  else if (arrived.length) words.push(`${arrived.length} new: ${arrived.join('; ')}`);
  return words.join('. ');
}

/**
 * The words to put in the region after `last`: the same ones get a no-break
 * space more, as a region whose text doesn't change is not read again.
 */
export function readAgain(last: string | null, words: string): string {
  return last === words ? `${words}\u00a0` : words;
}
