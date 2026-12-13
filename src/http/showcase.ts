// The Showcase's writes (#146, docs/showcase.md); GET /api/showcase is in
// ./pages.ts, beside the releases it builds on:
//
//   POST   /api/showcase/entries       {kind, title, blurb, held, prs, replaces}: an entry of merged PRs,
//                                      folding together the written entries `replaces` names
//   POST   /api/showcase/entries/accept {entries: [{kind, title, blurb, held, prs}]}: drafts accepted
//                                      in a batch, each its own entry → {accepted, refused}
//   PATCH  /api/showcase/entries/:id   the same, changed
//   DELETE /api/showcase/entries/:id   its PRs go back to To write
//   PUT    /api/showcase/prs/:number   {mark: 'hidden' | 'shown' | null}: left out, shown, or as its type says
//   POST   /api/showcase/roadmap/:issue {kind, title, blurb}: an open issue on the roadmap (409 if it is)
//   PUT    /api/showcase/roadmap/:issue {kind, title, blurb}: its words changed
//   DELETE /api/showcase/roadmap/:issue  off the roadmap
//   POST   /api/showcase/works/:number {kind, title, blurb}: an open PR In the works (409 if it is)
//   PUT    /api/showcase/works/:number {kind, title, blurb}: its words changed
//   DELETE /api/showcase/works/:number  out of In the works
//   PUT    /api/showcase/highlights/:number {note?}: an entry of the next release (by one of its PRs, or its
//                                      roadmap issue) or a roadmap item highlighted for the community managers
//                                      ("Manually Highlighted"): a planner's, until its release is out
//   DELETE /api/showcase/highlights/:number  its highlight removed: a planner's
//   PUT    /api/showcase/highlights/:number/written  marked written: out of the editors' To do: an editor's
//   DELETE /api/showcase/highlights/:number/written  back in the To do: an editor's
//   POST   /api/showcase/drafts/:number {hint?}: an auto entry drafted again, with an editor's hint
//                                      → {title, blurb, hint, by}; only while the Hub drafts (a Claude API key)
//   POST   /api/showcase/plans/:release?count=  a release's plan suggested (by its planKey) → the plan
//   PUT    /api/showcase/plans/:release/accepted {headline, suggestedAt}: the suggestion read, accepted: everyone's
//   DELETE /api/showcase/plans/:release   the plan dropped, suggested and accepted
//   DELETE /api/showcase/plans/:release/suggestion  the suggestion dismissed, the plan accepted kept
//   GET    /api/showcase/usage          the drafts' tokens and cost, this month and the last, and the
//                                      backfill: the owners' and the editors' (Settings)
//   POST   /api/showcase/backfill       the older releases' auto entries drafted in one batch: an owner's
//
// The planners and the community managers write, from the Hub's own page
// (a session, the same origin): no agent's token. The devs and the
// maintainers only highlight; every other role reads (the owner's choice).
// Kept in the Hub's database: nothing reaches GitHub; a redraft sends the PR's text and the
// hint to the Claude API, a backfill the older PRs' (src/showcase/drafter.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { NO_OWNERS, type Owners } from '../auth/roster.js';
import type {} from '../auth/routes.js';
import type { SessionUser } from '../auth/sessions.js';
import type { Db } from '../db/client.js';
import { MAX_HIGHLIGHT_NOTE } from '../domain/priorities.js';
import type { ShowcaseDrafter } from '../showcase/drafter.js';
import { acceptPlan, dismissSuggestion, dropPlan } from '../showcase/plans.js';
import {
  addRoadmap,
  addWorks,
  changeRoadmap,
  changeWorks,
  createEntry,
  deleteEntry,
  deleteRoadmap,
  deleteWorks,
  type EntryResult,
  editEntry,
  markHighlightWritten,
  markPr,
  removeCommunityHighlight,
  setCommunityHighlight,
} from '../showcase/store.js';
import { loadUsage } from '../showcase/usage.js';
import {
  acceptedDraftsOf,
  canEditShowcase,
  canHighlightShowcase,
  entryDraftOf,
  HEADLINE_MAX,
  HINT_MAX,
  highlightTargets,
  roadmapDraftOf,
  type ShowcaseModel,
} from '../widgets/showcase.js';
import type { ShowcaseUsage } from '../widgets/showcase-usage.js';
import { findRepoId } from '../widgets/snapshot.js';

