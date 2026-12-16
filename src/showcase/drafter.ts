// Drafts a short title and blurb for each merged PR the Showcase tells of
// on its own (an auto entry), with the Claude API, for the editors to accept
// (docs/showcase.md, "Drafted entries"). Kept in the Hub's database
// (showcase_drafts): nothing reaches GitHub, and a reader sees a draft only
// once an editor has accepted it, as a written entry.
//
// It runs on a timer, not on the webhook: a merge, a description edited
// after it, a PR shown again, or a draft that failed are all picked up the
// same way, a few at a time, the newest merge first. On only with
// `secrets/anthropic_api_key`.
//
// The older releases are drafted when an owner asks (a backfill): one
// Batch API batch, at half price, its results read by the timer once it
// has ended. Every call's tokens are kept (src/showcase/usage.ts).

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { and, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import {
  issues,
  pullRequests,
  releases,
  showcaseBackfills,
  showcaseDrafts,
  showcaseEntryPrs,
  showcaseInTheWorks,
  showcaseRoadmap,
  showcaseUsage,
} from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { RELEASES_SHOWN, readBackTo } from '../widgets/releases.js';
import type { AutoDraft, ReleasePlan, ShowcaseGroup } from '../widgets/showcase.js';
import {
  addTokens,
  type BackfillRun,
  costOf,
  NO_TOKENS,
  type Tokens,
  type UsageKind,
} from '../widgets/showcase-usage.js';
import { findRepoId } from '../widgets/snapshot.js';
import {
  ATTEMPTS_MAX,
  cleanDraft,
  DRAFT_MODEL,
  type DraftCandidate,
  type DraftInput,
  type DraftState,
  draftable,
  draftHash,
  draftPrompt,
  SYSTEM_PROMPT,
  type VoiceExample,
  voiceExamples,
  voiceExamplesFrom,
  waitingForDraft,
} from './draft.js';
import { cleanPlan, PLAN_SYSTEM_PROMPT, type PlanEntry, planEntries, planPrompt, type RawPlan } from './plan.js';
import { saveSuggestion } from './plans.js';
import { loadEntries, loadMarks } from './store.js';
import { recordUsage, tokensOf } from './usage.js';

/**
 * A draft's answer, or why there is none. `outage`: the API couldn't be
 * reached or answered an error (a bad key, overloaded): no attempt is
 * counted, and the round stops; else the answer itself was unusable.
 */
export type Drafted = ({ title: string; blurb: string } | { error: string; outage?: boolean }) & {
  /** The tokens the API counted, for Settings: none when it didn't answer. */
  usage?: Tokens;
};

/** Writes one draft: the Claude API in the Hub, a fake in the tests. */
export type Complete = (input: DraftInput) => Promise<Drafted>;

/** The drafts written at most per round: a release's worth over a few minutes, never a burst. */
const PER_ROUND = 10;
/** How often a round runs. */
const EVERY_MS = 120_000;

const Answer = z.object({ title: z.string(), blurb: z.string() });
const PlanAnswer = z.object({
  headline: z.string(),
  highlights: z.array(z.number()),
  order: z.array(z.number()),
  folds: z.array(z.object({ entries: z.array(z.number()), title: z.string(), blurb: z.string() })),
});

/** A release's plan as the model answers it, or why there is none. */
export type Planned = (RawPlan | { error: string; outage?: boolean }) & { usage?: Tokens };

/** Asks for a release's plan: the Claude API in the Hub, a fake in the tests. */
export type PlanWith = (name: string, entries: readonly PlanEntry[]) => Promise<Planned>;

/** Why a call to the API failed: an outage, or an answer that couldn't be read. */
function failure(err: unknown): { error: string; outage?: boolean } {
  if (err instanceof Anthropic.APIConnectionError) return { error: 'the API could not be reached', outage: true };
  if (err instanceof Anthropic.APIError) return { error: `the API answered ${err.status ?? 'nothing'}`, outage: true };
  // The SDK's own, not the API's: an answer it couldn't read.
  if (err instanceof Anthropic.AnthropicError) return { error: 'the answer could not be read' };
  throw err;
}

/**
 * An answer's JSON in the shape asked for, or why there is none; its
 * tokens either way, as the API bills them all the same.
 */
function readAnswer<T>(
  m: Anthropic.Message,
  format: { parse(content: string): T },
): { value: T; usage?: Tokens } | { error: string; usage?: Tokens } {
  const usage = tokensOf(m.usage);
  if (m.stop_reason === 'refusal') return { error: 'the model declined', usage };
  if (m.stop_reason === 'max_tokens') return { error: 'the answer was cut short', usage };
  const text = m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
  try {
    return { value: format.parse(text), usage };
  } catch {
    // Not the JSON asked for: a refusal in prose, or the wrong shape.
    return { error: 'the answer could not be read', usage };
  }
}

const planFormat = zodOutputFormat(PlanAnswer);

/**
 * A release's plan from the Claude API: an editor waits on it in the
 * page, so a minute at most and no retry. `fetch` for the tests.
 */
export function claudePlan(
  apiKey: string,
  { fetch, timeout = 60_000 }: { fetch?: typeof globalThis.fetch; timeout?: number } = {},
): PlanWith {
  const client = new Anthropic({ apiKey, timeout, maxRetries: 0, fetch });
  return async (name, entries) => {
    try {
      const res = await client.messages.create({
        model: DRAFT_MODEL,
        // Every entry's id in the order, and room to think about them.
        max_tokens: 16000,
        output_config: { effort: 'medium', format: { type: planFormat.type, schema: planFormat.schema } },
        system: PLAN_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: planPrompt(name, entries) }],
      });
      const got = readAnswer(res, planFormat);
      return 'error' in got ? got : { ...got.value, usage: got.usage };
    } catch (err) {
      return failure(err);
    }
  };
}

