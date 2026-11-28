// What is offered to someone to take (the contributor view, /contribute):
// the issues a planner offered them, then, for a contributor, the board's
// unassigned Todo issues carrying a label of their own Priorities profile
// (a "good first issue" entry, say: a priority or a limit alike, as a
// planner making a contributor's profile means it to offer what it names).
// An issue stops being offered once anyone is assigned: to them, it is
// theirs; to someone else, it is taken. A claim counts as the assignment
// (withClaims): the first to claim an offered issue takes it from everyone
// else's offers, and has it as theirs until they or a planner let it go, or
// someone is assigned on GitHub. Epics are landmarks, not work: never
// offered. The access rules let what is offered through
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

/** A contributor's claim: one per issue, `login` as they signed in. */
export interface IssueClaim {
  number: number;
  login: string;
  at: string;
}

/**
 * The claims counting as the assignment: an issue nobody is assigned on
 * GitHub gets its claimer as its assignee, so whatever follows assignees
 * (Today, My queue, the offers, the access rules) follows the claim. A claim
 * of an issue assigned on GitHub is spent: it is dropped at the next sync.
 */
export function withClaims<T extends { number: number; assignees: string[] }>(items: T[], claims: IssueClaim[]): T[] {
  if (!claims.length) return items;
  const by = new Map(claims.map((c) => [c.number, c.login]));
  return items.map((i) => {
    const login = by.get(i.number);
    return login && !i.assignees.length ? { ...i, assignees: [login] } : i;
  });
}

/** The claims still counting: of open issues (`items`) nobody is assigned on GitHub. */
export function liveClaims(items: { number: number; assignees: string[] }[], claims: IssueClaim[]): IssueClaim[] {
  const free = new Set(items.filter((i) => !i.assignees.length).map((i) => i.number));
  return claims.filter((c) => free.has(c.number));
}

/** What an open issue on the board shows of itself to the offers. */
export interface OfferIssue {
  number: number;
  assignees: string[];
  labels: string[];
  boardStatus: string | null;
  issueType?: string | null;
}

/** Why an issue is offered: a planner's pick, or a label of their profile. */
export type Offered = { from: 'planner'; by: string; at: string } | { from: 'profile'; label: string };

/** The board column whose unassigned issues the profile's limits offer. */
export const OFFER_STATUS = 'Todo';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The issues offered to `login`, by number: a planner's pick first (its
 * reason wins), then their own profile's labels. `profile`: their own
 * profile (a shared one or their own labels), not the team focus, whose
 * entries hold for everyone and would offer the same issues to all; only
 * for a contributor (the `contributor` role): anyone else's profile orders
 * their queue, and offering from it would widen what their rule shows.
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
  // In the profile's order: an issue is offered by its first label there.
  const labels = (profile?.entries ?? []).flatMap((e) => (isReviewEntry(e) ? [] : [e.label]));
  if (!labels.length) return out;
  for (const i of board) {
    if (out.has(i.number) || !free(i) || i.boardStatus !== OFFER_STATUS) continue;
    const label = labels.find((l) => i.labels.some((x) => same(x, l)));
    if (label) out.set(i.number, { from: 'profile', label });
  }
  return out;
}
