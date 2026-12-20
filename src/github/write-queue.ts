// The write path's queue (docs/writes.md): every write to GitHub is a row
// of `github_writes` first, sent by one worker strictly in order (an
// unassign never overtakes the assign it undoes, nor a Status the one
// before it), and kept as the record of what the Hub wrote. A write GitHub
// refuses for good is `failed` at once; one it can't take now (no answer,
// a rate limit) waits and is tried again, five times at most. Each is
// checked again just before it is sent: what happened since may have made
// it wrong, and then it is `cancelled`, never sent.

import { and, asc, desc, eq, inArray, lt, lte, notInArray, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { featureIdeas, githubWrites, ideaVotes, issueClaims, issues, pullRequests } from '../db/schema.js';
import { claimHolds, IN_PROGRESS, OFFER_STATUS } from '../domain/contribute.js';
import { issueOf, scoreOf } from '../domain/ideas.js';
import { QA_LABEL } from '../domain/qa.js';
import { DONE_STATUS, TO_TEST } from '../domain/qa-runs.js';
import { claimRefusal } from '../domain/review-claims.js';
import { iso } from '../state/pr-state-store.js';
import { storeIssueRest } from '../sync/repo-store.js';
import { GitHubRateLimitError } from './client.js';
import { type CloseReason, type GitHubWriter, WRITE_KINDS, type WriteKind } from './writes.js';

const MAX_ATTEMPTS = 5;
/** Waits before each try again of a write GitHub didn't answer. */
const BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
/** Why GitHub won't assign someone yet: its own rule (docs/writes.md). */
export const NOT_ASSIGNABLE =
  'GitHub assigns only people with write access, organisation members, or someone who commented on the issue';

/** GitHub left a reviewer off the PR they claimed: no claim was made. */
export const NOT_CLAIMED =
  "GitHub didn't assign them: an outside contributor who never commented on it, or ten assignees already";

/** GitHub took the assignment without adding them, though it says they can be: the installation, not the person. */
export const DROPPED =
  "GitHub left them off the issue though it says they can be assigned: check the App installation's Issues: Read and write";

/** What an idea's issue needs from the configuration. */
export interface IdeaIssues {
  url: (id: number) => string | null;
  issueType: string | null;
}

/** Why an idea's issue isn't opened: none of its areas is a label of the repository (the Hub never creates one). */
export const NO_AREA_LABEL = 'none of its areas is a label of the repository: edit the configured areas';

/** `cancelled`: never sent, nothing happened on GitHub (CANCELLED says why). */
export type WriteState = 'queued' | 'sending' | 'done' | 'skipped' | 'failed' | 'cancelled';

export interface WriteOutcome {
  id: number;
  kind: WriteKind;
  /** Null for an issue GitHub didn't open. */
  number: number | null;
  login: string;
  state: WriteState;
}

type Row = typeof githubWrites.$inferSelect;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Who asks for the Hub's own writes (a quiet claim's release): `askedBy`. */
export const HUB = 'aurora-hub';
/** The board the Hub reads when none is configured: tests and the scratch servers. */
const DEFAULT_PROJECT = 'Aurora Team Planning';

/**
 * After a crash, a write left mid-way is tried again: GitHub takes an
 * assign, an unassign or a Status twice the same, and a comment is looked
 * for before it is posted again. But an issue: GitHub may have opened it
 * before the crash, and a second try would open another.
 */
export async function requeueSending(db: Db, now: Date = new Date()) {
  await interruptOpening(db, now);
  await db.update(githubWrites).set({ state: 'queued' }).where(eq(githubWrites.state, 'sending'));
}

/** Why an idea's issue left mid-way is not sent again by itself: a planner looks first, then tries again. */
export const INTERRUPTED = 'interrupted while opening it: check GitHub before trying again';

async function interruptOpening(db: Db, now: Date) {
  await db
    .update(githubWrites)
    .set({ state: 'failed', error: INTERRUPTED, doneAt: now.toISOString() })
    .where(and(eq(githubWrites.state, 'sending'), eq(githubWrites.kind, 'open-issue')));
}

/** GitHub's statuses that refuse a write for good: the App's permission, no such issue, not valid. */
const FINAL = /^(403|404|410|422)\b/;

/**
 * Whether GitHub may have taken a write: made, being made, or tried before
 * an error that wasn't a refusal (the answer lost). What it did may need
 * undoing then: an assignment, an In progress.
 */
export function mayHaveBeenMade(w: Pick<Row, 'state' | 'attempts' | 'error'>): boolean {
  if (w.state === 'done' || w.state === 'sending') return true;
  // GitHub answered a dropped assignment: it didn't add them.
  return w.attempts > 0 && w.state !== 'skipped' && w.error !== DROPPED && !FINAL.test(w.error ?? '');
}

/**
 * Why a write was cancelled rather than made: nothing happened on GitHub, and the history
 * leaves it out; but a close or a reopen whose comment was posted, said there with why.
 */
