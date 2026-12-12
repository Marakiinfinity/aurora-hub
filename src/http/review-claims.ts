// Review claims from the PR panel (#101, PR 11a; docs/writes.md "Review
// claims"): a reviewer claims someone else's PR before reading it, so that
// two don't review the same one, and releases it once their review hands it
// on, as the Aurora Viewer's review-claim.ps1 -Claim and -Release do. A
// claim is the PR's assignee, set on GitHub by the App with `writes.claims`
// on (the owner's choice), through the write path.
//
//   POST /api/prs/:n/review/claim     claim its review
//   POST /api/prs/:n/review/release   release your claim
//   POST /api/prs/:n/review/start {machine}
//                                     asks one of your PCs to review it (src/work/starts.ts); the
//                                     review is claimed once the PC says Claude started on it
//
// The page only (a session, the Hub's exact Origin). Anyone the Hub offers
// reviews (a dev or a maintainer: the owner's choice), never on their own
// PR. What each reader may do is given with the PR (`claim` in
// GET /api/prs/:n).

import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { workRoles } from '../access/access.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { githubWrites, pullRequests } from '../db/schema.js';
import { type ClaimStatus, claimedBy, claimRefusal, claimStatus, reReviewHold } from '../domain/review-claims.js';
import type { WidgetService } from '../widgets/service.js';
import { findRepoId } from '../widgets/snapshot.js';
import { machineName } from '../work/report.js';
import { reviewName, type StartStore } from '../work/starts.js';
import { viewerOf } from './viewer.js';

export interface ReviewClaimsOptions {
  db: Db;
  repo: { owner: string; name: string };
  widgets: WidgetService;
  /** `writes.claims`, and the worker to wake. */
  writes: { claims: boolean; queued?: () => void };
  publicUrl: string;
  /** Start requests to PCs, shared with the issues' (src/http/contribute.ts). */
  starts?: StartStore;
  now?: () => number;
}

/** A PR's review claims as a reader sees them on its panel. */
export interface PrClaimView {
  /** Each claim: who, since when, their last word, and whether it went stale. */
  claims: ClaimStatus[];
  /** A re-review held for its previous reviewer, and until when. */
  hold: { reviewer: string; until: string } | null;
  /** Whether the reader holds a claim on it. */
  mine: boolean;
  /** Why the reader may not claim it (their own PR, another's claim, a hold), or null. */
  refusal: string | null;
  /**
   * What the reader may do from the Hub: `on`; `off` without `writes.claims`;
   * `role` when the Hub offers them no reviews (a dev or a maintainer claims).
   */
  posting: 'on' | 'off' | 'role';
  /** Their claim or release on its way to GitHub. */
  pending: 'claim' | 'release' | null;
}

/** Who may claim a review: anyone the Hub offers reviews, a dev or a maintainer (the owner's choice). */
export const mayReview = (roles: readonly string[]) => workRoles(roles).some((h) => h === 'dev' || h === 'maintainer');

