// The contributor view (/contribute): for each person, the issues offered
// to them to take (src/domain/contribute.ts) in their queue's order, the
// ones they claimed, the issues assigned to them on GitHub, each with the
// PRs closing or referring to them, and their own open PRs. A pure function of the snapshot (scoped by
// the reader's access, src/access/) that the route in
// src/http/contribute.ts reads.

import { offeredIn } from '../access/access.js';
import type { ClaimGithub, Offered } from '../domain/contribute.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { compareRanked, highlightOf, highlightsFor, type Ranked, rank } from '../domain/priorities.js';
import { isEpic } from './epics.js';
import { issuePlace, type PrView, prView, queueEntries, type Snapshot } from './model.js';
import { buildMyEpics, type MyEpic } from './my-epics.js';
import { claimActivity } from './quiet-claims.js';
import { buildYourWork, type YourWork } from './your-prs.js';

export interface OfferedIssue {
  number: number;
  title: string;
  url: string;
  status: string | null;
  labels: string[];
  /** The board's Priority, and the Focus item or area it matched: what placed it. */
  priority: string | null;
  entry: string | null;
  why: Offered;
}

export interface TheirIssue {
  number: number;
  title: string;
  url: string;
  status: string | null;
  priority: string | null;
  /** The open PRs closing it or referring to it (`Refs #n`), as the reader's access shows them. */
  /** Its open PRs, then the merged ones still naming it (a `Refs #n` PR leaves it open). */
  prs: { number: number; title: string; url: string; draft: boolean; merged: boolean; author: string | null }[];
}

/** An issue they claimed: theirs in the Hub, and on GitHub once the write path assigned them (docs/writes.md). */
export interface ClaimedIssue extends TheirIssue {
  claimedAt: string;
  /** Its GitHub assignment: queued, assigned, not possible yet (`hub-only`), failed, or null (the Hub's alone). */
  github: ClaimGithub;
  /**
   * Gone quiet (./quiet-claims.ts): nothing has moved on it for staleDays,
   * since `since`; `releaseAt`, when the Hub releases it unless something
   * moves (null when it doesn't release claims). Null while it isn't quiet.
   */
  quiet: { since: string; releaseAt: string | null } | null;
}

export interface ContributePerson {
  login: string;
  offered: OfferedIssue[];
  /** Claimed by them, open, oldest claim first. */
  claimed: ClaimedIssue[];
  /** Assigned to them on GitHub, open, not an epic. */
  theirs: TheirIssue[];
  /** The open PRs they wrote, newest first. */
  prs: PrView[];
}

/** An issue a planner can offer: open, on the board, nobody assigned or claiming it, not an epic. */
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
  /** The reader's own work explained (./your-prs.ts); null for a planner, who sees everyone's lists. */
  yours: YourWork | null;
  /** The epics of the reader's Areas (./my-epics.ts), for a contributor's "Your epics"; empty for a planner. */
  epics: MyEpic[];
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * One person's offered and own issues, and their PRs, as `snap` (the
 * reader's view) holds them. `roles`: theirs, for their areas' offers.
 */
export function contributePerson(login: string, roles: readonly string[], snap: Snapshot): ContributePerson {
  const issueOf = new Map(snap.issues.map((i) => [i.number, i]));
  const entries = queueEntries(login, snap);
  const lit = highlightsFor(login, snap.priorities);
  // Their claims are among their assignees in the snapshot: told apart here.
  const claimOf = new Map((snap.claims ?? []).filter((c) => same(c.login, login)).map((c) => [c.number, c]));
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
        ...issuePlace(i),
        since: b.createdAt ?? b.updatedAt ?? '',
        highlight: highlightOf(lit, number),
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
      order,
    });
  }
  // A planner's pick before their areas' suggestions, each in the queue's order.
  offered.sort(
    (a, b) => Number(a.why.from === 'area') - Number(b.why.from === 'area') || compareRanked(a.order, b.order),
  );

  const prs = snap.prs.filter((p) => !p.isBot);
  const merged = snap.assignedMerged ?? [];
  const own = snap.board
    .filter((b) => !isEpic(b) && b.assignees.some((a) => same(a, login)))
    .map((b) => ({
      number: b.number,
      title: b.title,
      url: b.url,
      status: b.boardStatus,
      priority: issueOf.get(b.number)?.priority ?? null,
      prs: [
        ...prs
          .filter((p) => linkedIssues(p).includes(b.number))
          .map((p) => ({
            number: p.number,
            title: p.title,
            url: p.url,
            draft: p.isDraft,
            merged: false,
            author: p.author,
          })),
        ...merged
          .filter((p) => p.issues.includes(b.number))
          .map((p) => ({ number: p.number, title: p.title, url: p.url, draft: false, merged: true, author: p.author })),
      ],
    }));
  const theirs = own.filter((i) => !claimOf.has(i.number)).sort((a, b) => a.number - b.number);
  const staleMs = snap.staleDays * 86_400_000;
  const quietOf = new Map(
    claimActivity(snap)
      .filter((a) => Date.parse(snap.computedAt) - Date.parse(a.since) >= staleMs)
      .map((a) => [a.claim.number, { since: a.since, releaseAt: a.releaseAt }]),
  );
  const claimed = own
    .flatMap((i) => {
      const c = claimOf.get(i.number);
      return c ? [{ ...i, claimedAt: c.at, github: c.github ?? null, quiet: quietOf.get(i.number) ?? null }] : [];
    })
    .sort((a, b) => a.claimedAt.localeCompare(b.claimedAt) || a.number - b.number);

  const mine = prs
    .filter((p) => !!p.author && same(p.author, login))
    .sort((a, b) => b.number - a.number)
    .map(prView);

  return { login, offered: offered.map(({ order: _, ...o }) => o), claimed, theirs, prs: mine };
}

/**
 * The page: the reader's own, or for a planner everyone's (`people`: the
 * contributors with their roles, and whoever still has something offered
 * by a planner or claimed), with the issues they can offer.
 */
export function buildContribute(
  snap: Snapshot,
  reader: { login: string; roles: readonly string[]; planner: boolean },
  people: { login: string; roles: readonly string[] }[] = [],
): ContributeModel {
  if (!reader.planner)
    return {
      computedAt: snap.computedAt,
      planner: false,
      people: [contributePerson(reader.login, reader.roles, snap)],
      offerable: [],
      yours: buildYourWork(reader.login, snap),
      epics: buildMyEpics(reader.login, snap),
    };
  const byLogin = new Map<string, { login: string; roles: readonly string[] }>();
  // Someone known only by a planner's offer or a claim: no role known, so only the picks.
  const known = [...(snap.claims ?? []), ...(snap.offers ?? [])].map((o) => ({ login: o.login, roles: [] }));
  for (const p of [...people, ...known]) if (!byLogin.has(p.login.toLowerCase())) byLogin.set(p.login.toLowerCase(), p);
  return {
    computedAt: snap.computedAt,
    planner: true,
    people: [...byLogin.values()]
      .sort((a, b) => a.login.localeCompare(b.login, 'en', { sensitivity: 'base' }))
      .map((p) => contributePerson(p.login, p.roles, snap)),
    offerable: snap.board
      .filter((b) => !b.assignees.length && !isEpic(b))
      .map((b) => ({ number: b.number, title: b.title, status: b.boardStatus }))
      .sort((a, b) => b.number - a.number),
    yours: null,
    epics: [],
  };
}