export const CANCELLED = {
  letGo: 'let go before it was made',
  undone: 'its let-go was undone',
  ended: 'the claim had ended',
  neverAssigned: 'the Hub had not assigned them',
  switchedOff: 'the writes were switched off',
  taken: 'someone has it now',
  offBoard: 'the issue is not on the board',
  moved: 'its Status had moved since',
  notMoved: 'the Hub had not moved it',
  ideaGone: 'the idea was no longer waiting for its issue',
  noSummary: 'its comment was not posted',
  alreadyClosed: 'the issue was closed already',
  alreadyOpen: 'the issue was open already',
  epic: 'an epic is closed by its sub-issues',
  openPr: 'an open PR names the issue',
  notNeeded: 'GitHub could assign them without it',
  qaMoved: 'its QA had changed on the board since',
  failedSince: 'a Fail was reported since',
} as const;

/** A `qa` write done, the label left off: the repository has none by that name, and the Hub never creates one. */
export const NO_QA_LABEL = `the repository has no ${QA_LABEL} label: the QA field alone was set`;

/** The board's Statuses a close or a reopen moves between (the Viewer's procedure), and the QA's list. */
const TRIAGE_STATUS = 'Triage';

/** The board Status a `status` write moves from, by the one it moves to: the Hub never moves another (never out of Triage). */
const MOVES_FROM: Record<string, string> = { [IN_PROGRESS]: OFFER_STATUS, [OFFER_STATUS]: IN_PROGRESS };

/** The hidden line that finds a comment already posted, when a write left mid-way is sent again. */
export const commentMarker = (id: number) => `<!-- aurora-hub write ${id} -->`;

/**
 * Takes the oldest due write whose issue has no earlier write unsettled,
 * and makes it; null when there is none. An issue's writes go in order (an
 * unassign never overtakes its assign, even one left `sending`), and one
 * waiting to be tried again holds back only its own issue's.
 */
