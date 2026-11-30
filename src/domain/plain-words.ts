// Words the server and the web app both use, so they stay in step: what a
// waiting Claude session waits for, and a PR's progress steps on
// Contribute. No import: the web app takes this file as it is.

/** What a waiting session's line says it waits for. */
export function sessionWhy(waitingFor: 'permission' | 'question' | 'reply' | null | undefined): string {
  if (waitingFor === 'question') return 'Claude asks you a question';
  if (waitingFor === 'permission') return 'Claude asks for your approval';
  if (waitingFor === 'reply') return 'Claude waits for your reply';
  return 'a Claude session waits for you';
}

/** A PR's progress track on Contribute: the steps, in order. */
export const TRACK = ['Opened', 'Checks', 'Review', 'Ready', 'Merged'] as const;
