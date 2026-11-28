// The contributor view (/contribute): for each person, the issues offered
// to them to take (src/domain/contribute.ts) in their queue's order, which
// of them they asked for, and the issues already theirs with the PRs
// closing them. A pure function of the snapshot (scoped by the reader's
// access, src/access/) that the route in src/http/contribute.ts reads.

import { offeredIn } from '../access/access.js';
import type { IssueRequest, Offered } from '../domain/contribute.js';
import { compareRanked, type Ranked, rank } from '../domain/priorities.js';
import { isEpic } from './epics.js';
import { queueEntries, type Snapshot } from './model.js';

export interface OfferedIssue {
  number: number;
  title: string;
  url: string;
  status: string | null;
  labels: string[];
  /** The board's Priority, and the profile entry it matched: what placed it. */
  priority: string | null;
  entry: string | null;
  why: Offered;
  /** When they asked for it ("I'd like this"); null when they haven't. */
  requestedAt: string | null;
}

export interface TheirIssue {
  number: number;
  title: string;
  url: string;
  status: string | null;
  priority: string | null;
  /** The open PRs closing it, as the reader's access shows them. */
  prs: { number: number; title: string; url: string; draft: boolean; author: string | null }[];
}

export interface ContributePerson {
  login: string;
  offered: OfferedIssue[];
  /** Assigned to them, open, not an epic. */
  theirs: TheirIssue[];
}

/** An issue a planner can offer: open, on the board, nobody assigned, not an epic. */
export interface OfferableIssue {
  number: number;
  title: string;
  status: string | null;
}

export interface ContributeModel {
  computedAt: string;
  /** A planner sees everyone's, and offers. */
  planner: boolean;
  people: ContributePerson[];
  /** For a planner to offer; empty for anyone else. */
  offerable: OfferableIssue[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** One person's offered and own issues, as `snap` (the reader's view) holds them. */
export function contributePerson(login: string, snap: Snapshot, requests: IssueRequest[]): ContributePerson {
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const entries = queueEntries(login, snap);
  const requested = new Map(requests.filter((r) => same(r.login, login)).map((r) => [r.number, r.at] as const));
  const offered: (OfferedIssue & { order: Ranked })[] = [];
  for (const [number, why] of offeredIn(login, snap)) {
    const b = snap.board.find((x) => x.number === number);
    if (!b) continue;
    const i = issueOf.get(number);
    const order = rank(
      {
        priority: i?.priority ?? null,
        priorityRank: i?.priorityRank ?? null,
        labels: b.labels,
        since: b.createdAt ?? b.updatedAt ?? '',
      },
      entries,
    );
    offered.push({
      number,
      title: b.title,
      url: b.url,
      status: b.boardStatus,
      labels: b.labels,
      priority: order.why.priority,
      entry: order.why.label,
      why,
      requestedAt: requested.get(number) ?? null,
      order,
    });
  }
  // A planner's pick before the profile's suggestions, each in the queue's order.
  offered.sort(
    (a, b) => Number(a.why.from === 'profile') - Number(b.why.from === 'profile') || compareRanked(a.order, b.order),
  );

  const prs = snap.prs.filter((p) => !p.isBot);
  const theirs = snap.board
    .filter((b) => !isEpic(b) && b.assignees.some((a) => same(a, login)))
    .map((b) => ({
      number: b.number,
      title: b.title,
      url: b.url,
      status: b.boardStatus,
      priority: issueOf.get(b.number)?.priority ?? null,
      prs: prs
        .filter((p) => p.closesIssues.includes(b.number))
        .map((p) => ({ number: p.number, title: p.title, url: p.url, draft: p.isDraft, author: p.author })),
    }))
    .sort((a, b) => a.number - b.number);

  return { login, offered: offered.map(({ order: _, ...o }) => o), theirs };
}

/**
 * The page: the reader's own, or for a planner everyone's (`people`: the
 * contributors, and whoever still has something offered by a planner), with
 * the issues they can offer. `requests`: every "I'd like this", read apart
 * from the snapshot (they change no one's view).
 */
export function buildContribute(
  snap: Snapshot,
  reader: { login: string; planner: boolean },
  requests: IssueRequest[],
  people: string[] = [],
): ContributeModel {
  if (!reader.planner)
    return {
      computedAt: snap.computedAt,
      planner: false,
      people: [contributePerson(reader.login, snap, requests)],
      offerable: [],
    };
  const logins = new Map<string, string>();
  for (const l of [...people, ...(snap.offers ?? []).map((o) => o.login)])
    if (!logins.has(l.toLowerCase())) logins.set(l.toLowerCase(), l);
  return {
    computedAt: snap.computedAt,
    planner: true,
    people: [...logins.values()]
      .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
      .map((l) => contributePerson(l, snap, requests)),
    offerable: snap.board
      .filter((b) => !b.assignees.length && !isEpic(b))
      .map((b) => ({ number: b.number, title: b.title, status: b.boardStatus }))
      .sort((a, b) => b.number - a.number),
  };
}
