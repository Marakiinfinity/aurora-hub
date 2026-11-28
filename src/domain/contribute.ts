// What is offered to someone to take (the contributor view, /contribute):
// the issues a planner offered them, then the board's unassigned Todo issues
// that match a limit of their own Priorities profile (a "good first issue"
// limit, say). An issue stops being offered once anyone is assigned: to
// them, it is theirs; to someone else, it is taken. Epics are landmarks, not
// work: never offered. The access rules let what is offered through
// (src/access/access.ts), so someone who sees only their own sees these too.
// Pure, for the tests.

import { isEpic } from '../widgets/epics.js';
import { isReviewEntry, type QueueProfile } from './priorities.js';

/** A planner's offer: `login` lower case. */
export interface IssueOffer {
  number: number;
  login: string;
  by: string;
  at: string;
}

/** "I'd like this": `login` lower case. */
export interface IssueRequest {
  number: number;
  login: string;
  at: string;
}

/** What an open issue on the board shows of itself to the offers. */
export interface OfferIssue {
  number: number;
  assignees: string[];
  labels: string[];
  boardStatus: string | null;
  issueType?: string | null;
}

/** Why an issue is offered: a planner's pick, or their profile's limits. */
export type Offered = { from: 'planner'; by: string; at: string } | { from: 'profile'; label: string };

/** The board column whose unassigned issues the profile's limits offer. */
export const OFFER_STATUS = 'Todo';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The issues offered to `login`, by number: a planner's pick first (its
 * reason wins), then their own profile's limits. `profile`: their own
 * profile (a shared one or their own labels), not the team focus, whose
 * limits hold for everyone and would offer the same issues to all.
 */
export function offeredTo(
  login: string,
  board: OfferIssue[],
  offers: IssueOffer[],
  profile: QueueProfile | null,
): Map<number, Offered> {
  const out = new Map<number, Offered>();
  const free = (i: OfferIssue) => !i.assignees.length && !isEpic(i);
  const open = new Map(board.map((i) => [i.number, i]));
  for (const o of offers) {
    const i = open.get(o.number);
    if (i && free(i) && same(o.login, login)) out.set(o.number, { from: 'planner', by: o.by, at: o.at });
  }
  const limits = (profile?.entries ?? []).flatMap((e) => (e.hard && !isReviewEntry(e) ? [e.label] : []));
  if (!limits.length) return out;
  for (const i of board) {
    if (out.has(i.number) || !free(i) || i.boardStatus !== OFFER_STATUS) continue;
    const label = limits.find((l) => i.labels.some((x) => same(x, l)));
    if (label) out.set(i.number, { from: 'profile', label });
  }
  return out;
}
