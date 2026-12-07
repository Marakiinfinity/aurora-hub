// The team's feature ideas (docs/ideas.md, src/domain/ideas.ts): proposed,
// voted up or down, approved once their net score reaches the planners'
// threshold. With `writes.ideas` on, approval queues the opening of its
// feature request issue (docs/writes.md); the queue's worker opens it and
// marks the idea issued. An approved idea is final: its votes stop, and
// only the issue on GitHub moves it on (its PRs, its close).

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { IssueFacts, PrFacts } from '../access/access.js';
import type { Db } from '../db/client.js';
import { featureIdeas, githubWrites, ideaVotes, issues, pullRequests, syncMeta } from '../db/schema.js';
import {
  DEFAULT_THRESHOLD,
  type Draft,
  type IdeaStage,
  isSimilar,
  likeness,
  reaches,
  type Score,
  scoreOf,
  stageOf,
} from '../domain/ideas.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { iso } from '../state/pr-state-store.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Conn = Db | Tx;

const THRESHOLD_KEY = 'ideas-threshold';
/** Who asks for an approved idea's issue: the team's votes, through the Hub. */
export const HUB = 'aurora-hub';

export async function loadThreshold(db: Conn): Promise<number> {
  const [row] = await db.select().from(syncMeta).where(eq(syncMeta.key, THRESHOLD_KEY));
  const v = row?.value;
  return typeof v === 'number' && v >= 1 ? v : DEFAULT_THRESHOLD;
}

async function scoreIn(db: Conn, id: number): Promise<Score> {
  const rows = await db.select({ v: ideaVotes.value }).from(ideaVotes).where(eq(ideaVotes.ideaId, id));
  return scoreOf(rows.map((r) => r.v));
}

/**
 * Approves idea `id` if it is still voting and its score reaches
 * `threshold`; `write` queues its issue. True when it was approved now.
 */
async function approveIfReached(tx: Tx, id: number, threshold: number, write: boolean): Promise<boolean> {
  if (!reaches(await scoreIn(tx, id), threshold)) return false;
  const [idea] = await tx
    .update(featureIdeas)
    .set({ state: 'approved', approvedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(featureIdeas.id, id), eq(featureIdeas.state, 'voting')))
    .returning();
  if (!idea) return false;
  if (write) await tx.insert(githubWrites).values({ kind: 'open-issue', ideaId: id, login: idea.author, askedBy: HUB });
  return true;
}

/** Sets the threshold; ideas whose score reaches the new one are approved at once. The ids approved. */
export async function setThreshold(db: Db, threshold: number, write: boolean): Promise<number[]> {
  return db.transaction(async (tx) => {
    await tx
      .insert(syncMeta)
      .values({ key: THRESHOLD_KEY, value: threshold })
      .onConflictDoUpdate({ target: syncMeta.key, set: { value: threshold, updatedAt: sql`now()` } });
    const voting = await tx
      .select({ id: featureIdeas.id })
      .from(featureIdeas)
      .where(eq(featureIdeas.state, 'voting'))
      .orderBy(asc(featureIdeas.id))
      .for('update');
    const approved: number[] = [];
    for (const { id } of voting) if (await approveIfReached(tx, id, threshold, write)) approved.push(id);
    return approved;
  });
}

/**
 * Proposes an idea. On the page it comes with its author's vote up; from
 * their agent (a token) with none: a person's vote is theirs to give. Its
 * id, and whether that vote approved it (a threshold of 1).
 */
export async function proposeIdea(
  db: Db,
  draft: Draft,
  author: string,
  write: boolean,
  via: 'page' | 'agent' = 'page',
): Promise<{ id: number; approved: boolean }> {
  return db.transaction(async (tx) => {
    const [idea] = await tx
      .insert(featureIdeas)
      .values({ ...draft, author, via })
      .returning({ id: featureIdeas.id });
    const id = (idea as { id: number }).id;
    if (via === 'agent') return { id, approved: false };
    await tx.insert(ideaVotes).values({ ideaId: id, login: author.toLowerCase(), value: 1 });
    return { id, approved: await approveIfReached(tx, id, await loadThreshold(tx), write) };
  });
}

