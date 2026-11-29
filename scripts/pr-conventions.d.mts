// Types of scripts/pr-conventions.mjs, for the tests.
export interface Kind {
  label: string;
  about: string;
}
export const TYPES: Record<string, Kind>;
export const AREAS: Record<string, Kind>;
export const BREAKING: Kind;
export const MANAGED_LABELS: string[];
export function checkPr(pr: { title: string; body: string | null; author: string | null }): {
  errors: string[];
  /** null: the title gives no labels to trust; leave the PR's as they are. */
  labels: string[] | null;
};
export function cliArgs(argv: string[]): { title: string; bodyFile: string; author: string | null } | null;
