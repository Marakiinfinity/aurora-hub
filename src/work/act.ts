// What the desktop app reads with its report token (decision 12 of the
// overhaul: the count, and nothing else of the person's work): the Act now
// count the sidebar badge shows, and for each item the person's push reasons
// announce (src/push/reasons.ts, the same as Web Push's) an opaque id and the
// reason, so the app can tell them of a new one without naming it. No
// title, number or link leaves the Hub this way. Their waiting Claude
// sessions are the app's own to announce: it sees them on the PC. Pure.

import { createHash } from 'node:crypto';
import { actKey } from '../push/pusher.js';
import { announced, choiceOf, type PushReason } from '../push/reasons.js';
import type { MyWork } from '../widgets/my-work.js';

export interface ActAnswer {
  /** The Act now count: the sidebar badge's. */
  act: number;
  /** The items to tell them of, each once: an id that names nothing, and the reason. */
  notices: { id: string; reason: PushReason }[];
}

/** An item's id for the app: the same item, the same id; a new time in Act now, a new one. */
const opaque = (key: string) => createHash('sha256').update(key).digest('hex').slice(0, 16);

export function actAnswer(login: string, act: number, work: Pick<MyWork, 'items'>, reasons: PushReason[]): ActAnswer {
  return {
    act,
    notices: announced(work.items, reasons)
      .map((i) => ({ id: opaque(actKey(login, i)), reason: choiceOf(i.reason) }))
      .filter((n): n is ActAnswer['notices'][number] => !!n.reason),
  };
}
