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

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { and, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests, releases, showcaseDrafts, showcaseEntryPrs, showcaseRoadmap } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { RELEASES_SHOWN, readBackTo } from '../widgets/releases.js';
import type { AutoDraft, ReleasePlan, ShowcaseGroup } from '../widgets/showcase.js';
import { findRepoId } from '../widgets/snapshot.js';
import {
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

/**
 * A draft's answer, or why there is none. `outage`: the API couldn't be
 * reached or answered an error (a bad key, overloaded): no attempt is
 * counted, and the round stops; else the answer itself was unusable.
 */
export type Drafted = { title: string; blurb: string } | { error: string; outage?: boolean };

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
export type Planned = RawPlan | { error: string; outage?: boolean };

/** Asks for a release's plan: the Claude API in the Hub, a fake in the tests. */
export type PlanWith = (name: string, entries: readonly PlanEntry[]) => Promise<Planned>;

/** Why a call to the API failed: an outage, or an answer that couldn't be read. */
function failure(err: unknown): { error: string; outage?: boolean } {
  if (err instanceof Anthropic.APIConnectionError) return { error: 'the API could not be reached', outage: true };
  if (err instanceof Anthropic.APIError) return { error: `the API answered ${err.status ?? 'nothing'}`, outage: true };
  // The SDK's own: the answer isn't the JSON asked for (a refusal in prose, an answer cut short).
  if (err instanceof Anthropic.AnthropicError) return { error: 'the answer could not be read' };
  throw err;
}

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
      const res = await client.messages.parse({
        model: DRAFT_MODEL,
        // Every entry's id in the order, and room to think about them.
        max_tokens: 16000,
        output_config: { effort: 'medium', format: zodOutputFormat(PlanAnswer) },
        system: PLAN_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: planPrompt(name, entries) }],
      });
      if (res.stop_reason === 'refusal') return { error: 'the model declined' };
      if (res.stop_reason === 'max_tokens') return { error: 'the answer was cut short' };
      return res.parsed_output ?? { error: 'no answer' };
    } catch (err) {
      return failure(err);
    }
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
      const res = await client.messages.parse({
        model: DRAFT_MODEL,
        // Thinking counts in it: room for a little, and the two short fields.
        max_tokens: 4000,
        output_config: { effort: 'low', format: zodOutputFormat(Answer) },
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: draftPrompt(input) }],
      });
      if (res.stop_reason === 'refusal') return { error: 'the model declined' };
      if (res.stop_reason === 'max_tokens') return { error: 'the answer was cut short' };
      const clean = cleanDraft(res.parsed_output);
      return typeof clean === 'string' ? { error: clean } : clean;
    } catch (err) {
      return failure(err);
    }
  };
}

export interface DrafterOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  complete: Complete;
  /** An editor's redraft, waited on in the page: `complete` when not given. */
  redraftWith?: Complete;
  /** A release's plan an editor asks for: none, no plans. */
  planWith?: PlanWith;
  /** The model the drafts are written with, kept with each. */
  model?: string;
  onError?: (msg: string, err: unknown) => void;
  onDrafted?: (n: number) => void;
}

export class ShowcaseDrafter {
  private timers: NodeJS.Timeout[] = [];
  private running: Promise<number> | null = null;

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

  /** One round: drafts the PRs waiting, PER_ROUND at most; the number drafted. One round at a time. */
  round(now = new Date()): Promise<number> {
    this.running ??= this.draftWaiting(now).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /**
   * Drafts one PR again at an editor's ask, with their hint: kept as its
   * draft once it is good, the one before kept otherwise. Not counted as an
   * attempt, and the timer leaves it as it is until the PR's words change.
   */
  async redraft(number: number, hint: string | null, by: string, now = new Date()): Promise<Redrafted> {
    const model = this.o.model ?? DRAFT_MODEL;
    // Any merged PR the page shows, the older releases' too: not only the timer's.
    const { candidates, told, marks } = await this.load(number);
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
    if ('error' in answer && typeof answer.error === 'string') return { error: answer.error };
    const plan = cleanPlan(answer as RawPlan, entries);
    if (typeof plan === 'string') return { error: plan };
    // Stamped as it is kept, not as it was asked: a plan used meanwhile is older than it.
    await saveSuggestion(this.o.db, g.planKey, plan, by, now ?? new Date());
    return plan;
  }

  private async draftWaiting(now: Date): Promise<number> {
    const model = this.o.model ?? DRAFT_MODEL;
    const waiting = (await this.waiting(now, model)).slice(0, PER_ROUND);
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
  private async waiting(now: Date, model: string): Promise<DraftCandidate[]> {
    const { db } = this.o;
    const { candidates, told, marks, drafts } = await this.load();
    // A draft of words the PR no longer has is never offered: gone until drafted again.
    const stale = candidates.flatMap((p) => {
      const d = drafts.get(p.number);
      return d?.state === 'drafted' && d.inputHash !== draftHash(p, model) ? [{ n: p.number, hash: d.inputHash }] : [];
    });
    // Only the row as read: a redraft saved meanwhile is of the PR's words now.
    if (stale.length)
      await db
        .delete(showcaseDrafts)
        .where(or(...stale.map((s) => and(eq(showcaseDrafts.prNumber, s.n), eq(showcaseDrafts.inputHash, s.hash)))));
    return waitingForDraft(candidates, told, marks, drafts, now, model);
  }

  /**
   * The merged PRs of the releases the Showcase shows first and those with
   * a draft kept (a redraft of an older release's: kept up to date too), or
   * the PR `only`; with what they need, and what is kept of them.
   */
  private async load(only?: number) {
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
    const which =
      only !== undefined
        ? eq(pullRequests.number, only)
        : back
          ? drafts.size
            ? or(gte(pullRequests.mergedAt, back), inArray(pullRequests.number, [...drafts.keys()]))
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