export async function processWrite(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  now: Date = new Date(),
  project: string = DEFAULT_PROJECT,
  /** An idea's address in the Hub, and the issue type its issue gets (hub.config.yaml `ideas`). */
  ideas: IdeaIssues = { url: () => null, issueType: null },
): Promise<WriteOutcome | null> {
  const row = await db.transaction(async (tx) => {
    const [next] = await tx
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.state, 'queued'),
          lte(githubWrites.nextAt, now.toISOString()),
          sql`not exists (select 1 from github_writes e where (e.number = ${githubWrites.number} or e.idea_id = ${githubWrites.ideaId}) and e.id < ${githubWrites.id} and e.state in ('queued', 'sending'))`,
        ),
      )
      .orderBy(asc(githubWrites.id))
      .limit(1)
      .for('update', { skipLocked: true });
    if (!next) return null;
    const [taken] = await tx
      .update(githubWrites)
      .set({ state: 'sending', attempts: sql`${githubWrites.attempts} + 1` })
      .where(eq(githubWrites.id, next.id))
      .returning();
    return taken as Row;
  });
  if (!row) return null;
  /** The issue's: an `open-issue` has none before GitHub opens it, and uses none. */
  const number = row.number ?? 0;
  const outcome = (state: WriteState): WriteOutcome => ({
    id: row.id,
    kind: row.kind,
    number: row.number,
    login: row.login,
    state,
  });
  const settle = async (state: WriteState, extra: { error?: string | null; nextAt?: string; url?: string } = {}) => {
    await db
      .update(githubWrites)
      .set({
        state,
        error: extra.error ?? null,
        ...(extra.url ? { url: extra.url } : {}),
        ...(extra.nextAt ? { nextAt: extra.nextAt } : {}),
        ...(state === 'queued' ? {} : { doneAt: now.toISOString() }),
      })
      .where(eq(githubWrites.id, row.id));
    return outcome(state);
  };
  /** Not sent: not a try either, so an unassign doesn't take it for one GitHub may have taken. */
  const cancel = async (why: string) => {
    await db
      .update(githubWrites)
      .set({ attempts: sql`${githubWrites.attempts} - 1` })
      .where(eq(githubWrites.id, row.id));
    return settle('cancelled', { error: why });
  };
  /**
   * The claim this write was made for, if it is still the one waiting for
   * it: a claim made again since (after a release) waits for its own write.
   */
  const theClaim = and(
    eq(issueClaims.number, number),
    sql`lower(${issueClaims.login}) = ${row.login.toLowerCase()}`,
    eq(issueClaims.github, 'queued'),
    lte(issueClaims.claimedAt, row.createdAt),
  );
  const markClaim = (tx: Pick<Db, 'update'>, github: 'assigned' | 'hub-only' | 'failed') =>
    tx.update(issueClaims).set({ github }).where(theClaim);

  /** An approved idea's feature request issue: opened once, its number kept on the write and the idea. */
  const openIdeaIssue = async () => {
    const [idea] = await db
      .select()
      .from(featureIdeas)
      .where(eq(featureIdeas.id, row.ideaId ?? 0));
    if (idea?.state !== 'approved' || idea.issueNumber) return cancel(CANCELLED.ideaGone);
    const votes = await db.select({ v: ideaVotes.value }).from(ideaVotes).where(eq(ideaVotes.ideaId, idea.id));
    const draft = issueOf(idea, scoreOf(votes.map((v) => v.v)), ideas.url(idea.id));
    // Only labels the repository has: GitHub would create the others.
    const labels: string[] = [];
    for (const l of draft.labels) if (await writer.labelExists(l)) labels.push(l);
    if (!labels.length) return settle('failed', { error: NO_AREA_LABEL });
    const issue = await writer.openIssue({ ...draft, labels, type: ideas.issueType });
    // The link first, alone: an error after it (storing the issue, settling) must never leave
    // an issue on GitHub that the idea doesn't know, for a Try again to open twice.
    await db.transaction(async (tx) => {
      await tx
        .update(githubWrites)
        .set({ number: issue.number, state: 'done', error: null, doneAt: now.toISOString() })
        .where(eq(githubWrites.id, row.id));
      await tx
        .update(featureIdeas)
        .set({ state: 'issued', issueNumber: issue.number, updatedAt: sql`now()` })
        .where(eq(featureIdeas.id, idea.id));
    });
    // The webhook brings it too: a failure here only waits for it.
    await storeIssueRest(db, repoId, issue).catch(() => undefined);
    return { ...outcome('done'), number: issue.number as number };
  };

  /** The issue as the Hub has it, for the checks before a close or a reopen. */
  const issueNow = async () =>
    (
      await db
        .select({ state: issues.state, type: issues.issueType })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, number)))
    )[0];
  /**
   * The comment a close or a reopen goes with (queued with it, named in its value): posted
   * first, as the Viewer's "Reply and close" asks; never without it.
   */
  const itsComment = async (id: number | undefined) =>
    id === undefined
      ? undefined
      : (
          await db
            .select({ state: githubWrites.state })
            .from(githubWrites)
            .where(and(eq(githubWrites.id, id), eq(githubWrites.kind, 'reply'), eq(githubWrites.number, number)))
        )[0];
  /** Moves the board's Status to `to`, only from what `from` allows: never out of Triage. */
  const moveBoard = async (to: string, from: (status: string | null) => boolean) => {
    const item = await writer.boardItem(number, project);
    if (!item || !from(item.status)) return;
    await writer.setStatus(item, to);
    await db
      .update(issues)
      .set({ boardStatus: to, statusSince: now.toISOString() })
      .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
  };
  /** A person's own words, as them; a retry finds it posted already before posting again. */
  const postReply = async () => {
    // A person's words go out as them, never as the App.
    if (!row.asLogin) return settle('failed', { error: 'a reply is written as its writer only' });
    const marker = commentMarker(row.id);
    const since = new Date(Date.parse(iso(row.createdAt)) - 3_600_000).toISOString();
    const posted = row.attempts > 1 ? await writer.findComment(number, marker, since) : null;
    const url = posted ?? (await writer.comment(number, `${row.value ?? ''}\n\n${marker}`, row.asLogin));
    return settle('done', { url });
  };
  const closeOrReopen = async () => {
    const ask = JSON.parse(row.value ?? '{}') as {
      reason?: CloseReason;
      duplicateOf?: number | null;
      board?: boolean;
      reply?: number;
      /** GitHub took it on an earlier try (kept as soon as it answered): only the board is left. */
      took?: boolean;
      /** A QA's Fail: the board goes back to Todo from Waiting Review too, where a closed issue may wait for its test. */
      qa?: boolean;
    };
    const held = await issueNow();
    if (!held) return cancel(CANCELLED.ended);
    if ((await itsComment(ask.reply))?.state !== 'done') return cancel(CANCELLED.noSummary);
    const took = ask.took === true;
    /** Kept at once: a later try, after a board move failed or a rate limit, moves the board alone. */
    const keepTook = () =>
      db
        .update(githubWrites)
        .set({ value: JSON.stringify({ ...ask, took: true }) })
        .where(eq(githubWrites.id, row.id));
    /**
     * The board's Status after it, with `writes.status` on: refused for good, it doesn't undo
     * what GitHub did, which the history says with why; otherwise tried again, the board alone.
     */
    const thenBoard = async (move: () => Promise<void>) => {
      if (ask.board)
        try {
          await move();
        } catch (err) {
          if (err instanceof GitHubRateLimitError) throw err;
          const status = (err as { status?: number }).status;
          const why = `${status ? `${status}: ` : ''}${(err as Error).message ?? String(err)}`;
          if (!FINAL.test(why) && row.attempts < MAX_ATTEMPTS) throw err;
          return settle('done', { error: `the board's Status not moved: ${why}` });
        }
      return settle('done');
    };
    if (row.kind === 'reopen') {
      if (!took) {
        if (held.state !== 'closed') return cancel(CANCELLED.alreadyOpen);
        await writer.reopenIssue(number);
        await keepTook();
        await db
          .update(issues)
          .set({ state: 'open', stateReason: 'reopened', closedAt: null })
          .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
      }
      // Back to Todo from Done only (or Waiting Review, for a QA's Fail): a Status someone set since stays.
      return thenBoard(() => moveBoard(OFFER_STATUS, (s) => s === DONE_STATUS || (ask.qa === true && s === TO_TEST)));
    }
    if (!took) {
      // Checked again: a PR opened, or the issue made an epic, since it was asked.
      if (held.state !== 'open') return cancel(CANCELLED.alreadyClosed);
      if (held.type === 'Epic') return cancel(CANCELLED.epic);
      const [naming] = await db
        .select({ n: pullRequests.number })
        .from(pullRequests)
        .where(
          and(
            eq(pullRequests.repoId, repoId),
            eq(pullRequests.state, 'open'),
            sql`(${pullRequests.closesIssues} @> ${JSON.stringify([number])}::jsonb or ${pullRequests.refsIssues} @> ${JSON.stringify([number])}::jsonb)`,
          ),
        )
        .limit(1);
      if (naming) return cancel(CANCELLED.openPr);
      const reason = ask.reason ?? 'completed';
      await writer.closeIssue(number, reason, ask.duplicateOf ?? null);
      await keepTook();
      await db
        .update(issues)
        .set({ state: 'closed', stateReason: reason, closedAt: now.toISOString() })
        .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
    }
    return thenBoard(() => moveBoard(DONE_STATUS, (s) => s !== null && s !== DONE_STATUS && s !== TRIAGE_STATUS));
  };

  try {
    if (row.kind === 'reply') return await postReply();
    if (row.kind === 'close' || row.kind === 'reopen') return await closeOrReopen();
    if (row.kind === 'open-issue') return await openIdeaIssue();
    if (row.kind === 'status')
      return await moveStatus(db, writer, repoId, project, row, now, (s, error) => settle(s, { error }), cancel);
    if (row.kind === 'qa')
      return await qaWrite(db, writer, repoId, project, row, (s, error) => settle(s, { error }), cancel);
    if (row.kind === 'review-claim' || row.kind === 'review-release')
      return await reviewClaimWrite(db, writer, repoId, row, now, (s, error) => settle(s, { error }), cancel);
    if (row.kind === 'comment' && row.asLogin) {
      // A claimer's "I'm taking this one.", as them: what GitHub asks of an outside contributor before
      // it assigns them. Only for the claim still waiting for its assignment, and only when GitHub
      // can't assign them yet (the owner's choice): a team member's claim leaves no comment.
      const [claim] = await db.select().from(issueClaims).where(theClaim);
      const [held] = await db
        .select({ state: issues.state, assignees: issues.assignees })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
      const free =
        !!claim &&
        held?.state === 'open' &&
        claimHolds(held.assignees, { number, login: claim.login, at: '', github: 'queued' });
      if (!free) return await cancel(CANCELLED.ended);
      const marker = commentMarker(row.id);
      const since = new Date(Date.parse(iso(row.createdAt)) - 3_600_000).toISOString();
      // Posted already by a try cut short: GitHub may then assign them, so this check comes after.
      const posted = row.attempts > 1 ? await writer.findComment(number, marker, since) : null;
      if (posted) return await settle('done', { url: posted });
      if (await writer.canAssign(number, row.login)) return await cancel(CANCELLED.notNeeded);
      const url = await writer.comment(number, `${row.value ?? ''}\n\n${marker}`, row.asLogin);
      return await settle('done', { url });
    }
    if (row.kind === 'comment') {
      // It says the issue is free for someone to take: not once it is closed, claimed or assigned since
      // (its claimer, about to be unassigned after it, aside).
      const [held] = await db
        .select({ state: issues.state, assignees: issues.assignees })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
      const [claim] = await db.select().from(issueClaims).where(eq(issueClaims.number, number));
      if (held?.state !== 'open') return await cancel(CANCELLED.ended);
      if (claim || held.assignees.some((a) => !same(a, row.login))) return await cancel(CANCELLED.taken);
      // Posted already, by a try a crash or a lost answer cut short: not twice. GitHub's clock filters
      // `since`: an hour's margin for ours.
      const marker = commentMarker(row.id);
      const since = new Date(Date.parse(iso(row.createdAt)) - 3_600_000).toISOString();
      const posted = row.attempts > 1 ? await writer.findComment(number, marker, since) : null;
      const url = posted ?? (await writer.comment(number, `${row.value ?? ''}\n\n${marker}`));
      return await settle('done', { url });
    }
    if (row.kind === 'assign') {
      // Only for a claim still waiting for it, on an issue still open and free for them: GitHub wins.
      const [claim] = await db.select().from(issueClaims).where(theClaim);
      const [held] = await db
        .select({ state: issues.state, assignees: issues.assignees })
        .from(issues)
        .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
      const free =
        !!claim &&
        !!held &&
        held.state === 'open' &&
        claimHolds(held.assignees, { number: number, login: claim.login, at: '', github: 'queued' });
      if (!free) return await cancel(CANCELLED.ended);

      // Always tried: only the assignment's own answer tells the person's case from the App's. GitHub's
      // check answers the App 404 for someone it would take, and refuses an App without Issues write.
      const issue = await writer.assign(number, row.login);
      // GitHub drops an assignee it won't take, without an error: its check then says why.
      const took = issue.assignees?.some((a: { login: string }) => same(a.login, row.login)) ?? false;
      // Its check failing (no answer, a limit) tries the whole write again: an assignment is made once.
      const assignable = took || (await writer.canAssign(number, row.login));
      await db.transaction(async (tx) => {
        await storeIssueRest(tx, repoId, issue);
        await markClaim(tx, took ? 'assigned' : assignable ? 'failed' : 'hub-only');
      });
      if (took) return await settle('done');
      return assignable
        ? await settle('failed', { error: DROPPED })
        : await settle('skipped', { error: NOT_ASSIGNABLE });
    }

    // Only someone the Hub may have assigned: its assign made, or tried and perhaps made before an error.
    const [assign] = await db
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.kind, 'assign'),
          eq(githubWrites.number, number),
          sql`lower(${githubWrites.login}) = ${row.login.toLowerCase()}`,
          lt(githubWrites.id, row.id),
        ),
      )
      .orderBy(desc(githubWrites.id))
      .limit(1);
    if (!assign || !mayHaveBeenMade(assign)) return await cancel(CANCELLED.neverAssigned);
    const issue = await writer.unassign(number, row.login);
    await storeIssueRest(db, repoId, issue);
    return await settle('done');
  } catch (err) {
    if (err instanceof GitHubRateLimitError) {
      // GitHub said when: not a try lost.
      await db
        .update(githubWrites)
        .set({
          state: 'queued',
          error: err.message,
          nextAt: err.until.toISOString(),
          attempts: sql`${githubWrites.attempts} - 1`,
        })
        .where(eq(githubWrites.id, row.id));
      return outcome('queued');
    }
    const status = (err as { status?: number }).status;
    const message = (err as Error).message ?? String(err);
    const error = status ? `${status}: ${message}` : message;
    // GitHub may have opened an issue it didn't answer for: never opened twice by a try again,
    // a planner's Try again is for after they looked (docs/ideas.md).
    if (FINAL.test(error) || row.attempts >= MAX_ATTEMPTS || row.kind === 'open-issue') {
      if (row.kind === 'assign') await markClaim(db, 'failed');
      return settle('failed', { error });
    }
    const wait = BACKOFF_MS[Math.min(row.attempts - 1, BACKOFF_MS.length - 1)] as number;
    return settle('queued', { error, nextAt: new Date(now.getTime() + wait).toISOString() });
  }
}

