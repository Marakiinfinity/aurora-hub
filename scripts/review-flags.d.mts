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
export function formatReport(files: FileDiff[], flags?: Flag[]): string;