const answerFormat = zodOutputFormat(Answer);

/** A draft's request: the same for a call and in a batch. */
function draftParams(input: DraftInput) {
  return {
    model: DRAFT_MODEL,
    // Thinking counts in it: room for a little, and the two short fields.
    max_tokens: 4000,
    output_config: { effort: 'low' as const, format: { type: answerFormat.type, schema: answerFormat.schema } },
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user' as const, content: draftPrompt(input) }],
  };
}

/**
 * The Claude API, with the deployment's key. The timer's waits long and
 * retries; an editor's redraft waits on the page, so it gives up sooner.
 * `fetch` for the tests.
 */
export function claudeComplete(
  apiKey: string,
  {
    fetch,
    timeout = 60_000,
    maxRetries = 2,
  }: { fetch?: typeof globalThis.fetch; timeout?: number; maxRetries?: number } = {},
): Complete {
  const client = new Anthropic({ apiKey, timeout, maxRetries, fetch });
  return async (input) => {
    try {
      return drafted(readAnswer(await client.messages.create(draftParams(input)), answerFormat));
    } catch (err) {
      return failure(err);
    }
  };
}

/** A draft's answer, cleaned as an auto blurb is. */
function drafted(got: ReturnType<typeof readAnswer<{ title: string; blurb: string }>>): Drafted {
  if ('error' in got) return got;
  const clean = cleanDraft(got.value);
  return typeof clean === 'string' ? { error: clean, usage: got.usage } : { ...clean, usage: got.usage };
}

/** One draft of a batch: `id` names its PR and the words it was asked for (batchId). */
export interface BatchRequest {
  id: string;
  input: DraftInput;
}

/** A batch's draft, by its request's id. */
export interface BatchResult {
  id: string;
  answer: Drafted;
}

/** The Batch API: the Claude API's in the Hub, a fake in the tests. */
export interface Batches {
  /** Sends the drafts; the batch's id. */
  submit(requests: readonly BatchRequest[]): Promise<string>;
  /** Whether it has ended; `gone` once the API no longer knows it. */
  state(id: string): Promise<'running' | 'ended' | 'gone'>;
  /** Its drafts, once ended, in any order. */
  results(id: string): AsyncIterable<BatchResult>;
}

/** A request's id: the PR, and the start of the hash of the words it was asked for (64 characters at most). */
export const batchId = (number: number, hash: string) => `pr-${number}-${hash.slice(0, 16)}`;
const BATCH_ID = /^pr-(\d+)-([0-9a-f]{16})$/;

/** The Batch API, with the deployment's key. `fetch` for the tests. */
export function claudeBatches(apiKey: string, { fetch }: { fetch?: typeof globalThis.fetch } = {}): Batches {
  // A batch's upload is large and paid: never sent twice, an answer lost on the way meaning a new click.
  const sender = new Anthropic({ apiKey, timeout: 10 * 60_000, maxRetries: 0, fetch });
  const client = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 2, fetch });
  return {
    async submit(requests) {
      const batch = await sender.messages.batches.create({
        requests: requests.map((r) => ({ custom_id: r.id, params: draftParams(r.input) })),
      });
      return batch.id;
    },
    async state(id) {
      try {
        const batch = await client.messages.batches.retrieve(id);
        return batch.processing_status === 'ended' ? 'ended' : 'running';
      } catch (err) {
        if (err instanceof Anthropic.NotFoundError) return 'gone';
        throw err;
      }
    },
    async *results(id) {
      for await (const r of await client.messages.batches.results(id)) {
        if (r.result.type !== 'succeeded') {
          const error =
            r.result.type === 'errored'
              ? 'the API answered an error'
              : r.result.type === 'expired'
                ? 'not drafted within a day'
                : 'canceled';
          yield { id: r.custom_id, answer: { error } };
          continue;
        }
        yield { id: r.custom_id, answer: drafted(readAnswer(r.result.message, answerFormat)) };
      }
    },
  };
}

