// A PR's or an issue's live agents in words (src/widgets/live-agents.ts):
// the Claude sessions on it now, per PC.

import type { LiveAgent } from './types';

const count = (a: LiveAgent) =>
  [a.working ? `${a.working} working` : null, a.waiting ? `${a.waiting} waiting` : null].filter(Boolean).join(', ');

/** "Claude working" on a row's tag: waiting only when none works. */
export function agentsTag(list: LiveAgent[]): string | null {
  if (!list.length) return null;
  return list.some((a) => a.working) ? 'Claude working' : 'Claude waiting';
}

/**
 * "ann on desk: 2 working, “writing the gaze tests”; bo on laptop: 1 waiting":
 * a tag's title, a panel's line. The status is the agent's own words (set_status).
 */
export function agentsText(list: LiveAgent[]): string {
  return list.map((a) => `${a.login} on ${a.machine}: ${count(a)}${a.status ? `, “${a.status.text}”` : ''}`).join('; ');
}