export interface ShowcaseOptions {
  db: Db;
  publicUrl: string;
  repo: { owner: string; name: string };
  /** The Hub's drafter, when it drafts (a Claude API key): none, no redraft. */
  drafter?: Pick<ShowcaseDrafter, 'redraft' | 'planRelease' | 'backfillOverview' | 'lastBackfill' | 'startBackfill'>;
  /** hub.config.yaml `owners`: the ones who start a backfill (a paid batch). */
  owners?: Owners;
  /** The Showcase as the asking editor reads it (src/http/pages.ts): the release a plan is asked for. */
  showcase?: (req: FastifyRequest, count?: string) => Promise<ShowcaseModel>;
}

/** Release plans one person asks at most a minute: each is a paid call, of a whole release. */
export const PLANS_PER_MINUTE = 5;

/** Redrafts one person asks at most a minute: each is a paid call. */
export const REDRAFTS_PER_MINUTE = 10;

/** Why an entry's write was refused, and its status; null when it was made. */
function refusalOf(r: EntryResult): { code: 400 | 404 | 409; error: string } | null {
  const list = (ns: number[]) => ns.map((n) => `#${n}`).join(', ');
  if (r === 'missing') return { code: 404, error: 'no such entry' };
  if ('notMerged' in r) return { code: 400, error: `not merged PRs: ${list(r.notMerged)}` };
  if ('gone' in r)
    return {
      code: 409,
      error: `entries changed meanwhile: ${r.gone.join(', ')} no longer there; read the Showcase again`,
    };
  if ('taken' in r) return { code: 409, error: `another entry tells of ${list(r.taken)}` };
  return null;
}