export interface Similar {
  /** Open issues of the repository the reader may see, the likest first. */
  issues: { number: number; title: string; url: string }[];
  /** Ideas not declined, the likest first. */
  ideas: { id: number; title: string; stage: IdeaStage | 'voting' }[];
}

/**
 * What already looks like `title`: the repository's issue rules ask to
 * look for duplicates before filing one (the Aurora Viewer's AGENTS.md,
 * section 15). `seesIssue`: the reader's access rule.
 */
export async function findSimilar(
  db: Db,
  repoId: number | null,
  title: string,
  seesIssue: (i: IssueFacts) => boolean = () => true,
  limit = 5,
): Promise<Similar> {
  const rank = <T extends { title: string }>(rows: T[]) =>
    rows
      .filter((r) => isSimilar(title, r.title))
      .map((r) => ({ r, l: likeness(title, r.title) }))
      .sort((a, b) => b.l - a.l)
      .slice(0, limit)
      .map((x) => x.r);
  const open =
    repoId === null
      ? []
      : await db
          .select({
            number: issues.number,
            title: issues.title,
            url: issues.url,
            assignees: issues.assignees,
            labels: issues.labels,
            authorLogin: issues.authorLogin,
            milestoneNumber: issues.milestoneNumber,
            qa: issues.qa,
          })
          .from(issues)
          .where(and(eq(issues.repoId, repoId), eq(issues.state, 'open')));
  const ideas = await db
    .select({ id: featureIdeas.id, title: featureIdeas.title, state: featureIdeas.state })
    .from(featureIdeas)
    .where(sql`${featureIdeas.state} <> 'declined'`);
  return {
    issues: rank(open.filter((i) => seesIssue(i))).map(({ number, title, url }) => ({ number, title, url })),
    ideas: rank(ideas).map(({ id, title, state }) => ({ id, title, stage: state === 'issued' ? 'issue-open' : state })),
  };
}

export type VoteResult = 'voted' | 'approved' | 'missing' | 'closed';

/** `login` votes on idea `id`: 1 up, -1 down, 0 takes their vote back. Only while it is voting. */
export async function voteOnIdea(
  db: Db,
  id: number,
  login: string,
  value: 1 | -1 | 0,
  write: boolean,
): Promise<VoteResult> {
  return db.transaction(async (tx) => {
    // Two votes at once are taken one after the other: the threshold is crossed once.
    const [idea] = await tx.select().from(featureIdeas).where(eq(featureIdeas.id, id)).for('update');
    if (!idea) return 'missing';
    if (idea.state !== 'voting') return 'closed';
    const who = login.toLowerCase();
    if (value === 0) await tx.delete(ideaVotes).where(and(eq(ideaVotes.ideaId, id), eq(ideaVotes.login, who)));
    else
      await tx
        .insert(ideaVotes)
        .values({ ideaId: id, login: who, value })
        .onConflictDoUpdate({ target: [ideaVotes.ideaId, ideaVotes.login], set: { value, at: sql`now()` } });
    return (await approveIfReached(tx, id, await loadThreshold(tx), write)) ? 'approved' : 'voted';
  });
}

export type ChangeResult = 'done' | 'missing' | 'closed' | 'forbidden';

const mayChange = (idea: { author: string }, login: string, planner: boolean) =>
  planner || idea.author.toLowerCase() === login.toLowerCase();

/** Its author or a planner edits an idea, while it is voting. */
export async function editIdea(
  db: Db,
  id: number,
  draft: Draft,
  login: string,
  planner: boolean,
): Promise<ChangeResult> {
  return db.transaction(async (tx) => {
    const [idea] = await tx.select().from(featureIdeas).where(eq(featureIdeas.id, id)).for('update');
    if (!idea) return 'missing';
    if (!mayChange(idea, login, planner)) return 'forbidden';
    if (idea.state !== 'voting') return 'closed';
    await tx
      .update(featureIdeas)
      .set({ ...draft, updatedAt: sql`now()` })
      .where(eq(featureIdeas.id, id));
    return 'done';
  });
}