/**
 * Moves the issue's board Status, if what it moves from still holds: In
 * progress for a claim still holding, from Todo; back to Todo once nobody
 * holds it (no claim, no assignee), from In progress. The board is read
 * from GitHub just before: someone may have moved it since, and the Hub
 * never moves it from anything else.
 */
async function moveStatus(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  project: string,
  row: Row,
  now: Date,
  settle: (state: WriteState, error?: string) => Promise<WriteOutcome>,
  cancel: (why: string) => Promise<WriteOutcome>,
): Promise<WriteOutcome> {
  const number = row.number ?? 0;
  const to = row.value ?? '';
  if (row.follows !== null) return qaBoardMove(db, writer, repoId, project, row, now, settle, cancel);
  const from = MOVES_FROM[to];
  if (!from) return settle('failed', `the Hub moves no issue to "${to}"`);
  const [held] = await db
    .select({ state: issues.state, assignees: issues.assignees })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
  const [claim] = await db.select().from(issueClaims).where(eq(issueClaims.number, number));
  if (held?.state !== 'open') return cancel(CANCELLED.ended);
  if (to === IN_PROGRESS) {
    const holds =
      !!claim &&
      same(claim.login, row.login) &&
      claimHolds(held.assignees, { number: number, login: claim.login, at: '', github: claim.github });
    if (!holds) return cancel(CANCELLED.ended);
  } else {
    if (claim || held.assignees.length) return cancel(CANCELLED.taken);
    // Only what the Hub moved: their In progress, made or perhaps made. Never one a person set.
    const [moved] = await db
      .select()
      .from(githubWrites)
      .where(
        and(
          eq(githubWrites.kind, 'status'),
          eq(githubWrites.value, IN_PROGRESS),
          eq(githubWrites.number, number),
          sql`lower(${githubWrites.login}) = ${row.login.toLowerCase()}`,
          lt(githubWrites.id, row.id),
        ),
      )
      .orderBy(desc(githubWrites.id))
      .limit(1);
    if (!moved || !mayHaveBeenMade(moved)) return cancel(CANCELLED.notMoved);
  }

  const item = await writer.boardItem(number, project);
  if (!item) return cancel(CANCELLED.offBoard);
  if (item.status !== from) return cancel(CANCELLED.moved);
  await writer.setStatus(item, to);
  // As the webhook will have it: the Hub shows the move before it comes back.
  await db
    .update(issues)
    .set({ boardStatus: to, statusSince: now.toISOString() })
    .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
  return settle('done');
}

