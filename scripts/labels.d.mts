// Types of scripts/labels.mjs, for the tests.
export interface Label {
  name: string;
  color: string;
  description: string;
}
export function wantedLabels(): Label[];
export function missingLabels(existing: { name: string }[]): Label[];
