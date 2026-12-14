// The Hub's state in the shell (web/src/Status.tsx): whether updates arrive (the page's
// socket) and whether the Hub reads GitHub (its health), as one word and one tone.

import type { HubStatus } from './types.js';

/** The page's link to the Hub (web/src/live.ts). */
export type Socket = 'live' | 'connecting' | 'offline';

/**
 * The one word the shell says, the worst first: updates not arriving, then GitHub not
 * read, then something to look at; green only when both are well.
 */
export function hubState(socket: Socket, health?: HubStatus['health']): { word: string; tone: string } {
  if (socket === 'offline') return { word: 'Reconnecting', tone: 'amber' };
  if (socket === 'connecting') return { word: 'Connecting', tone: 'muted' };
  if (health === 'down') return { word: 'Not syncing', tone: 'danger' };
  if (health === 'warn') return { word: 'Needs a look', tone: 'amber' };
  return { word: 'Live', tone: 'success' };
}
