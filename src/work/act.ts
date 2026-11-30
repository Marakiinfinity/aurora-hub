// What the desktop app reads with its report token (decision 12 of the
// overhaul: the count, and nothing else of the person's work): the Act now
// count the sidebar badge shows, and for each item the person's push reasons
// announce (src/push/reasons.ts, the same as Web Push's) an opaque id and the
// reason, so the app can tell them of a new one without naming it. No
// title, number or link leaves the Hub this way. Their waiting Claude
// sessions are the app's own to announce: it sees them on the PC. Pure.

import { createHmac } from 'node:crypto';
import { actKey } from '../push/pusher.js';
import { announced, choiceOf, type PushReason } from '../push/reasons.js';
import type { MyWork } from '../widgets/my-work.js';

export interface ActAnswer {
  /** The Act now count: the sidebar badge's. */
  act: number;
  /** The reasons they chose: one newly chosen is primed by the app, as Web Push does (nothing told at once). */
  reasons: PushReason[];
  /** The items to tell them of, each once: an id that names nothing, and the reason. */
  notices: { id: string; reason: PushReason }[];
}

/**
 * An item's id for the app: the same item, the same id; a new time in Act
 * now, a new one. Keyed with a secret of the server's: the item's key (`pr-43`,
 * a time) is guessable, its hash alone would name it to whoever can read the repository.
 */
const opaque = (secret: string, key: string) => createHmac('sha256', secret).update(key).digest('hex').slice(0, 16);

export function actAnswer(
  login: string,
  work: Pick<MyWork, 'items' | 'counts'>,
  reasons: PushReason[],
  secret: string,
): ActAnswer {
  return {
    // The `me` model's count (model.ts meOf), which the sidebar's badge reads: the same work, one build.
    act: work.counts.act,
    // Their waiting sessions are the app's own to tell: not a reason it is asked to prime.
    reasons: reasons.filter((r) => r !== 'session'),
    notices: announced(work.items, reasons)
      .map((i) => ({ id: opaque(secret, actKey(login, i)), reason: choiceOf(i.reason) }))
      .filter((n): n is ActAnswer['notices'][number] => !!n.reason),
  };
}