export function reviewClaims(o: ReviewClaimsOptions) {
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));

  /** Their claim or release queued or being sent, the latest. */
  async function pendingOf(number: number, login: string): Promise<PrClaimView['pending']> {
    const rows = await o.db
      .select({ kind: githubWrites.kind })
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.number, number),
          eq(githubWrites.login, login.toLowerCase()),
          inArray(githubWrites.kind, ['review-claim', 'review-release']),
          inArray(githubWrites.state, ['queued', 'sending']),
        ),
      )
      .orderBy(githubWrites.id);
    const last = rows[rows.length - 1];
    return last ? (last.kind === 'review-claim' ? 'claim' : 'release') : null;
  }

  /** The PR's claims for `user`, or null for a PR not open or never read with its claims. */
  async function claimFor(user: Pick<SessionUser, 'login' | 'roles'>, number: number): Promise<PrClaimView | null> {
    const id = await repo();
    if (id == null) return null;
    const [pr] = await o.db
      .select({ state: pullRequests.state, claim: pullRequests.reviewClaim })
      .from(pullRequests)
      .where(and(eq(pullRequests.repoId, id), eq(pullRequests.number, number)));
    if (!pr?.claim || pr.state !== 'open') return null;
    const now = new Date();
    const hold = reReviewHold(pr.claim, now);
    return {
      claims: claimStatus(pr.claim, now),
      hold: hold ? { reviewer: hold.reviewer, until: hold.until } : null,
      mine: claimedBy(pr.claim, user.login),
      refusal: claimRefusal(pr.claim, user.login, now),
      posting: !o.writes.claims ? 'off' : mayReview(user.roles) ? 'on' : 'role',
      pending: await pendingOf(number, user.login),
    };
  }

  async function register(app: FastifyInstance) {
    const origin = new URL(o.publicUrl).origin;
    const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
      if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
    };
    const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
      reply.header('cache-control', 'no-store');
    };
    const changes = { preHandler: [sameOrigin, app.requireSession, noStore] };
    const now = o.now ?? Date.now;
    /** The PR, for a reader who may act on it; null once the refusal is sent. */
    const gate = async (req: FastifyRequest, reply: FastifyReply) => {
      const number = Number((req.params as { n: string }).n);
      if (!Number.isSafeInteger(number) || number < 1 || number >= 1e9) {
        reply.code(400).send({ error: 'not a PR number' });
        return null;
      }
      const user = req.user as SessionUser;
      // A PR the reader's access shows, open: as the panel has it.
      const pr = (await o.widgets.prs(viewerOf(req))).items.find((p) => p.number === number);
      const claim = pr ? await claimFor(user, number) : null;
      if (!pr || !claim) {
        reply.code(404).send({ error: `no open PR #${number}` });
        return null;
      }
      if (claim.posting === 'off') {
        reply.code(403).send({ error: 'this Hub claims no reviews on GitHub (writes.claims)', code: 'off' });
        return null;
      }
      if (claim.posting === 'role') {
        reply.code(403).send({ error: 'a dev or a maintainer claims a review', code: 'role' });
        return null;
      }
      return { number, user, claim, pr };
    };

    app.post('/api/prs/:n/review/claim', changes, async (req, reply) => {
      const g = await gate(req, reply);
      if (!g) return reply;
      if (g.claim.refusal) return reply.code(409).send({ error: g.claim.refusal });
      if ((g.claim.mine && g.claim.pending !== 'release') || g.claim.pending === 'claim')
        return reply.code(200).send({ queued: false });
      await queue('review-claim', g.number, g.user.login);
      return reply.code(202).send({ queued: true });
    });

    app.post('/api/prs/:n/review/release', changes, async (req, reply) => {
      const g = await gate(req, reply);
      if (!g) return reply;
      if ((!g.claim.mine && g.claim.pending !== 'claim') || g.claim.pending === 'release')
        return reply.code(409).send({ error: `you have no claim on #${g.number}` });
      await queue('review-release', g.number, g.user.login);
      return reply.code(202).send({ queued: true });
    });

    // Review it on one of their PCs (the owner's choice, as Start on my PC does for an issue): the
    // same gate and refusal as Claim, as the review is claimed once the PC says Claude started.
    const starts = o.starts;
    if (starts)
      app.post('/api/prs/:n/review/start', changes, async (req, reply) => {
        const machine = machineName.safeParse((req.body as { machine?: unknown } | null)?.machine);
        if (!machine.success) return reply.code(400).send({ error: 'machine: one of your PCs' });
        const g = await gate(req, reply);
        if (!g) return reply;
        if (g.claim.refusal && !g.claim.mine) return reply.code(409).send({ error: g.claim.refusal });
        if (!starts.pcs(g.user.id, now(), 'review').includes(machine.data))
          return reply.code(409).send({
            error: `${machine.data} isn't asking for reviews: the desktop app runs there, up to date, with Let me start tasks from the Hub ticked`,
          });
        const start = starts.ask(
          g.user.id,
          machine.data,
          {
            number: g.number,
            title: g.pr.title,
            url: g.pr.url,
            name: reviewName(g.number),
            kind: 'chore',
            what: 'review',
          },
          now(),
        );
        if (!start) return reply.code(429).send({ error: 'five requests already wait for your PCs' });
        return reply.code(202).send(start);
      });
  }

  const queue = async (kind: 'review-claim' | 'review-release', number: number, login: string) => {
    await o.db.insert(githubWrites).values({ kind, number, login: login.toLowerCase(), askedBy: login });
    o.writes.queued?.();
    o.widgets.schedule();
  };

  /**
   * A review started on one of their PCs: its claim, as Claim gives it, now. Why not (another's
   * claim meanwhile, the PR closed), or null once queued or theirs already.
   */
  async function reviewStarted(user: Pick<SessionUser, 'login' | 'roles'>, number: number): Promise<string | null> {
    const claim = await claimFor(user, number);
    if (!claim) return `#${number} is no longer open`;
    if (claim.posting === 'off') return 'this Hub claims no reviews on GitHub (writes.claims)';
    if (claim.posting === 'role') return 'a dev or a maintainer claims a review';
    if ((claim.mine && claim.pending !== 'release') || claim.pending === 'claim') return null;
    if (claim.refusal) return claim.refusal;
    await queue('review-claim', number, user.login);
    return null;
  }

  return { claimFor, register, reviewStarted };
}