/**
 * A review claim (#101, PR 11a; docs/writes.md "Review claims"): the
 * reviewer assigned to someone else's open PR, as review-claim.ps1 -Claim
 * does, or taken off it (-Release). A claim goes only while the rules allow
 * it, read again just before (src/domain/review-claims.ts): never another
 * reviewer's PR, nor a re-review held for its previous one; two claims made
 * at once leave the earlier, the later taken back. The claim is kept on the
 * PR at once, and its next read from GitHub confirms it.
 */
async function reviewClaimWrite(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  row: Row,
  now: Date,
  settle: (state: WriteState, error?: string) => Promise<WriteOutcome>,
  cancel: (why: string) => Promise<WriteOutcome>,
): Promise<WriteOutcome> {
  const number = row.number ?? 0;
  const where = and(eq(pullRequests.repoId, repoId), eq(pullRequests.number, number));
  const [pr] = await db
    .select({ state: pullRequests.state, author: pullRequests.authorLogin, claim: pullRequests.reviewClaim })
    .from(pullRequests)
    .where(where);
  if (pr?.state !== 'open') return cancel(CANCELLED.ended);
  /** The claims kept on the PR, `login`'s put in or taken out; and a read from GitHub asked for. */
  const keep = (claims: { login: string; since: string | null }[]) =>
    db
      .update(pullRequests)
      .set({
        ...(pr.claim ? { reviewClaim: { ...pr.claim, claims } } : {}),
        refreshRequestedAt: now.toISOString(),
      })
      .where(where);
  const others = (assignees: { login: string }[] | undefined) =>
    (assignees ?? []).filter((a) => !same(a.login, row.login) && !same(a.login, pr.author ?? ''));
  if (row.kind === 'review-release') {
    await writer.unassign(number, row.login);
    await keep((pr.claim?.claims ?? []).filter((c) => !same(c.login, row.login)));
    return settle('done');
  }
  const refusal = pr.claim
    ? claimRefusal(pr.claim, row.login, now)
    : same(pr.author ?? '', row.login)
      ? 'it is your own PR'
      : null;
  if (refusal) return cancel(refusal);
  const issue = await writer.assign(number, row.login);
  // GitHub leaves off, without an error, someone it won't assign (an outside contributor who never
  // commented, ten assignees already): no claim was made.
  if (!(issue.assignees ?? []).some((a: { login: string }) => same(a.login, row.login))) {
    await db.update(pullRequests).set({ refreshRequestedAt: now.toISOString() }).where(where);
    return settle('failed', NOT_CLAIMED);
  }
  // Two claims made at once (Get-EarlierClaim's case): GitHub's answer has no times, so any other
  // assignee makes this one back off. Two Hubs, or the Hub and the script, at once may both back off:
  // the safe way round.
  const first = others(issue.assignees)[0];
  if (first) {
    await writer.unassign(number, row.login);
    await db.update(pullRequests).set({ refreshRequestedAt: now.toISOString() }).where(where);
    return settle('skipped', `claimed by ${first.login} first`);
  }
  await keep([
    ...(pr.claim?.claims ?? []).filter((c) => !same(c.login, row.login)),
    { login: row.login, since: now.toISOString() },
  ]);
  return settle('done');
}