/**
 * A backfill's draft, roughly: its prompt's characters over 3.5 (English
 * and Markdown run near 4 a token: a little over, not under), and what a
 * draft's answer and its little thinking come to.
 */
const CHARS_PER_TOKEN = 3.5;
const OUTPUT_PER_DRAFT = 400;

/** A batch whose sending can't be known to have failed: the owner checks before paying for another. */
const MAYBE = "check Anthropic's console before starting another";

/** A start that stopped before its batch was sent (the Hub restarted): its slot freed after this. */
const UNSENT_MS = 30 * 60_000;
/**
 * A batch that can't be read this long after it started (it ends within a
 * day, its results kept 29): given up, the slot freed.
 */
const UNREADABLE_MS = 3 * 24 * 3_600_000;
/** The timer checks the older releases' drafts kept (backfilled, redrafted) every this many rounds: an hour. */
const KEPT_EVERY = 30;
/** The drafts whose tokens were kept that make the estimate theirs, not CHARS_PER_TOKEN's. */
const MEASURED_MIN = 5;

export interface DrafterOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  complete: Complete;
  /** An editor's redraft, waited on in the page: `complete` when not given. */
  redraftWith?: Complete;
  /** A release's plan an editor asks for: none, no plans. */
  planWith?: PlanWith;
  /** The Batch API, for an owner's backfill of the older releases: none, no backfill. */
  batches?: Batches;
  /** The model the drafts are written with, kept with each. */
  model?: string;
  onError?: (msg: string, err: unknown) => void;
  onDrafted?: (n: number) => void;
}

export class ShowcaseDrafter {
  private timers: NodeJS.Timeout[] = [];
  private running: Promise<number> | null = null;
  /** The timer's rounds: every KEPT_EVERY one checks the older releases' drafts kept too. */
  private rounds = 0;

  constructor(private readonly o: DrafterOptions) {}

  start() {
    const tick = () => void this.round().catch((err) => this.o.onError?.('showcase drafts failed', err));
    this.timers = [setInterval(tick, EVERY_MS), setTimeout(tick, 5_000)];
    for (const t of this.timers) t.unref();
  }

