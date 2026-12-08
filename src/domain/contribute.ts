// What is offered to someone to take (the contributor view, /contribute):
// the issues a planner offered them, then, for a contributor, the board's
// unassigned Todo issues carrying a label of their Areas (`good first
// issue`, say: a planner giving a contributor an Area means it to offer
// what it names), or under an epic of their Areas.
// An issue stops being offered once anyone is assigned: to them, it is
// theirs; to someone else, it is taken. A claim counts as the assignment
// (withClaims): the first to claim an offered issue takes it from everyone
// else's offers, and has it as theirs until they or a planner let it go, or
// someone else is assigned on GitHub. With the write path on, the claim is
// their GitHub assignment too (docs/writes.md): it holds while they are the
// issue's only assignee, and ends if GitHub takes them off. Epics are landmarks, not work: never
// offered. The access rules let what is offered through
// (src/access/access.ts), so someone who sees only their own sees these too.
// Pure, for the tests.

import { isEpic } from '../widgets/epics.js';

/** A planner's offer: `login` lower case. */
export interface IssueOffer {
  number: number;
  login: string;
  by: string;
  at: string;
}

/** A claim's GitHub assignment (src/db/schema.ts `issue_claims.github`); null: the Hub's alone. */
export type ClaimGithub = 'queued' | 'assigned' | 'hub-only' | 'failed' | null;

/** A contributor's claim: one per issue, `login` as they signed in. */
export interface IssueClaim {
  number: number;
  login: string;
  at: string;
  /** Absent in a claim from before the write path: the Hub's alone. */
  github?: ClaimGithub;
}

const sameLogin = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether a claim still holds against the issue's GitHub assignees: none
 * (the claim is the assignment), or only its claimer while the Hub is
 * assigning them or has (`queued`, `assigned`). Once the Hub had assigned
 * them, no assignee means GitHub took them off: the claim is spent. Any
 * other assignee spends it, as it always did: a claim the Hub isn't
 * writing (the switch off, GitHub unable to assign them) is spent by their
 * own assignment on GitHub too, which then is simply theirs.
 */
export function claimHolds(assignees: string[], claim: IssueClaim): boolean {
  if (!assignees.length) return claim.github !== 'assigned';
  const writing = claim.github === 'queued' || claim.github === 'assigned';
  return writing && assignees.length === 1 && sameLogin(assignees[0] as string, claim.login);
}

/**
 * The claims counting as the assignment: an issue nobody is assigned on
 * GitHub gets its claimer as its assignee, so whatever follows assignees
 * (Today, My queue, the offers, the access rules) follows the claim. One
 * assigned to its claimer already stays as it is. A claim that no longer
 * holds (claimHolds) is spent: it is dropped at the next sync.
 */
export function withClaims<T extends { number: number; assignees: string[] }>(items: T[], claims: IssueClaim[]): T[] {
  if (!claims.length) return items;
  const by = new Map(claims.map((c) => [c.number, c.login]));
  return items.map((i) => {
    const login = by.get(i.number);
    return login && !i.assignees.length ? { ...i, assignees: [login] } : i;
  });
}

/** The claims still counting: of open issues (`items`), holding against their assignees (claimHolds). */
export function liveClaims(items: { number: number; assignees: string[] }[], claims: IssueClaim[]): IssueClaim[] {
  const assignees = new Map(items.map((i) => [i.number, i.assignees]));
  return claims.filter((c) => {
    const a = assignees.get(c.number);
    return a !== undefined && claimHolds(a, c);
  });
}

/** What an open issue on the board shows of itself to the offers. */
export interface OfferIssue {
  number: number;
  assignees: string[];
  labels: string[];
  boardStatus: string | null;
  issueType?: string | null;
  /** The epic it belongs to, for an Area's epic. */
  parentNumber?: number | null;
  /** How it reads: an epic's title names the Area that offers its sub-issues. */
  title?: string;
}

/** Why an issue is offered: a planner's pick, or a label of their Areas (an epic of theirs: its title). */
export type Offered = { from: 'planner'; by: string; at: string } | { from: 'area'; label: string };

/** The board column whose unassigned issues someone's Areas offer. */
export const OFFER_STATUS = 'Todo';
/** The board Status a claim moves its issue to, with `writes.status` on (docs/writes.md). */
export const IN_PROGRESS = 'In progress';
/** Days a claim may stay quiet before the Hub releases it, with `writes.claims` on (the owner's choice, #101). */
export const QUIET_RELEASE_DAYS = 14;
/** What the Hub posts on the issue when it releases a quiet claim (the owner's wording). */
export const QUIET_RELEASE_NOTE = `Released after ${QUIET_RELEASE_DAYS} days without activity: the issue is back in Todo, open for someone to take.`;
/**
 * What a claimer says on the issue, as themselves, when GitHub can't assign
 * them until they comment on it (an outside contributor): the owner's wording.
 */
export const CLAIM_NOTE = "I'm taking this one.";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The issues offered to `login`, by number: a planner's pick first (its
 * reason wins), then the Todo issues nobody is assigned carrying a label of
 * their Areas, in the Areas' order, then those under an epic of their
 * Areas, in their order. `areas`, `areaEpics`: a contributor's only (the
 * `contributor` role): anyone else's Areas order their queue, and offering
 * from them would widen what their rule shows. Not the Focus, which holds
 * for everyone and would offer the same issues to all.
 */
export function offeredTo(
  login: string,
  board: OfferIssue[],
  offers: IssueOffer[],
  areas: readonly string[],
  areaEpics: readonly number[] = [],
): Map<number, Offered> {
  const out = new Map<number, Offered>();
  const free = (i: OfferIssue) => !i.assignees.length && !isEpic(i);
  const open = new Map(board.map((i) => [i.number, i]));
  for (const o of offers) {
    const i = open.get(o.number);
    if (i && free(i) && same(o.login, login)) out.set(o.number, { from: 'planner', by: o.by, at: o.at });
  }
  if (!areas.length && !areaEpics.length) return out;
  const epicName = (n: number) => open.get(n)?.title ?? `epic #${n}`;
  for (const i of board) {
    if (out.has(i.number) || !free(i) || i.boardStatus !== OFFER_STATUS) continue;
    const label = areas.find((l) => i.labels.some((x) => same(x, l)));
    if (label) out.set(i.number, { from: 'area', label });
    else {
      const epic = areaEpics.find((e) => e === i.parentNumber);
      if (epic !== undefined) out.set(i.number, { from: 'area', label: epicName(epic) });
    }
  }
  return out;
}