/** What a `qa` write asks: the QA it names (null: none), and the one the Hub showed when it was asked. */
export interface QaAsk {
  to: string | null;
  from: string | null;
}

/**
 * A planner's QA (docs/writes.md, "A planner's QA"): the board's QA field set
 * to their option, or cleared, and the `qa-assigned` label put on or taken
 * off with it, as the Hub reads a QA's issue (src/widgets/qa.ts). Only from
 * the QA the planner saw, read from the board just before: someone who set
 * another since wins. Sent again after a lost answer, it finds the field set
 * already and does the label alone.
 */
async function qaWrite(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  project: string,
  row: Row,
  settle: (state: WriteState, error?: string) => Promise<WriteOutcome>,
  cancel: (why: string) => Promise<WriteOutcome>,
): Promise<WriteOutcome> {
  const number = row.number ?? 0;
  const ask = JSON.parse(row.value ?? '{}') as Partial<QaAsk>;
  const to = ask.to ?? null;
  const from = ask.from ?? null;
  const where = and(eq(issues.repoId, repoId), eq(issues.number, number));
  const [held] = await db.select({ number: issues.number }).from(issues).where(where);
  if (!held) return cancel(CANCELLED.ended);
  const item = await writer.boardItem(number, project);
  if (!item) return cancel(CANCELLED.offBoard);
  if (!item.qa) return settle('failed', 'the board has no QA field');
  const onBoard = item.qa.value;
  const is = (a: string | null, b: string | null) => (a === null || b === null ? a === b : same(a, b));
  if (!is(onBoard, to)) {
    if (!is(onBoard, from)) return cancel(CANCELLED.qaMoved);
    await writer.setQa(item, to);
  }
  // As the webhook will have it: the Hub shows the QA before it comes back. A new QA's note is theirs to write.
  const qaNow = to === null ? null : (Object.keys(item.qa.options).find((o) => same(o, to)) ?? to);
  const changed = !is(onBoard, to);
  await db
    .update(issues)
    .set({ qa: qaNow, ...(changed ? { qaCommentedAt: null } : {}) })
    .where(where);
  let labels: string[] | null;
  let warning: string | undefined;
  if (to !== null) {
    if (await writer.labelExists(QA_LABEL)) labels = await writer.addLabel(number, QA_LABEL);
    else {
      labels = null;
      warning = NO_QA_LABEL;
    }
  } else labels = await writer.removeLabel(number, QA_LABEL);
  if (labels) await db.update(issues).set({ labels }).where(where);
  return settle('done', warning);
}