  /** Stops the timer, and waits for a round under way: the database is closed after. */
  async stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
    await this.running?.catch(() => undefined);
  }

  /**
   * One round: reads a backfill's drafts once its batch has ended, then
   * drafts the PRs waiting, PER_ROUND at most; the number the timer drafted.
   * One round at a time.
   */
  round(now = new Date()): Promise<number> {
    this.running ??= this.pollBackfill(now)
      .catch((err) => this.o.onError?.('the showcase backfill could not be read', err))
      .then(() => this.draftWaiting(now))
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  /** Keeps a call's tokens for Settings; a failure to keep them never fails the draft. */
  private async used(kind: UsageKind, usage: Tokens | undefined, now: Date, calls = 1) {
    if (!usage) return;
    await recordUsage(this.o.db, kind, this.o.model ?? DRAFT_MODEL, usage, now, calls).catch((err) =>
      this.o.onError?.('showcase usage not kept', err),
    );
  }

  /**
   * Drafts one PR again at an editor's ask, with their hint: kept as its
   * draft once it is good, the one before kept otherwise. Not counted as an
   * attempt, and the timer leaves it as it is until the PR's words change.
   */
  async redraft(number: number, hint: string | null, by: string, now = new Date()): Promise<Redrafted> {
    const model = this.o.model ?? DRAFT_MODEL;
    // Any merged PR the page shows, the older releases' too: not only the timer's.
    const { candidates, told, marks } = await this.load({ only: [number] });
    const p = candidates.find((c) => c.number === number);
    if (!p) return 'missing';
    if (!draftable(p, told, marks)) return 'not auto';
    const examples = await this.examples();
    let answer: Drafted;
    try {
      answer = await (this.o.redraftWith ?? this.o.complete)({ ...p, hint, examples });
    } catch (err) {
      this.o.onError?.(`no draft for #${number}`, err);
      answer = { error: 'drafting failed', outage: true };
    }
    await this.used('redraft', answer.usage, now);
    if ('error' in answer) return { error: answer.error };
    const row = {
      state: 'drafted' as const,
      title: answer.title,
      blurb: answer.blurb,
      model,
      error: null,
      attempts: 0,
      hint: hint?.trim() || null,
      by: by.toLowerCase(),
      inputHash: draftHash(p, model),
      at: now.toISOString(),
    };
    await this.o.db
      .insert(showcaseDrafts)
      .values({ prNumber: number, ...row })
      .onConflictDoUpdate({ target: showcaseDrafts.prNumber, set: row });
    return { title: row.title, blurb: row.blurb, hint: row.hint, by: row.by };
  }

  /**
   * Asks for a release's plan, from its entries as an editor sees them
   * (`g`), and keeps it as its suggestion; the plan accepted stays.
   */
  async planRelease(
    g: ShowcaseGroup,
    by: string,
    now?: Date,
  ): Promise<ReleasePlan | 'empty' | 'off' | { error: string }> {
    if (!this.o.planWith) return 'off';
    const entries = planEntries(g);
    if (!entries.length) return 'empty';
    let answer: Planned;
    try {
      answer = await this.o.planWith(g.tag ? g.name?.trim() || g.tag : 'the next release', entries);
    } catch (err) {
      this.o.onError?.(`no plan for ${g.tag ?? 'the next release'}`, err);
      return { error: 'planning failed' };
    }
    await this.used('plan', answer.usage, now ?? new Date());
    if ('error' in answer && typeof answer.error === 'string') return { error: answer.error };
    const plan = cleanPlan(answer as RawPlan, entries);
    if (typeof plan === 'string') return { error: plan };
    // Stamped as it is kept, not as it was asked: a plan used meanwhile is older than it.
    await saveSuggestion(this.o.db, g.planKey, plan, by, now ?? new Date());
    return plan;
  }

  /**
   * The auto entries of the releases older than those the timer drafts,
   * with no draft of their words now: a backfill's, the newest merge first.
   */
  private async older(): Promise<DraftCandidate[]> {
    const model = this.o.model ?? DRAFT_MODEL;
    const { candidates, told, marks, drafts } = await this.load({ older: true });
    return candidates
      .filter((p) => {
        if (!draftable(p, told, marks)) return false;
        // Any draft of its words now, drafted or failed (a batch's paid answer that was no draft,
        // or the timer's): not sent again, paid again, until its words change.
        const d = drafts.get(p.number);
        return d?.inputHash !== draftHash(p, model);
      })
      .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  }

  /** The backfill under way, or the last one. */
  async lastBackfill(): Promise<BackfillRun | null> {
    const [row] = await this.o.db.select().from(showcaseBackfills).orderBy(sql`${showcaseBackfills.id} desc`).limit(1);
    if (!row) return null;
    return {
      state: row.state,
      prs: row.prs,
      drafted: row.drafted,
      failed: row.failed,
      error: row.error,
      by: row.by,
      startedAt: iso(row.startedAt),
      endedAt: row.endedAt ? iso(row.endedAt) : null,
    };
  }

  /**
   * What a backfill would draft, and its cost through the Batch API,
   * roughly (null with no price listed); null when the Hub has no Batch API.
   * From the timer's drafts' own tokens once it has kept a few, else from
   * the prompts' length.
   */
  async backfillOverview(): Promise<{ waiting: number; estimate: number | null } | null> {
    if (!this.o.batches) return null;
    const model = this.o.model ?? DRAFT_MODEL;
    const waiting = await this.older();
    if (!waiting.length) return { waiting: 0, estimate: 0 };
    const [measured] = await this.o.db
      .select({
        calls: sql<number>`coalesce(sum(${showcaseUsage.calls}), 0)::int`,
        input: sql<number>`coalesce(sum(${showcaseUsage.inputTokens} + ${showcaseUsage.cacheReadTokens} + ${showcaseUsage.cacheWriteTokens}), 0)::float8`,
        output: sql<number>`coalesce(sum(${showcaseUsage.outputTokens}), 0)::float8`,
      })
      .from(showcaseUsage)
      .where(and(eq(showcaseUsage.kind, 'draft'), eq(showcaseUsage.model, model)));
    let tokens: Tokens;
    if (measured && measured.calls >= MEASURED_MIN) {
      const n = waiting.length / measured.calls;
      tokens = { input: measured.input * n, output: measured.output * n, cacheRead: 0, cacheWrite: 0 };
    } else {
      const examples = await this.examples();
      let chars = 0;
      for (const p of waiting) chars += SYSTEM_PROMPT.length + draftPrompt({ ...p, examples }).length;
      tokens = {
        input: Math.ceil(chars / CHARS_PER_TOKEN),
        output: waiting.length * OUTPUT_PER_DRAFT,
        cacheRead: 0,
        cacheWrite: 0,
      };
    }
    return { waiting: waiting.length, estimate: costOf(model, tokens, true) };
  }

  /**
   * Sends the older releases' auto entries with no draft in one batch, at
   * an owner's ask: one at a time. Its drafts are read by a later round.
   */
  async startBackfill(
    by: string,
    now = new Date(),
  ): Promise<{ prs: number } | 'off' | 'running' | 'none' | { error: string }> {
    const { db, batches } = this.o;
    if (!batches) return 'off';
    const model = this.o.model ?? DRAFT_MODEL;
    const waiting = await this.older();
    if (!waiting.length) return 'none';
    // The slot first (one running at most, a unique index), the batch after: two owners at once send one.
    const [row] = await db
      .insert(showcaseBackfills)
      .values({
        batchId: '',
        state: 'running',
        prs: waiting.length,
        by: by.toLowerCase(),
        startedAt: now.toISOString(),
      })
      .onConflictDoNothing()
      .returning({ id: showcaseBackfills.id });
    if (!row) return 'running';
    const slot = and(eq(showcaseBackfills.id, row.id), eq(showcaseBackfills.state, 'running'));
    const examples = await this.examples();
    let id: string;
    try {
      id = await batches.submit(
        waiting.map((p) => ({ id: batchId(p.number, draftHash(p, model)), input: { ...p, examples } })),
      );
    } catch (err) {
      this.o.onError?.('the showcase backfill was not sent', err);
      // The API's answer lost on the way (a cut connection, the timeout): the batch may exist, and be billed.
      const error =
        err instanceof Anthropic.APIConnectionError
          ? `no answer: the batch may have been sent, ${MAYBE}`
          : err instanceof Anthropic.AnthropicError
            ? failure(err).error
            : 'the batch could not be sent';
      await db.update(showcaseBackfills).set({ state: 'failed', error, endedAt: new Date().toISOString() }).where(slot);
      return { error };
    }
    const kept = await db
      .update(showcaseBackfills)
      .set({ batchId: id })
      .where(slot)
      .returning({ id: showcaseBackfills.id });
    // Sent after its slot was given up as never sent: nothing will read it.
    if (!kept.length) this.o.onError?.(`showcase backfill ${id} sent too late: its drafts won't be read`, null);
    return { prs: waiting.length };
  }

  /**
   * The backfill under way: once its batch has ended, keeps its drafts of
   * words the PRs still have, of entries still auto, never over a draft
   * written since. All its results are read before any is kept, and kept
   * at once with its tokens and its end: a failure midway leaves it all
   * for the next round. One that can't be read for days is given up.
   */
  private async pollBackfill(now: Date) {
    const { db, batches } = this.o;
    const [row] = await db.select().from(showcaseBackfills).where(eq(showcaseBackfills.state, 'running'));
    if (!row || !batches) return;
    const age = now.getTime() - new Date(iso(row.startedAt)).getTime();
    const end = (
      on: Db,
      set: { state: 'ended' | 'failed'; drafted?: number; failed?: number; error?: string },
      unsent = false,
    ) =>
      on
        .update(showcaseBackfills)
        .set({ ...set, endedAt: now.toISOString() })
        .where(
          and(
            eq(showcaseBackfills.id, row.id),
            eq(showcaseBackfills.state, 'running'),
            // A batch id stored meanwhile: it was sent after all.
            unsent ? eq(showcaseBackfills.batchId, '') : undefined,
          ),
        );
    if (!row.batchId) {
      // A start that stopped before its batch was sent (the Hub restarted): the slot freed.
      if (age >= UNSENT_MS)
        await end(db, { state: 'failed', error: `stopped while sending: it may have been sent, ${MAYBE}` }, true);
      return;
    }
    const results: { number: number; prefix: string; answer: Drafted }[] = [];
    try {
      const state = await batches.state(row.batchId);
      if (state === 'running') return;
      if (state === 'gone') {
        await end(db, { state: 'failed', error: 'the API no longer knows the batch' });
        return;
      }
      for await (const r of batches.results(row.batchId)) {
        const m = BATCH_ID.exec(r.id);
        if (m) results.push({ number: Number(m[1]), prefix: m[2] as string, answer: r.answer });
      }
    } catch (err) {
      if (err instanceof Anthropic.NotFoundError) {
        await end(db, { state: 'failed', error: 'the API no longer has its drafts' });
        return;
      }
      if (age < UNREADABLE_MS) throw err;
      this.o.onError?.('the showcase backfill could not be read: given up', err);
      await end(db, { state: 'failed', error: 'its drafts could not be read' });
      return;
    }
    let usage: Tokens = NO_TOKENS;
    let calls = 0;
    let failed = Math.max(0, row.prs - results.length);
    for (const { answer } of results) {
      if (answer.usage) {
        calls++;
        usage = addTokens(usage, answer.usage);
      }
      if ('error' in answer) failed++;
    }
    let drafted: number;
    try {
      drafted = await this.keepBackfill(row, results, failed, usage, calls, now);
    } catch (err) {
      // Kept for days and still failing: given up, so the slot isn't held for ever.
      if (age < UNREADABLE_MS) throw err;
      this.o.onError?.('the showcase backfill could not be kept: given up', err);
      await end(db, { state: 'failed', error: 'its drafts could not be kept' });
      return;
    }
    if (drafted) this.o.onDrafted?.(drafted);
  }

  /**
   * A backfill's drafts kept, with its tokens and its end, all at once:
   * of words the PRs still have, of entries still auto, never over a draft
   * written since. An answer the API billed that is no draft (declined,
   * cut short, unreadable) is kept as failed, out of the timer's retries,
   * so the next backfill doesn't pay for it again; one it didn't bill
   * (errored, expired, canceled) leaves nothing, to be sent again. The
   * number kept.
   */
  private async keepBackfill(
    row: { id: number },
    results: readonly { number: number; prefix: string; answer: Drafted }[],
    failed: number,
    usage: Tokens,
    calls: number,
    now: Date,
  ): Promise<number> {
    const { db } = this.o;
    const model = this.o.model ?? DRAFT_MODEL;
    const { candidates, told, marks } = await this.load({ only: results.map((r) => r.number) });
    const byNumber = new Map(candidates.map((p) => [p.number, p] as const));
    return db.transaction(async (tx) => {
      let kept = 0;
      for (const { number, prefix, answer } of results) {
        if ('error' in answer && !answer.usage) continue;
        const p = byNumber.get(number);
        // Its words changed, or it was written, folded or hidden since: this draft is of nothing shown.
        if (!p || !draftable(p, told, marks)) continue;
        const hash = draftHash(p, model);
        if (hash.slice(0, 16) !== prefix) continue;
        const set =
          'error' in answer
            ? {
                state: 'failed' as const,
                title: '',
                blurb: '',
                model,
                error: answer.error,
                // Not tried again by the timer either, at full price: an editor's Redraft is the way.
                attempts: ATTEMPTS_MAX,
                hint: null,
                by: null,
                inputHash: hash,
                at: now.toISOString(),
              }
            : {
                state: 'drafted' as const,
                title: answer.title,
                blurb: answer.blurb,
                model,
                error: null,
                attempts: 0,
                hint: null,
                by: null,
                inputHash: hash,
                at: now.toISOString(),
              };
        const rows = await tx
          .insert(showcaseDrafts)
          .values({ prNumber: number, ...set })
          .onConflictDoUpdate({
            target: showcaseDrafts.prNumber,
            set,
            // An editor's redraft stays, and so does a draft of these words the timer wrote meanwhile.
            setWhere: and(
              isNull(showcaseDrafts.by),
              or(ne(showcaseDrafts.state, 'drafted'), ne(showcaseDrafts.inputHash, hash)),
            ),
          })
          .returning({ n: showcaseDrafts.prNumber });
        if (set.state === 'drafted') kept += rows.length;
      }
      if (calls) await recordUsage(tx, 'backfill', model, usage, now, calls);
      await tx
        .update(showcaseBackfills)
        .set({ state: 'ended', drafted: kept, failed, endedAt: now.toISOString() })
        .where(and(eq(showcaseBackfills.id, row.id), eq(showcaseBackfills.state, 'running')));
      return kept;
    });
  }

  private async draftWaiting(now: Date): Promise<number> {
    const model = this.o.model ?? DRAFT_MODEL;
    const kept = this.rounds++ % KEPT_EVERY === 0;
    const waiting = (await this.waiting(now, model, kept)).slice(0, PER_ROUND);
    // Read once a round: the same voice for every draft of it.
    const examples = waiting.length ? await this.examples() : [];
    let drafted = 0;
    for (const p of waiting) {
      const hash = draftHash(p, model);
      let answer: Drafted;
      try {
        answer = await this.o.complete({ ...p, examples });
      } catch (err) {
        // Not the API's answer: kept as an outage, so this PR doesn't come first again at once.
        this.o.onError?.(`no draft for #${p.number}`, err);
        answer = { error: 'drafting failed', outage: true };
      }
      await this.used('draft', answer.usage, now);
      if ('error' in answer) {
        const counted = !answer.outage;
        await this.o.db
          .insert(showcaseDrafts)
          .values({
            prNumber: p.number,
            inputHash: hash,
            state: 'failed',
            model,
            error: answer.error,
            attempts: counted ? 1 : 0,
            at: now.toISOString(),
          })
          .onConflictDoUpdate({
            target: showcaseDrafts.prNumber,
            set: {
              state: 'failed',
              title: '',
              blurb: '',
              error: answer.error,
              model,
              at: now.toISOString(),
              attempts: sqlAttempts(hash, counted),
              inputHash: hash,
              hint: null,
              by: null,
            },
            // An editor's redraft saved while this round waited on the API stays.
            setWhere: isNull(showcaseDrafts.by),
          });
        if (answer.outage) {
          // The API is down or the key is wrong: the next PRs would fail the same way.
          this.o.onError?.(`showcase drafts paused for a round: ${answer.error}`, null);
          break;
        }
        this.o.onError?.(`no draft for #${p.number}: ${answer.error}`, null);
        continue;
      }
      const row = {
        state: 'drafted' as const,
        title: answer.title,
        blurb: answer.blurb,
        model,
        error: null,
        hint: null,
        by: null,
      };
      await this.o.db
        .insert(showcaseDrafts)
        .values({ prNumber: p.number, inputHash: hash, attempts: 0, at: now.toISOString(), ...row })
        .onConflictDoUpdate({
          target: showcaseDrafts.prNumber,
          set: { ...row, inputHash: hash, attempts: 0, at: now.toISOString() },
          setWhere: isNull(showcaseDrafts.by),
        });
      drafted++;
    }
    if (drafted) this.o.onDrafted?.(drafted);
    return drafted;
  }

  /** The editors' voice (voiceExamples): their last written entries, with their PRs' titles. */
  private async examples(): Promise<VoiceExample[]> {
    const { db } = this.o;
    const repoId = await findRepoId(db, this.o.repo.owner, this.o.repo.name);
    if (repoId == null) return [];
    const [entries, drafted] = await Promise.all([loadEntries(db), loadDrafts(db)]);
    const recent = voiceExamplesFrom(entries, drafted);
    const numbers = [...new Set(recent.flatMap((e) => e.prs))];
    const titles = new Map(
      numbers.length
        ? (
            await db
              .select({ number: pullRequests.number, title: pullRequests.title })
              .from(pullRequests)
              .where(and(eq(pullRequests.repoId, repoId), inArray(pullRequests.number, numbers)))
          ).map((r) => [r.number, r.title] as const)
        : [],
    );
    return voiceExamples(recent, titles);
  }

  /** The PRs of the Showcase's releases waiting for a draft. */
  private async waiting(now: Date, model: string, kept: boolean): Promise<DraftCandidate[]> {
    const { db } = this.o;
    const { candidates, told, marks, drafts } = await this.load({ kept });
    // A draft of words the PR no longer has is never offered: gone until drafted again. A failed one
    // goes too, so an older release's PR leaves the kept round and waits for the next batch, as a
    // dropped draft does, rather than being retried at full price every hour.
    const stale = candidates.flatMap((p) => {
      const d = drafts.get(p.number);
      return d && d.inputHash !== draftHash(p, model) ? [{ n: p.number, hash: d.inputHash }] : [];
    });
    // Only the row as read: a redraft saved meanwhile is of the PR's words now.
    if (stale.length)
      await db
        .delete(showcaseDrafts)
        .where(or(...stale.map((s) => and(eq(showcaseDrafts.prNumber, s.n), eq(showcaseDrafts.inputHash, s.hash)))));
    return waitingForDraft(candidates, told, marks, drafts, now, model);
  }

  /**
   * The merged PRs of the releases the Showcase shows first, and with
   * `kept` those with a draft kept (an older release's, redrafted or
   * backfilled: kept up to date too, thousands after a backfill, so not
   * every round); or the PRs `only`; or those of the releases `older` than
   * the ones it shows first. With what they need, and what is kept of them.
   */
  private async load({ only, older, kept: withKept }: { only?: number[]; older?: boolean; kept?: boolean } = {}) {
    const { db } = this.o;
    const repoId = await findRepoId(db, this.o.repo.owner, this.o.repo.name);
    if (repoId == null)
      return { candidates: [], told: new Set<number>(), marks: new Map(), drafts: new Map<number, DraftState>() };
    const rels = (
      await db
        .select({
          tag: releases.tag,
          name: releases.name,
          url: releases.url,
          prerelease: releases.prerelease,
          publishedAt: releases.publishedAt,
        })
        .from(releases)
        .where(and(eq(releases.repoId, repoId), eq(releases.draft, false), isNotNull(releases.publishedAt)))
    ).map((r) => ({ ...r, publishedAt: r.publishedAt ? iso(r.publishedAt) : null }));
    // The releases the Showcase shows first, and what merged since.
    const back = readBackTo(rels, RELEASES_SHOWN);
    const drafts = new Map(
      (await db.select().from(showcaseDrafts)).map(
        (d) =>
          [
            d.prNumber,
            { inputHash: d.inputHash, state: d.state, attempts: d.attempts, at: iso(d.at) } satisfies DraftState,
          ] as const,
      ),
    );
    if (older && !back) return { candidates: [], told: new Set<number>(), marks: new Map(), drafts };
    const kept = db.select({ n: showcaseDrafts.prNumber }).from(showcaseDrafts);
    const which =
      only !== undefined
        ? inArray(pullRequests.number, only)
        : older && back
          ? lt(pullRequests.mergedAt, back)
          : back
            ? withKept
              ? or(gte(pullRequests.mergedAt, back), inArray(pullRequests.number, kept))
              : gte(pullRequests.mergedAt, back)
            : undefined;
    const rows = await db
      .select({
        number: pullRequests.number,
        title: pullRequests.title,
        body: pullRequests.body,
        labels: pullRequests.labels,
        author: pullRequests.authorLogin,
        authorType: pullRequests.authorType,
        mergedAt: pullRequests.mergedAt,
        closesIssues: pullRequests.closesIssues,
        refsIssues: pullRequests.refsIssues,
      })
      .from(pullRequests)
      .where(
        and(eq(pullRequests.repoId, repoId), eq(pullRequests.state, 'merged'), isNotNull(pullRequests.mergedAt), which),
      );
    const merged = rows.filter((p) => !isBot({ bots: this.o.bots }, p.author, p.authorType));
    const issueNumbers = [...new Set(merged.flatMap((p) => [...p.closesIssues, ...p.refsIssues]))];
    const titles = new Map(
      issueNumbers.length
        ? (
            await db
              .select({ number: issues.number, title: issues.title })
              .from(issues)
              .where(and(eq(issues.repoId, repoId), inArray(issues.number, issueNumbers)))
          ).map((i) => [i.number, i.title] as const)
        : [],
    );
    const candidates = merged.map(
      (p): DraftCandidate => ({
        number: p.number,
        title: p.title,
        body: p.body,
        labels: p.labels,
        issues: [...new Set([...p.closesIssues, ...p.refsIssues])]
          .map((n) => titles.get(n))
          .filter((t): t is string => !!t),
        mergedAt: iso(p.mergedAt as string),
      }),
    );
    const told = new Set((await db.select({ n: showcaseEntryPrs.prNumber }).from(showcaseEntryPrs)).map((r) => r.n));
    // A PR naming a roadmap issue reads in the roadmap's words: no draft would show.
    const onRoadmap = new Set(
      (await db.select({ n: showcaseRoadmap.issueNumber }).from(showcaseRoadmap)).map((r) => r.n),
    );
    for (const p of merged) if ([...p.closesIssues, ...p.refsIssues].some((n) => onRoadmap.has(n))) told.add(p.number);
    // A PR In the works reads in the editors' words too.
    for (const { n } of await db.select({ n: showcaseInTheWorks.prNumber }).from(showcaseInTheWorks)) told.add(n);
    return { candidates, told, marks: await loadMarks(db), drafts };
  }
}

