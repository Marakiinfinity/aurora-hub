// A change that didn't go through says so where it was asked (docs/design.md):
// under the idea, the release or the form whose button was pressed, not at
// the top of a long page. The page keeps what failed and where; each place
// that writes shows its own line.

import { createContext, useContext } from 'react';

/** What failed, and where: a key the page and the place agree on (`idea-4`, `propose`, a release's tag). */
export type Failed = { at: string; text: string } | null;

export const FailedAt = createContext<Failed>(null);

/** The failed change of this place, if the last one was. */
export function FailedLine({ at }: { at: string }) {
  const failed = useContext(FailedAt);
  return failed?.at === at ? (
    <p className="hint tone-danger failed-line" role="alert">
      That didn't go through: {failed.text}
    </p>
  ) : null;
}