/**
 * A QA's report's board move (#101, PR 9a), once its comment is posted: a
 * Fail, or a planner sending a Pass back to the dev (#183), sends an open
 * issue back to Todo; a planner accepting a Pass moves a closed one still
 * waiting for its test to Done. The assignment stays, so no claim or assignee
 * check: the dev who made the fix keeps it. Only from Waiting Review, read
 * from the board just before: a Status someone set since stays.
 */
async function qaBoardMove(
  db: Db,
  writer: GitHubWriter,
  repoId: number,
  project: string,
  row: Row,
  now: Date,
  settle: (state: WriteState, error?: string) => Promise<WriteOutcome>,
  cancel: (why: string) => Promise<WriteOutcome>,
): Promise<WriteOutcome> {
  const number = row.number ?? 0;
  // Todo for an open issue (a Fail), Done for a closed one (a Pass): no other.
  const to = row.value ?? '';
  const wants = to === OFFER_STATUS ? 'open' : to === DONE_STATUS ? 'closed' : null;
  if (!wants) return settle('failed', `a QA's report moves an issue to ${OFFER_STATUS} or ${DONE_STATUS} only`);
  const [report] = await db
    .select({ state: githubWrites.state })
    .from(githubWrites)
    .where(and(eq(githubWrites.id, row.follows ?? 0), eq(githubWrites.kind, 'reply'), eq(githubWrites.number, number)));
  if (report?.state !== 'done') return cancel(CANCELLED.noSummary);
  const [held] = await db
    .select({ state: issues.state })
    .from(issues)
    .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
  if (!held) return cancel(CANCELLED.ended);
  if (held.state !== wants) return cancel(wants === 'open' ? CANCELLED.alreadyClosed : CANCELLED.alreadyOpen);
  const item = await writer.boardItem(number, project);
  if (!item) return cancel(CANCELLED.offBoard);
  if (item.status !== TO_TEST) return cancel(CANCELLED.moved);
  await writer.setStatus(item, to);
  await db
    .update(issues)
    .set({ boardStatus: to, statusSince: now.toISOString() })
    .where(and(eq(issues.repoId, repoId), eq(issues.number, number)));
  return settle('done');
}

/**
 * The kinds each switch turns on (docs/writes.md). `claims`: the
 * assignment, its undoing, and the comment on a quiet claim's release;
 * `status`: the board's Status, and a planner's QA (the board's QA field
 * with its label, the owner's choice); `ideas`: an approved idea's issue.
 */
export const SWITCHED: Record<'claims' | 'status' | 'ideas' | 'issues', WriteKind[]> = {
  claims: ['assign', 'unassign', 'comment', 'review-claim', 'review-release'],
  status: ['status', 'qa'],
  ideas: ['open-issue'],
  issues: ['reply', 'close', 'reopen'],
};

/**
 * A kind switched off never sends what was queued for it: weeks later it
 * could undo what someone did on GitHub since. With the claims off, a
 * claim waiting for its assignment is the Hub's alone, as any claim then;
 * an approved idea waits for the switch (src/ideas/store.ts queueApproved).
 */
export async function abandonQueued(db: Db, on: WriteKind[] = [], now: Date = new Date()) {
  const off = WRITE_KINDS.filter((k) => !on.includes(k));
  if (!off.length) return;
  // An issue left mid-way may be on GitHub: failed, for a planner to check, never queued again by itself.
  if (off.includes('open-issue')) await interruptOpening(db, now);
  await db
    .update(githubWrites)
    .set({ state: 'cancelled', error: CANCELLED.switchedOff, doneAt: now.toISOString() })
    .where(and(inArray(githubWrites.state, ['queued', 'sending']), inArray(githubWrites.kind, off)));
  if (off.includes('assign'))
    await db.update(issueClaims).set({ github: null }).where(eq(issueClaims.github, 'queued'));
}

/** A settled write, as the Team page's history lists it. */
export interface WriteLine {
  at: string;
  by: string;
  text: string;
  state: 'done' | 'skipped' | 'failed';
  /** Done, with something left to see: a close whose board GitHub refused. */
  warn: boolean;
  /** Null for an idea's issue GitHub didn't open. */
  number: number | null;
  /** What it made on GitHub, when it has a page of its own: a comment. */
  url: string | null;
}