/** A redraft: the new draft, or why there is none. */
export type Redrafted =
  | { title: string; blurb: string; hint: string | null; by: string }
  /** Not a merged PR of the releases the Showcase shows first. */
  | 'missing'
  /** Told by a written entry, hidden, or internal: no auto entry. */
  | 'not auto'
  | { error: string };

/**
 * The attempts after a failure, counted for one input: a new input starts
 * again. An outage isn't the answer's fault: not counted.
 */
function sqlAttempts(hash: string, counted: boolean) {
  const add = counted ? 1 : 0;
  return sql`case when ${showcaseDrafts.inputHash} = ${hash} then ${showcaseDrafts.attempts} + ${add} else ${add} end`;
}

/** The drafts written, by PR: the editors' to accept. */
export async function loadDrafts(db: Db): Promise<Map<number, AutoDraft>> {
  const rows = await db
    .select({
      prNumber: showcaseDrafts.prNumber,
      title: showcaseDrafts.title,
      blurb: showcaseDrafts.blurb,
      hint: showcaseDrafts.hint,
      by: showcaseDrafts.by,
    })
    .from(showcaseDrafts)
    .where(eq(showcaseDrafts.state, 'drafted'));
  return new Map(rows.map((r) => [r.prNumber, { title: r.title, blurb: r.blurb, hint: r.hint, by: r.by }]));
}
