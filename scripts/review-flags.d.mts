// Types of scripts/review-flags.mjs, for the tests.
export interface AddedLine {
  line: number;
  text: string;
}
export interface FileDiff {
  path: string;
  oldPath: string;
  status: 'added' | 'deleted' | 'renamed' | 'modified';
  binary: boolean;
  /** The new mode when the diff gives one (`100755`). */
  mode: string | null;
  /** The `diff --git` line couldn't be read: `path` holds it as it is. */
  unparsed: boolean;
  added: AddedLine[];
  removed: number;
}
export interface Flag {
  id: string;
  level: 'stop' | 'look' | 'note';
  title: string;
  /** `file` or `file:line`. */
  where: string[];
}
export function parseDiff(text: string): FileDiff[];
export function reviewFlags(files: FileDiff[]): Flag[];
/** Text with its control and bidi characters shown as `\u{1b}`. */
export function visible(text: string): string;
/** Text as a Markdown code span it can't close, its invisible characters shown. */
export function code(text: string): string;
export function formatReport(files: FileDiff[], flags?: Flag[]): string;
