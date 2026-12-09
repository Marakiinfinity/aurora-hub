// The My PRs page (/my-prs; a follow-up of #101's PR 11b, the UI overhaul's
// PR 14; docs/dashboard.md "My PRs"): a dev's own pull requests, open ones
// by whose move it is, as Contribute explains a contributor's
// (./your-prs.ts: the owner's choice), each with its review claim; and,
// folded, the ones merged in the last 30 days with the builds that carry
// them. Pure, for the tests: the snapshot is the one the reader's access
// scopes.

import { buildsOf } from '../domain/builds.js';
import { claimStatus, reReviewHold, same } from '../domain/review-claims.js';
import type { Snapshot } from './model.js';
import { buildYourWork, type ExplainedPr, type YourWork } from './your-prs.js';

/** How far back the merged ones go (the owner's choice). */
export const MERGED_DAYS = 30;

export interface MyPr extends ExplainedPr {
  /** Who claimed its review (src/domain/review-claims.ts), and whether each claim went stale. */
  claims: { login: string; since: string | null; stale: boolean }[];
  /** Its claims were read: false for a PR not read with them yet, whose claims are not known. */
  claimRead: boolean;
  /** A re-review held for its previous reviewer, and until when. */
  hold: { reviewer: string; until: string } | null;
}

/** A build that carries a merge: its tag and page. */
export interface CarryingBuild {
  tag: string;
  name: string | null;
  url: string | null;
}

export interface MyMergedPr {
  number: number;
  title: string;
  url: string;
  mergedAt: string;
  mergedBy: string | null;
  /**
   * The first stable release published after it merged, and the first nightly the snapshot holds
   * (its 20 latest releases: for an older merge, a later nightly, which carries it too); null while
   * none is.
   */
  nightly: CarryingBuild | null;
  stable: CarryingBuild | null;
}

export interface MyPrsModel {
  login: string;
  computedAt: string;
  /** Their open PRs, by whose move it is (./your-prs.ts). */
  prs: MyPr[];
  /** Their review slots, when their PRs take them; null otherwise. */
  slots: YourWork['slots'];
  /** Merged in the last MERGED_DAYS, the latest first. */
  merged: MyMergedPr[];
  mergedDays: number;
}

const carrying = (r: { tag: string; name: string | null; url: string | null } | null): CarryingBuild | null =>
  r ? { tag: r.tag, name: r.name, url: r.url } : null;

/** `login`'s My PRs page at `now`. */
export function buildMyPrs(login: string, snap: Snapshot, now = new Date(snap.computedAt)): MyPrsModel {
  const yours = buildYourWork(login, snap);
  const byNumber = new Map(snap.prs.map((p) => [p.number, p]));
  const prs: MyPr[] = yours.prs.map((p) => {
    const claim = byNumber.get(p.pr.number)?.reviewClaim ?? null;
    const hold = claim ? reReviewHold(claim, now) : null;
    return {
      ...p,
      claimRead: claim !== null,
      claims: claim ? claimStatus(claim, now).map((c) => ({ login: c.login, since: c.since, stale: c.stale })) : [],
      hold: hold ? { reviewer: hold.reviewer, until: hold.until } : null,
    };
  });
  const since = now.getTime() - MERGED_DAYS * 86_400_000;
  const merged = (snap.mergedRecent ?? [])
    .filter((m) => !m.isBot && same(m.author, login) && Date.parse(m.mergedAt) >= since)
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt) || b.number - a.number)
    .map((m) => {
      // The stable side from every stable release: the 20 latest releases, nightlies among them, may not reach it.
      const builds = buildsOf(m.mergedAt, snap.releases);
      const stable = snap.stableReleases ? buildsOf(m.mergedAt, snap.stableReleases).stable : builds.stable;
      return {
        number: m.number,
        title: m.title,
        url: m.url,
        mergedAt: m.mergedAt,
        mergedBy: m.mergedBy ?? null,
        nightly: carrying(builds.nightly),
        stable: carrying(stable),
      };
    });
  return { login, computedAt: snap.computedAt, prs, slots: yours.slots, merged, mergedDays: MERGED_DAYS };
}