export async function registerShowcase(app: FastifyInstance, o: ShowcaseOptions) {
  const origin = new URL(o.publicUrl).origin;
  const user = (req: FastifyRequest) => req.user as SessionUser;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const editors = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!canEditShowcase(user(req).roles))
      return reply.code(403).send({ error: 'only a planner or a community manager writes the Showcase' });
  };
  const writes = { preHandler: [sameOrigin, app.requireSession, noStore, editors] };
  let repoId: number | null = null;
  const repo = async () => (repoId ??= await findRepoId(o.db, o.repo.owner, o.repo.name));
  const idOf = (req: FastifyRequest, key: 'id' | 'number' | 'issue') => {
    const n = Number((req.params as Record<string, string>)[key]);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  };
  const answer = (reply: FastifyReply, r: EntryResult, created = false) => {
    const no = refusalOf(r);
    if (no)
      return reply
        .code(no.code)
        .send({ error: no.error, ...(typeof r === 'object' && 'taken' in r ? { taken: r.taken } : {}) });
    return created ? reply.code(201).send(r) : reply.code(204).send();
  };

  app.post('/api/showcase/entries', writes, async (req, reply) => {
    const draft = entryDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    return answer(reply, await createEntry(o.db, id, draft, user(req).login), true);
  });

  // Each draft its own entry, in its own transaction: one another editor wrote meanwhile is
  // refused and said, the others accepted all the same.
  app.post('/api/showcase/entries/accept', writes, async (req, reply) => {
    const drafts = acceptedDraftsOf(req.body);
    if (typeof drafts === 'string') return reply.code(400).send({ error: drafts });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const accepted: { prs: number[]; id: number }[] = [];
    const refused: { prs: number[]; error: string }[] = [];
    for (const d of drafts) {
      const r = await createEntry(o.db, id, d, user(req).login);
      const no = refusalOf(r);
      if (no) refused.push({ prs: d.prs, error: no.error });
      else if (typeof r === 'object' && 'id' in r) accepted.push({ prs: d.prs, id: r.id });
    }
    return reply.send({ accepted, refused });
  });

  app.patch('/api/showcase/entries/:id', writes, async (req, reply) => {
    const entry = idOf(req, 'id');
    if (!entry) return reply.code(400).send({ error: 'not an entry' });
    const draft = entryDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    return answer(reply, await editEntry(o.db, id, entry, draft, user(req).login));
  });

  app.delete('/api/showcase/entries/:id', writes, async (req, reply) => {
    const entry = idOf(req, 'id');
    if (!entry) return reply.code(400).send({ error: 'not an entry' });
    if (!(await deleteEntry(o.db, entry))) return reply.code(404).send({ error: 'no such entry' });
    return reply.code(204).send();
  });

  app.put('/api/showcase/prs/:number', writes, async (req, reply) => {
    const number = idOf(req, 'number');
    if (!number) return reply.code(400).send({ error: 'not a PR number' });
    const mark = (req.body as { mark?: unknown } | undefined)?.mark;
    if (mark !== 'hidden' && mark !== 'shown' && mark !== null)
      return reply.code(400).send({ error: "mark is 'hidden', 'shown' or null" });
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const got = await markPr(o.db, id, number, mark, user(req).login);
    if (got === 'missing') return reply.code(404).send({ error: `#${number} is not a merged PR` });
    if (got === 'told') return reply.code(409).send({ error: `an entry tells of #${number}: take it out first` });
    return reply.code(204).send();
  });

  /** The issue and the words of a roadmap request, or the answer that refused it. */
  const roadmapAsk = (req: FastifyRequest, reply: FastifyReply) => {
    const issue = idOf(req, 'issue');
    if (!issue) return reply.code(400).send({ error: 'not an issue number' });
    const draft = roadmapDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    return { issue, draft };
  };

  app.post('/api/showcase/roadmap/:issue', writes, async (req, reply) => {
    const ask = roadmapAsk(req, reply);
    if (!('issue' in ask)) return ask;
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const got = await addRoadmap(o.db, id, ask.issue, ask.draft, user(req).login);
    if (got === 'missing') return reply.code(404).send({ error: `no issue #${ask.issue}` });
    if (got === 'closed')
      return reply.code(409).send({ error: `#${ask.issue} is closed: only an open issue joins the roadmap` });
    if (got === 'exists')
      return reply.code(409).send({ error: `#${ask.issue} is on the roadmap already: edit its words there` });
    return reply.code(201).send();
  });

  app.put('/api/showcase/roadmap/:issue', writes, async (req, reply) => {
    const ask = roadmapAsk(req, reply);
    if (!('issue' in ask)) return ask;
    if (!(await changeRoadmap(o.db, ask.issue, ask.draft, user(req).login)))
      return reply.code(404).send({ error: `#${ask.issue} is not on the roadmap` });
    return reply.code(204).send();
  });

  app.delete('/api/showcase/roadmap/:issue', writes, async (req, reply) => {
    const issue = idOf(req, 'issue');
    if (!issue) return reply.code(400).send({ error: 'not an issue number' });
    if (!(await deleteRoadmap(o.db, issue))) return reply.code(404).send({ error: `#${issue} is not on the roadmap` });
    return reply.code(204).send();
  });

  // The highlights for the community managers: what to write about, set by hand by a planner, a dev or a maintainer.
  const highlighters = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!canHighlightShowcase(user(req).roles))
      return reply
        .code(403)
        .send({ error: 'only a planner, a dev or a maintainer highlights for the community managers' });
  };
  const highlights = { preHandler: [sameOrigin, app.requireSession, noStore, highlighters] };
  /** Every number the highlight of `number` may be kept by, as the highlighter's Showcase shows it; null: not there. */
  const targetsOf = async (req: FastifyRequest, number: number) =>
    o.showcase ? highlightTargets(await o.showcase(req), number) : null;

  app.put('/api/showcase/highlights/:number', highlights, async (req, reply) => {
    const number = idOf(req, 'number');
    if (!number) return reply.code(400).send({ error: 'not a PR or issue number' });
    const raw = (req.body as { note?: unknown } | undefined)?.note ?? '';
    if (typeof raw !== 'string') return reply.code(400).send({ error: 'note is text' });
    const note = raw.trim();
    if (note.length > MAX_HIGHLIGHT_NOTE)
      return reply.code(400).send({ error: `the note is ${MAX_HIGHLIGHT_NOTE} characters at most` });
    const targets = await targetsOf(req, number);
    if (!targets)
      return reply
        .code(404)
        .send({ error: `#${number} is in no entry of the next release, nor on the roadmap: nothing to highlight` });
    await setCommunityHighlight(o.db, number, targets, note, user(req).login);
    return reply.code(204).send();
  });

  app.delete('/api/showcase/highlights/:number', highlights, async (req, reply) => {
    const number = idOf(req, 'number');
    if (!number) return reply.code(400).send({ error: 'not a PR or issue number' });
    // Its entry's other numbers too; one gone from the page meanwhile, its own.
    const targets = (await targetsOf(req, number)) ?? [number];
    if (!(await removeCommunityHighlight(o.db, targets)))
      return reply.code(404).send({ error: `#${number} is not highlighted` });
    return reply.code(204).send();
  });

  // An editor who wrote about a highlight takes it out of the To do; the highlight stays till its release is out.
  const markWritten = (written: boolean) => async (req: FastifyRequest, reply: FastifyReply) => {
    const number = idOf(req, 'number');
    if (!number) return reply.code(400).send({ error: 'not a PR or issue number' });
    const targets = (await targetsOf(req, number)) ?? [number];
    if (!(await markHighlightWritten(o.db, targets, written ? user(req).login : null)))
      return reply.code(404).send({ error: `#${number} is not highlighted` });
    return reply.code(204).send();
  };
  app.put('/api/showcase/highlights/:number/written', writes, markWritten(true));
  app.delete('/api/showcase/highlights/:number/written', writes, markWritten(false));

  /** The PR and the words of an In the works request, or the answer that refused it. */
  const worksAsk = (req: FastifyRequest, reply: FastifyReply) => {
    const pr = idOf(req, 'number');
    if (!pr) return reply.code(400).send({ error: 'not a PR number' });
    const draft = roadmapDraftOf(req.body);
    if (typeof draft === 'string') return reply.code(400).send({ error: draft });
    return { pr, draft };
  };

  app.post('/api/showcase/works/:number', writes, async (req, reply) => {
    const ask = worksAsk(req, reply);
    if (!('pr' in ask)) return ask;
    const id = await repo();
    if (id == null) return reply.code(404).send({ error: 'no repository read yet' });
    const got = await addWorks(o.db, id, ask.pr, ask.draft, user(req).login);
    if (got === 'missing') return reply.code(404).send({ error: `no PR #${ask.pr}` });
    if (got === 'merged')
      return reply.code(409).send({ error: `#${ask.pr} is merged: its entry is in its release, write it there` });
    if (got === 'closed')
      return reply.code(409).send({ error: `#${ask.pr} is closed: only an open PR is in the works` });
    if (got === 'exists')
      return reply.code(409).send({ error: `#${ask.pr} is in the works already: edit its words there` });
    return reply.code(201).send();
  });

  app.put('/api/showcase/works/:number', writes, async (req, reply) => {
    const ask = worksAsk(req, reply);
    if (!('pr' in ask)) return ask;
    if (!(await changeWorks(o.db, ask.pr, ask.draft, user(req).login)))
      return reply.code(404).send({ error: `#${ask.pr} is not in the works` });
    return reply.code(204).send();
  });

  app.delete('/api/showcase/works/:number', writes, async (req, reply) => {
    const pr = idOf(req, 'number');
    if (!pr) return reply.code(400).send({ error: 'not a PR number' });
    if (!(await deleteWorks(o.db, pr))) return reply.code(404).send({ error: `#${pr} is not in the works` });
    return reply.code(204).send();
  });

  // Each person's redrafts of the last minute, counted by login: not by address, which a team shares.
  const redrafts = new Map<string, number[]>();
  const planned = new Map<string, number[]>();
  /** Whether a person may ask one more of these this minute: counted when they may. */
  const allowed = (asked: Map<string, number[]>, login: string, max: number) => {
    const now = Date.now();
    const recent = (asked.get(login) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= max) return false;
    asked.set(login, [...recent, now]);
    return true;
  };
  /** A release's plan key from the URL (ShowcaseGroup.planKey). */
  const releaseOf = (req: FastifyRequest) => (req.params as { release: string }).release;
  app.post('/api/showcase/drafts/:number', writes, async (req, reply) => {
    if (!o.drafter) return reply.code(503).send({ error: 'the Hub drafts no entries: no Claude API key' });
    const number = idOf(req, 'number');
    if (!number) return reply.code(400).send({ error: 'not a PR number' });
    const hint = (req.body as { hint?: unknown } | undefined)?.hint ?? null;
    if (hint !== null && typeof hint !== 'string') return reply.code(400).send({ error: 'the hint is text' });
    const text = hint?.replace(/\s+/g, ' ').trim() || null;
    if (text && text.length > HINT_MAX)
      return reply.code(400).send({ error: `the hint is longer than ${HINT_MAX} characters` });
    if (!allowed(redrafts, user(req).login.toLowerCase(), REDRAFTS_PER_MINUTE))
      return reply.code(429).send({ error: `${REDRAFTS_PER_MINUTE} redrafts a minute at most: try again in a minute` });
    const got = await o.drafter.redraft(number, text, user(req).login);
    if (got === 'missing')
      return reply.code(404).send({ error: `#${number} is not a merged PR of the releases shown` });
    if (got === 'not auto')
      return reply.code(409).send({ error: `#${number} has no auto entry: written, hidden or internal` });
    if ('error' in got) return reply.code(502).send({ error: `no draft: ${got.error}` });
    return got;
  });

  const owners = o.owners ?? NO_OWNERS;
  const isOwner = (req: FastifyRequest) => owners.has(user(req).login, user(req).id);
  app.get('/api/showcase/usage', { preHandler: [app.requireSession, noStore] }, async (req, reply) => {
    const owner = await isOwner(req);
    if (!owner && !canEditShowcase(user(req).roles))
      return reply.code(403).send({ error: 'only an owner, a planner or a community manager reads the drafts’ usage' });
    if (!o.drafter) return { drafting: false } satisfies ShowcaseUsage;
    const [months, last] = await Promise.all([loadUsage(o.db, new Date()), o.drafter.lastBackfill()]);
    // One under way: nothing to start, and the page asks every minute meanwhile.
    const overview = last?.state === 'running' ? null : await o.drafter.backfillOverview();
    return {
      drafting: true,
      months,
      backfill: {
        waiting: overview?.waiting ?? 0,
        estimate: overview?.estimate ?? null,
        last,
        canStart: owner && !!overview,
      },
    } satisfies ShowcaseUsage;
  });

  app.post('/api/showcase/backfill', { preHandler: [sameOrigin, app.requireSession, noStore] }, async (req, reply) => {
    if (!(await isOwner(req))) return reply.code(403).send({ error: 'only an owner starts a backfill' });
    if (!o.drafter) return reply.code(503).send({ error: 'the Hub drafts no entries: no Claude API key' });
    const got = await o.drafter.startBackfill(user(req).login);
    if (got === 'off') return reply.code(503).send({ error: 'the Hub has no Batch API' });
    if (got === 'running') return reply.code(409).send({ error: 'a backfill is under way' });
    if (got === 'none') return reply.code(409).send({ error: 'every older entry has a draft' });
    if ('error' in got) return reply.code(502).send({ error: `not sent: ${got.error}` });
    return reply.code(202).send(got);
  });

  app.post('/api/showcase/plans/:release', writes, async (req, reply) => {
    if (!o.drafter || !o.showcase)
      return reply.code(503).send({ error: 'the Hub plans no release: no Claude API key' });
    const release = releaseOf(req);
    const model = await o.showcase(req, (req.query as { count?: string }).count);
    const g = [model.next, ...model.releases].find((x) => x.planKey === release);
    if (!g) return reply.code(404).send({ error: 'no such release on the Showcase' });
    if (!allowed(planned, user(req).login.toLowerCase(), PLANS_PER_MINUTE))
      return reply.code(429).send({ error: `${PLANS_PER_MINUTE} plans a minute at most: try again in a minute` });
    const got = await o.drafter.planRelease(g, user(req).login);
    if (got === 'off') return reply.code(503).send({ error: 'the Hub plans no release: no Claude API key' });
    if (got === 'empty') return reply.code(409).send({ error: 'nothing to plan: the release has no entry' });
    if ('error' in got) return reply.code(502).send({ error: `no plan: ${got.error}` });
    return got;
  });

  app.put('/api/showcase/plans/:release/accepted', writes, async (req, reply) => {
    const body = req.body as { headline?: unknown; suggestedAt?: unknown } | undefined;
    const raw = body?.headline;
    if (typeof body?.suggestedAt !== 'string') return reply.code(400).send({ error: 'which suggestion: suggestedAt' });
    // One line: it opens the release's changelog.
    const headline = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (!headline) return reply.code(400).send({ error: 'a plan has a headline' });
    if (headline.length > HEADLINE_MAX)
      return reply.code(400).send({ error: `the headline is longer than ${HEADLINE_MAX} characters` });
    const got = await acceptPlan(o.db, releaseOf(req), headline, body.suggestedAt, user(req).login);
    if (got === 'none') return reply.code(409).send({ error: 'no plan suggested for this release: plan it first' });
    if (got === 'changed')
      return reply.code(409).send({ error: 'another plan was asked for meanwhile: read it before using it' });
    return reply.code(204).send();
  });

  app.delete('/api/showcase/plans/:release/suggestion', writes, async (req, reply) => {
    if (!(await dismissSuggestion(o.db, releaseOf(req))))
      return reply.code(404).send({ error: 'no plan suggested for this release' });
    return reply.code(204).send();
  });

  app.delete('/api/showcase/plans/:release', writes, async (req, reply) => {
    if (!(await dropPlan(o.db, releaseOf(req)))) return reply.code(404).send({ error: 'no plan for this release' });
    return reply.code(204).send();
  });
}