/** What a write did, from the asker's side: "got Carla unassigned from #10 on GitHub". */
function whatOf(r: Row): string {
  const who = same(r.login, r.askedBy) ? 'themselves' : r.login;
  if (r.kind === 'assign') return `${who} assigned to #${r.number} on GitHub`;
  if (r.kind === 'unassign') return `${who} unassigned from #${r.number} on GitHub`;
  if (r.kind === 'status') return `#${r.number} moved to ${r.value} on the board`;
  if (r.kind === 'review-claim') return `${who} assigned to #${r.number} on GitHub to claim its review`;
  if (r.kind === 'review-release') return `${who} unassigned from #${r.number} on GitHub, their review claim released`;
  if (r.kind === 'open-issue')
    return r.number === null
      ? `the issue of ${r.login}'s idea opened on GitHub`
      : `#${r.number} opened on GitHub for ${r.login}'s idea`;
  if (r.kind === 'close') {
    const ask = JSON.parse(r.value ?? '{}') as { reason?: string; duplicateOf?: number | null };
    const why =
      ask.reason === 'duplicate'
        ? `as a duplicate of #${ask.duplicateOf}`
        : ask.reason === 'not_planned'
          ? 'as not planned'
          : 'as completed';
    return `#${r.number} closed ${why} on GitHub`;
  }
  if (r.kind === 'reopen') return `#${r.number} reopened on GitHub`;
  if (r.kind === 'qa') {
    const ask = JSON.parse(r.value ?? '{}') as Partial<QaAsk>;
    return ask.to ? `${ask.to} named QA of #${r.number} on GitHub` : `the QA taken off #${r.number} on GitHub`;
  }
  // A QA's report: its verdict from the marker the Hub added under it.
  const verdict = r.kind === 'reply' ? /<!-- aurora-hub qa-report (pass|fail) -->\s*$/.exec(r.value ?? '')?.[1] : null;
  if (verdict && r.asLogin)
    return `a QA report (${verdict === 'pass' ? 'Pass' : 'Fail'}) posted as ${same(r.asLogin, r.askedBy) ? 'themselves' : r.asLogin} on #${r.number} on GitHub`;
  // A reply, or a claimer's line: as them.
  if (r.asLogin)
    return `a comment posted as ${same(r.asLogin, r.askedBy) ? 'themselves' : r.asLogin} on #${r.number} on GitHub`;
  return `a comment posted on #${r.number} on GitHub`;
}

/** The latest settled writes, newest first: what the Hub wrote on GitHub, at whose asking. */
export async function loadWriteLog(db: Db, limit = 20): Promise<WriteLine[]> {
  const rows = await db
    .select()
    .from(githubWrites)
    .where(
      or(
        inArray(githubWrites.state, ['done', 'skipped', 'failed']),
        // A close or a reopen not made after its comment was posted: said, as the comment is there.
        and(
          eq(githubWrites.state, 'cancelled'),
          inArray(githubWrites.kind, ['close', 'reopen']),
          notInArray(githubWrites.error, [CANCELLED.noSummary, CANCELLED.switchedOff]),
        ),
      ),
    )
    .orderBy(desc(githubWrites.doneAt), desc(githubWrites.id))
    .limit(limit);
  return rows.map((r) => {
    // Said by whom asked: "pm got Carla unassigned from #10", "Carla got themselves assigned to #10".
    const what = whatOf(r);
    const state = r.state === 'cancelled' ? 'skipped' : r.state;
    const text =
      state === 'done'
        ? `got ${what}${r.error ? ` (${r.error})` : ''}`
        : state === 'skipped'
          ? `couldn't get ${what}: ${r.error}`
          : `couldn't get ${what} (${r.error})`;
    return {
      at: iso(r.doneAt ?? r.createdAt),
      by: r.askedBy,
      text,
      state: state as WriteLine['state'],
      warn: state === 'done' && !!r.error,
      number: r.number,
      url: r.url ?? null,
    };
  });
}

/** Sends the queue's writes one at a time, waking when one is queued; idle otherwise. */
export class WriteWorker {
  private running = false;
  private wakeUp: (() => void) | null = null;
  /** A wake-up that came while a write was being made: no wait before the next. */
  private woken = false;
  private loop: Promise<void> | null = null;

  constructor(
    private db: Db,
    private writer: GitHubWriter,
    private repoId: () => Promise<number | null>,
    private onWritten: (o: WriteOutcome) => Promise<void> | void = () => {},
    private log: (msg: string, err?: unknown) => void = () => {},
    private idleMs = 15_000,
    private project = DEFAULT_PROJECT,
    private ideas: IdeaIssues = { url: () => null, issueType: null },
  ) {}

  start() {
    this.running = true;
    this.loop = this.run();
  }

  wake() {
    this.woken = true;
    this.wakeUp?.();
  }

  async stop() {
    this.running = false;
    this.wake();
    await this.loop;
  }

  private async run() {
    let requeue = true;
    while (this.running) {
      let done: WriteOutcome | null = null;
      try {
        // At start, and after a failure mid-write: a write left `sending` goes back to the queue,
        // and holds its issue's later ones until it is made.
        if (requeue) await requeueSending(this.db);
        requeue = false;
        const repoId = await this.repoId();
        done =
          repoId === null
            ? null
            : await processWrite(this.db, this.writer, repoId, new Date(), this.project, this.ideas);
        if (done) await this.onWritten(done);
      } catch (e) {
        requeue = true;
        this.log('GitHub write failed', e);
      }
      if (!done && this.running && !this.woken)
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, this.idleMs);
          this.wakeUp = () => {
            clearTimeout(t);
            resolve();
          };
        });
      this.wakeUp = null;
      this.woken = false;
    }
  }
}
