// Combined CI state of a commit from its contexts, as GitHub's
// statusCheckRollup reports it. Used between GraphQL refreshes, which bring
// GitHub's own value (it also knows required checks not reported yet).

import type { StoredContext } from '../db/schema.js';

const FAILING_RUN = ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'];
const PASSING_RUN = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];

export function rollupState(contexts: StoredContext[]): string | null {
  if (contexts.length === 0) return null;
  let pending = false;
  let error = false;
  for (const c of contexts) {
    if (c.kind === 'CheckRun') {
      if (c.status !== 'COMPLETED') pending = true;
      else if (c.conclusion && FAILING_RUN.includes(c.conclusion)) return 'FAILURE';
      else if (!c.conclusion || !PASSING_RUN.includes(c.conclusion)) pending = true;
    } else if (c.state === 'FAILURE') return 'FAILURE';
    else if (c.state === 'ERROR') error = true;
    else if (c.state !== 'SUCCESS') pending = true;
  }
  if (error) return 'ERROR';
  return pending ? 'PENDING' : 'SUCCESS';
}

/** Replaces the context with the same kind and name, or adds it. */
export function upsertContext(contexts: StoredContext[], next: StoredContext): StoredContext[] {
  const key = (c: StoredContext) => (c.kind === 'CheckRun' ? `run:${c.name}` : `status:${c.context}`);
  const k = key(next);
  return [...contexts.filter((c) => key(c) !== k), next];
}