/** Its author or a planner withdraws an idea while it is voting: gone, with its votes. */
export async function withdrawIdea(db: Db, id: number, login: string, planner: boolean): Promise<ChangeResult> {
  return db.transaction(async (tx) => {
    const [idea] = await tx.select().from(featureIdeas).where(eq(featureIdeas.id, id)).for('update');
    if (!idea) return 'missing';
    if (!mayChange(idea, login, planner)) return 'forbidden';
    if (idea.state !== 'voting') return 'closed';
    await tx.delete(featureIdeas).where(eq(featureIdeas.id, id));
    return 'done';
  });
}

/** A planner declines an idea while it is voting, saying why: it stays listed, folded. */
export async function declineIdea(db: Db, id: number, by: string, reason: string): Promise<ChangeResult> {
  const [done] = await db
    .update(featureIdeas)
    .set({ state: 'declined', declinedBy: by, declineReason: reason, updatedAt: sql`now()` })
    .where(and(eq(featureIdeas.id, id), eq(featureIdeas.state, 'voting')))
    .returning({ id: featureIdeas.id });
  if (done) return 'done';
  const [idea] = await db.select({ id: featureIdeas.id }).from(featureIdeas).where(eq(featureIdeas.id, id));
  return idea ? 'closed' : 'missing';
}

/**
 * Queues the issue of approved ideas that have none and none on its way:
 * at start, with the switch turned on, for ideas approved while it was off
 * (their write cancelled, or never queued). A failed one waits for a
 * planner's Try again: GitHub may have made it before failing.
 */
export async function queueApproved(db: Db): Promise<number[]> {
  return db.transaction(async (tx) => {
    const waiting = await tx
      .select({ id: featureIdeas.id, author: featureIdeas.author })
      .from(featureIdeas)
      .where(
        and(
          eq(featureIdeas.state, 'approved'),
          sql`not exists (select 1 from github_writes w where w.idea_id = ${featureIdeas.id} and w.state <> 'cancelled')`,
        ),
      )
      .for('update');
    for (const i of waiting)
      await tx.insert(githubWrites).values({ kind: 'open-issue', ideaId: i.id, login: i.author, askedBy: HUB });
    return waiting.map((i) => i.id);
  });
}

/** A planner tries again the issue of an approved idea whose last try failed. False when there is none to retry. */
export async function retryIdeaIssue(db: Db, id: number, by: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [idea] = await tx.select().from(featureIdeas).where(eq(featureIdeas.id, id)).for('update');
    if (idea?.state !== 'approved') return false;
    const [last] = await tx
      .select({ state: githubWrites.state })
      .from(githubWrites)
      .where(eq(githubWrites.ideaId, id))
      .orderBy(desc(githubWrites.id))
      .limit(1);
    if (last && last.state !== 'failed' && last.state !== 'cancelled') return false;
    await tx.insert(githubWrites).values({ kind: 'open-issue', ideaId: id, login: idea.author, askedBy: by });
    return true;
  });
}

export interface IdeaPr {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'closed' | 'merged';
}

export interface IdeaView {
  id: number;
  title: string;
  body: string;
  author: string;
  /** Its area labels. */
  areas: string[];
  /** Proposed on the page, or by its author's agent. */
  via: 'page' | 'agent';
  createdAt: string;
  state: 'voting' | 'approved' | 'issued' | 'declined';
  stage: IdeaStage;
  score: Score;
  /** The reader's vote: 1, -1, or 0 for none. */
  mine: 1 | -1 | 0;
  approvedAt: string | null;
  declined: { by: string; reason: string } | null;
  issue: { number: number; title: string; url: string; state: 'open' | 'closed' } | null;
  /** The PRs that close or refer to its issue, newest first. */
  prs: IdeaPr[];
  /** Its issue's write, while there is no issue: on its way, or why it isn't. */
  write: { state: 'queued' | 'sending' | 'failed' | 'cancelled' | 'skipped'; error: string | null } | null;
}

