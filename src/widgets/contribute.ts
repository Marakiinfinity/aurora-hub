// The contributor view (/contribute): for each person, the issues offered
// to them to take (src/domain/contribute.ts) in their queue's order, which
// of them they asked for, the issues already theirs with the PRs closing
// them, and their own open PRs. A pure function of the snapshot (scoped by
// the reader's access, src/access/) that the route in
// src/http/contribute.ts reads.

import { offeredIn } from '../access/access.js';
import type { IssueRequest, Offered } from '../domain/contribute.js';
import { compareRanked, type Ranked, rank } from '../domain/priorities.js';
import { isEpic } from './epics.js';
import { type PrView, prView, queueEntries, type Snapshot } from './model.js';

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
  /** The open PRs they wrote, newest first. */
  prs: PrView[];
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

/**
 * One person's offered and own issues, and their PRs, as `snap` (the
 * reader's view) holds them. `roles`: theirs, for their profile's offers.
 */
export function contributePerson(
  login: string,
  roles: readonly string[],
  snap: Snapshot,
  requests: IssueRequest[],
): ContributePerson {
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const entries = queueEntries(login, snap);
  const requested = new Map(requests.filter((r) => same(r.login, login)).map((r) => [r.number, r.at] as const));
  const offered: (OfferedIssue & { order: Ranked })[] = [];
  for (const [number, why] of offeredIn(login, roles, snap)) {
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

  const mine = prs
    .filter((p) => !!p.author && same(p.author, login))
    .sort((a, b) => b.number - a.number)
    .map(prView);

  return { login, offered: offered.map(({ order: _, ...o }) => o), theirs, prs: mine };
}

/**
 * The page: the reader's own, or for a planner everyone's (`people`: the
 * contributors with their roles, and whoever still has something offered
 * by a planner), with the issues they can offer. `requests`: every "I'd
 * like this", read apart from the snapshot (they change no one's view).
 */
export function buildContribute(
  snap: Snapshot,
  reader: { login: string; roles: readonly string[]; planner: boolean },
  requests: IssueRequest[],
  people: { login: string; roles: readonly string[] }[] = [],
): ContributeModel {
  if (!reader.planner)
    return {
      computedAt: snap.computedAt,
      planner: false,
      people: [contributePerson(reader.login, reader.roles, snap, requests)],
      offerable: [],
    };
  const byLogin = new Map<string, { login: string; roles: readonly string[] }>();
  // Someone known only by a planner's offer: no role known, so only the picks.
  for (const p of [...people, ...(snap.offers ?? []).map((o) => ({ login: o.login, roles: [] }))])
    if (!byLogin.has(p.login.toLowerCase())) byLogin.set(p.login.toLowerCase(), p);
  return {
    computedAt: snap.computedAt,
    planner: true,
    people: [...byLogin.values()]
      .sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }))
      .map((p) => contributePerson(p.login, p.roles, snap, requests)),
    offerable: snap.board
      .filter((b) => !b.assignees.length && !isEpic(b))
      .map((b) => ({ number: b.number, title: b.title, status: b.boardStatus }))
      .sort((a, b) => b.number - a.number),
  };
}
