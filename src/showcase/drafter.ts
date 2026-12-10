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
import { and, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { isBot } from '../config/config.js';
import type { Db } from '../db/client.js';
import { issues, pullRequests, releases, showcaseDrafts, showcaseEntryPrs } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { RELEASES_SHOWN, readBackTo } from '../widgets/releases.js';
import { findRepoId } from '../widgets/snapshot.js';
import {
  cleanDraft,
  DRAFT_MODEL,
  type DraftCandidate,
  type DraftInput,
  type DraftState,
  draftHash,
  draftPrompt,
  SYSTEM_PROMPT,
  waitingForDraft,
} from './draft.js';
import { loadMarks } from './store.js';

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

/** The Claude API, with the deployment's key; `fetch` for the tests. */
export function claudeComplete(apiKey: string, fetch?: typeof globalThis.fetch): Complete {
  const client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2, fetch });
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
      if (err instanceof Anthropic.APIConnectionError) return { error: 'the API could not be reached', outage: true };
      if (err instanceof Anthropic.APIError)
        return { error: `the API answered ${err.status ?? 'nothing'}`, outage: true };
      // The SDK's own: the answer isn't the JSON asked for (a refusal in prose, an answer cut short).
      if (err instanceof Anthropic.AnthropicError) return { error: 'the answer could not be read' };
      throw err;
    }
  };
}

export interface DrafterOptions {
  db: Db;
  repo: { owner: string; name: string };
  bots: string[];
  complete: Complete;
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

  private async draftWaiting(now: Date): Promise<number> {
    const model = this.o.model ?? DRAFT_MODEL;
    const waiting = (await this.waiting(now, model)).slice(0, PER_ROUND);
    let drafted = 0;
    for (const p of waiting) {
      const hash = draftHash(p, model);
      let answer: Drafted;
      try {
        answer = await this.o.complete(p);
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
            },
          });
        if (answer.outage) {
          // The API is down or the key is wrong: the next PRs would fail the same way.
          this.o.onError?.(`showcase drafts paused for a round: ${answer.error}`, null);
          break;
        }
        this.o.onError?.(`no draft for #${p.number}: ${answer.error}`, null);
        continue;
      }
      const row = { state: 'drafted' as const, title: answer.title, blurb: answer.blurb, model, error: null };
      await this.o.db
        .insert(showcaseDrafts)
        .values({ prNumber: p.number, inputHash: hash, attempts: 0, at: now.toISOString(), ...row })
        .onConflictDoUpdate({
          target: showcaseDrafts.prNumber,
          set: { ...row, inputHash: hash, attempts: 0, at: now.toISOString() },
        });
      drafted++;
    }
    if (drafted) this.o.onDrafted?.(drafted);
    return drafted;
  }

  /** The PRs of the Showcase's releases waiting for a draft. */
  private async waiting(now: Date, model: string): Promise<DraftCandidate[]> {
    const { db } = this.o;
    const repoId = await findRepoId(db, this.o.repo.owner, this.o.repo.name);
    if (repoId == null) return [];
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
        and(
          eq(pullRequests.repoId, repoId),
          eq(pullRequests.state, 'merged'),
          isNotNull(pullRequests.mergedAt),
          back ? gte(pullRequests.mergedAt, back) : undefined,
        ),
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
    const drafts = new Map(
      (await db.select().from(showcaseDrafts)).map(
        (d) =>
          [
            d.prNumber,
            { inputHash: d.inputHash, state: d.state, attempts: d.attempts, at: iso(d.at) } satisfies DraftState,
          ] as const,
      ),
    );
    // A draft of words the PR no longer has is never offered: gone until drafted again.
    const stale = candidates
      .filter((p) => {
        const d = drafts.get(p.number);
        return d?.state === 'drafted' && d.inputHash !== draftHash(p, model);
      })
      .map((p) => p.number);
    if (stale.length) await db.delete(showcaseDrafts).where(inArray(showcaseDrafts.prNumber, stale));
    return waitingForDraft(candidates, told, await loadMarks(db), drafts, now, model);
  }
}

/**
 * The attempts after a failure, counted for one input: a new input starts
 * again. An outage isn't the answer's fault: not counted.
 */
function sqlAttempts(hash: string, counted: boolean) {
  const add = counted ? 1 : 0;
  return sql`case when ${showcaseDrafts.inputHash} = ${hash} then ${showcaseDrafts.attempts} + ${add} else ${add} end`;
}

/** The drafts written, by PR: the editors' to accept. */
export async function loadDrafts(db: Db): Promise<Map<number, { title: string; blurb: string }>> {
  const rows = await db
    .select({ prNumber: showcaseDrafts.prNumber, title: showcaseDrafts.title, blurb: showcaseDrafts.blurb })
    .from(showcaseDrafts)
    .where(eq(showcaseDrafts.state, 'drafted'));
  return new Map(rows.map((r) => [r.prNumber, { title: r.title, blurb: r.blurb }]));
}