/**
 * Every idea, with its score, the reader's vote and how its issue goes;
 * newest first (the page orders them). `seesPr`: the reader's access rule,
 * so a PR they may not see is left out (its issue came from an idea the
 * whole team read, and stays).
 */
export async function loadIdeas(
  db: Db,
  repoId: number | null,
  reader: string,
  seesPr: (p: PrFacts) => boolean = () => true,
): Promise<IdeaView[]> {
  const ideas = await db.select().from(featureIdeas).orderBy(desc(featureIdeas.id));
  if (!ideas.length) return [];
  const ids = ideas.map((i) => i.id);
  const votes = await db.select().from(ideaVotes).where(inArray(ideaVotes.ideaId, ids));
  const writes = await db
    .select()
    .from(githubWrites)
    .where(and(eq(githubWrites.kind, 'open-issue'), inArray(githubWrites.ideaId, ids)))
    .orderBy(asc(githubWrites.id));
  const numbers = ideas.flatMap((i) => (i.issueNumber ? [i.issueNumber] : []));
  const issueRows =
    numbers.length && repoId !== null
      ? await db
          .select()
          .from(issues)
          .where(and(eq(issues.repoId, repoId), inArray(issues.number, numbers)))
      : [];
  // The PRs that name one of them: few ideas have an issue, so the PRs are filtered here.
  const prRows =
    numbers.length && repoId !== null
      ? await db
          .select({
            number: pullRequests.number,
            title: pullRequests.title,
            url: pullRequests.url,
            state: pullRequests.state,
            author: pullRequests.authorLogin,
            labels: pullRequests.labels,
            closesIssues: pullRequests.closesIssues,
            refsIssues: pullRequests.refsIssues,
          })
          .from(pullRequests)
          .where(
            and(
              eq(pullRequests.repoId, repoId),
              sql`(${sql.join(
                numbers.map(
                  (n) =>
                    sql`${pullRequests.closesIssues} @> ${JSON.stringify([n])}::jsonb or ${pullRequests.refsIssues} @> ${JSON.stringify([n])}::jsonb`,
                ),
                sql` or `,
              )})`,
            ),
          )
          .orderBy(desc(pullRequests.number))
      : [];
  const who = reader.toLowerCase();
  return ideas.map((i) => {
    const mineVotes = votes.filter((v) => v.ideaId === i.id);
    const issue = i.issueNumber ? (issueRows.find((r) => r.number === i.issueNumber) ?? null) : null;
    const prs: IdeaPr[] = i.issueNumber
      ? prRows
          .filter((p) => linkedIssues(p).includes(i.issueNumber as number) && seesPr(p))
          .map((p) => ({ number: p.number, title: p.title, url: p.url, state: p.state }))
      : [];
    const last = writes.filter((w) => w.ideaId === i.id).at(-1);
    const mine = mineVotes.find((v) => v.login === who)?.value ?? 0;
    return {
      id: i.id,
      title: i.title,
      body: i.body,
      author: i.author,
      areas: i.areas,
      via: i.via,
      createdAt: iso(i.createdAt),
      state: i.state,
      stage: stageOf(i.state, issue, prs),
      score: scoreOf(mineVotes.map((v) => v.value)),
      mine: (mine > 0 ? 1 : mine < 0 ? -1 : 0) as 1 | -1 | 0,
      approvedAt: i.approvedAt ? iso(i.approvedAt) : null,
      declined: i.state === 'declined' ? { by: i.declinedBy ?? '', reason: i.declineReason ?? '' } : null,
      issue: i.issueNumber
        ? {
            number: i.issueNumber,
            title: issue?.title ?? i.title,
            url: issue?.url ?? '',
            state: issue?.state ?? 'open',
          }
        : null,
      prs,
      write:
        i.state === 'approved' && last && last.state !== 'done'
          ? { state: last.state as 'queued' | 'sending' | 'failed' | 'cancelled' | 'skipped', error: last.error }
          : null,
    };
  });
}
