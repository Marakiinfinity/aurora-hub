// Drafts test steps for a QA (docs/dashboard.md, "Drafted test steps"): for
// an issue given to them whose fix PR has no How to test, at their ask from
// the test page. Reads the issue, its comments, the fix PR and its diff from
// GitHub (reads only), asks the Claude API, and keeps the steps in the Hub
// (qa_drafted_steps): the Hub writes nothing of them to GitHub. It runs in
// the background, the page asking how it goes: a draft takes longer than
// the proxy waits for an answer (nginx's 60 s). Their tokens are kept with
// the Showcase's (showcase_usage, kind `steps`), for Settings. On only with
// `secrets/anthropic_api_key`.

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { qaDraftedSteps } from '../db/schema.js';
import type { TestStep } from '../domain/pr-description.js';
import {
  COMMENTS_MAX,
  cleanSteps,
  type DraftedSteps,
  FILES_MAX,
  HINT_MAX,
  STEPS_MODEL,
  STEPS_SYSTEM_PROMPT,
  type StepsSource,
  stepsPrompt,
} from '../domain/steps-draft.js';
import type { GitHubApi } from '../github/client.js';
import { recordUsage, tokensOf } from '../showcase/usage.js';
import { iso } from '../state/pr-state-store.js';
import type { Tokens } from '../widgets/showcase-usage.js';

/** The steps drafted, or why there are none; the tokens either way, as the API bills them. */
export type StepsDrafted = ({ steps: TestStep[] } | { error: string; outage?: boolean }) & {
  /** Each model's tokens: a fallback's too when the one asked declined, the declined attempt billed all the same. */
  spent?: { model: string; tokens: Tokens }[];
  /** The model that answered: a fallback's when the one asked declined. */
  model?: string;
};

/** Writes the steps: the Claude API in the Hub, a fake in the tests. */
export type DraftStepsWith = (source: StepsSource, hint: string | null) => Promise<StepsDrafted>;

/** Reads what a draft is written from: GitHub in the Hub, a fake in the tests. */
export type ReadSource = (issue: number, fix: number | null) => Promise<StepsSource>;

const Answer = z.object({ steps: z.array(z.object({ step: z.string(), expect: z.string() })) });
const answerFormat = zodOutputFormat(Answer);

/**
 * Each attempt's tokens, by the model that made it: the API's iterations
 * when a fallback ran (the top-level usage is the last attempt's only),
 * else the answer's own.
 */
function spentOf(m: Anthropic.Beta.BetaMessage): { model: string; tokens: Tokens }[] {
  const out = new Map<string, Tokens>();
  const add = (model: string, t: Tokens | undefined) => {
    if (!t) return;
    const was = out.get(model);
    out.set(
      model,
      was
        ? {
            input: was.input + t.input,
            output: was.output + t.output,
            cacheRead: was.cacheRead + t.cacheRead,
            cacheWrite: was.cacheWrite + t.cacheWrite,
          }
        : t,
    );
  };
  const steps = (m.usage.iterations ?? []).flatMap((i) =>
    'model' in i && 'input_tokens' in i ? [{ model: i.model ?? STEPS_MODEL, usage: i }] : [],
  );
  if (steps.length) for (const i of steps) add(i.model, tokensOf(i.usage));
  else add(m.model, tokensOf(m.usage));
  return [...out].map(([model, tokens]) => ({ model, tokens }));
}

/**
 * The Claude API, with the deployment's key. No retry: the QA asked and
 * waits; a refusal falls back to the model's default chain. `fetch` for
 * the tests.
 */
export function claudeSteps(
  apiKey: string,
  { fetch, timeout = 150_000 }: { fetch?: typeof globalThis.fetch; timeout?: number } = {},
): DraftStepsWith {
  const client = new Anthropic({ apiKey, timeout, maxRetries: 0, fetch });
  return async (source, hint) => {
    let m: Anthropic.Beta.BetaMessage;
    try {
      m = await client.beta.messages.create({
        model: STEPS_MODEL,
        // Its thinking counts in it: room to read the diff, and a dozen short steps.
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium', format: { type: answerFormat.type, schema: answerFormat.schema } },
        system: STEPS_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: stepsPrompt(source, hint) }],
      });
    } catch (err) {
      if (err instanceof Anthropic.APIConnectionError) return { error: 'the API could not be reached', outage: true };
      if (err instanceof Anthropic.APIError)
        return { error: `the API answered ${err.status ?? 'nothing'}`, outage: true };
      if (err instanceof Anthropic.AnthropicError) return { error: 'the answer could not be read' };
      throw err;
    }
    const spent = spentOf(m);
    const model = m.model;
    if (m.stop_reason === 'refusal') return { error: 'the model declined', spent, model };
    if (m.stop_reason === 'max_tokens') return { error: 'the answer was cut short', spent, model };
    const text = m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    let raw: z.infer<typeof Answer>;
    try {
      raw = answerFormat.parse(text);
    } catch {
      return { error: 'the answer could not be read', spent, model };
    }
    const steps = cleanSteps(raw);
    return typeof steps === 'string' ? { error: steps, spent, model } : { steps, spent, model };
  };
}

interface GhIssue {
  title: string;
  body: string | null;
  comments: number;
}
interface GhComment {
  user: { login: string } | null;
  body: string | null;
}
interface GhPull {
  title: string;
  body: string | null;
  changed_files: number;
}
interface GhFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  patch?: string;
}

/** What a draft is written from, read from GitHub: a few GETs, the latest comments only. */
export function githubSource(gh: GitHubApi, repo: { owner: string; name: string }): ReadSource {
  const base = { owner: repo.owner, repo: repo.name };
  return async (number, fix) => {
    const issue = await gh.get<GhIssue>('/repos/{owner}/{repo}/issues/{issue_number}', {
      ...base,
      issue_number: number,
    });
    // The latest COMMENTS_MAX, the discussion closest to the fix: the last page, and the one before
    // when the last is short.
    const last = Math.ceil(issue.comments / COMMENTS_MAX);
    const comments: GhComment[] = [];
    for (const page of [last - 1, last])
      if (page >= 1 && (page === last || issue.comments % COMMENTS_MAX))
        comments.push(
          ...(await gh.get<GhComment[]>('/repos/{owner}/{repo}/issues/{issue_number}/comments', {
            ...base,
            issue_number: number,
            per_page: COMMENTS_MAX,
            page,
          })),
        );
    let pr: StepsSource['fix'] = null;
    if (fix != null) {
      const p = await gh.get<GhPull>('/repos/{owner}/{repo}/pulls/{pull_number}', { ...base, pull_number: fix });
      const files: GhFile[] = [];
      // GitHub's order, 100 a page; FILES_MAX is all the prompt names.
      for (let n = 1; files.length < FILES_MAX; n++) {
        const got = await gh.get<GhFile[]>('/repos/{owner}/{repo}/pulls/{pull_number}/files', {
          ...base,
          pull_number: fix,
          per_page: 100,
          page: n,
        });
        files.push(...got);
        if (got.length < 100) break;
      }
      pr = {
        number: fix,
        title: p.title,
        body: p.body,
        files: files.map((f) => ({
          path: f.filename,
          status: f.status,
          additions: f.additions,
          deletions: f.deletions,
          patch: f.patch ?? null,
        })),
        changedFiles: p.changed_files ?? files.length,
      };
    }
    return {
      issue: {
        number,
        title: issue.title,
        body: issue.body,
        comments: comments.slice(-COMMENTS_MAX).map((c) => ({ author: c.user?.login ?? null, body: c.body ?? '' })),
      },
      fix: pr,
    };
  };
}

/** The steps drafted for these issues, by issue. */
export async function draftedStepsOf(db: Db, issueNumbers: readonly number[]): Promise<Map<number, DraftedSteps>> {
  if (!issueNumbers.length) return new Map();
  const rows = await db
    .select()
    .from(qaDraftedSteps)
    .where(inArray(qaDraftedSteps.issueNumber, [...issueNumbers]));
  return new Map(
    rows.map((r) => [
      r.issueNumber,
      { steps: r.steps, prNumber: r.prNumber, by: r.by, at: iso(r.at), hint: r.hint, model: r.model },
    ]),
  );
}

export interface StepsDrafterOptions {
  db: Db;
  read: ReadSource;
  draftWith: DraftStepsWith;
  onError?: (msg: string, err: unknown) => void;
}

/** Why no steps were drafted: one under way for the issue already, or the source or the API failed. */
export type StepsRefusal = { code: 'busy' | 'failed'; error: string };

/** A draft under way for an issue, or the last one that failed: what the test page says. */
export type DraftRun = { state: 'running'; since: string } | { state: 'failed'; error: string; at: string };

/**
 * A draft under way this long is taken for stuck (a GitHub read that never
 * answers: Octokit has no timeout of its own): another may start. The API's
 * own call gives up after 150 s.
 */
export const STUCK_MS = 5 * 60_000;

export class StepsDrafter {
  /** The issues being drafted now: a second click waits for the first, never pays twice. */
  private readonly running = new Map<number, { since: Date; done: Promise<unknown> }>();
  /** The last failure of each issue's draft, until the next one starts: kept in memory only. */
  private readonly failed = new Map<number, { error: string; at: Date }>();

  constructor(private readonly o: StepsDrafterOptions) {}

  /**
   * Starts drafting steps for `issue` in the background (src/http/qa-runs.ts
   * answers at once, the page asks how it goes): `busy` while one is under
   * way for it.
   */
  start(
    issue: number,
    fix: number | null,
    hint: string | null,
    by: string,
    now = new Date(),
  ): 'started' | StepsRefusal {
    const on = this.running.get(issue);
    if (on && now.getTime() - on.since.getTime() < STUCK_MS)
      return { code: 'busy', error: 'steps are being drafted for this issue already' };
    this.failed.delete(issue);
    const run = { since: now, done: Promise.resolve() as Promise<unknown> };
    run.done = this.draft(issue, fix, hint, by, now)
      .then((got) => {
        if ('code' in got) this.failed.set(issue, { error: got.error, at: new Date() });
      })
      .catch((err) => {
        this.o.onError?.(`no test steps for #${issue}`, err);
        this.failed.set(issue, { error: 'No steps drafted: the Hub failed.', at: new Date() });
      })
      .finally(() => {
        // A stuck one taken over by another leaves that one's place alone.
        if (this.running.get(issue) === run) this.running.delete(issue);
      });
    this.running.set(issue, run);
    return 'started';
  }

  /** The draft under way for `issue`, or its last failure; null with neither. */
  state(issue: number, now = new Date()): DraftRun | null {
    const on = this.running.get(issue);
    if (on && now.getTime() - on.since.getTime() < STUCK_MS) return { state: 'running', since: on.since.toISOString() };
    const f = this.failed.get(issue);
    return f ? { state: 'failed', error: f.error, at: f.at.toISOString() } : null;
  }

  /** Once the draft under way for `issue`, if any, has ended: for the tests, and a server stopping. */
  async idle(issue?: number): Promise<void> {
    const runs = issue == null ? [...this.running.values()] : [this.running.get(issue)].filter((r) => !!r);
    await Promise.all(runs.map((r) => r?.done));
  }

  /**
   * Drafts steps for `issue` from its fix PR `fix` (null: none), at `by`'s
   * ask with their hint, and keeps them as the issue's: the draft before is
   * replaced only by a good one. `start` runs it in the background.
   */
  async draft(
    issue: number,
    fix: number | null,
    hint: string | null,
    by: string,
    now = new Date(),
  ): Promise<DraftedSteps | StepsRefusal> {
    let source: StepsSource;
    try {
      source = await this.o.read(issue, fix);
    } catch (err) {
      this.o.onError?.(`no test steps for #${issue}: GitHub could not be read`, err);
      return { code: 'failed', error: 'No steps drafted: GitHub could not be read. Try again in a while.' };
    }
    const asked = hint?.trim().slice(0, HINT_MAX) || null;
    let answer: StepsDrafted;
    try {
      answer = await this.o.draftWith(source, asked);
    } catch (err) {
      this.o.onError?.(`no test steps for #${issue}`, err);
      answer = { error: 'drafting failed', outage: true };
    }
    for (const s of answer.spent ?? [])
      await recordUsage(this.o.db, 'steps', s.model, s.tokens, now).catch((err) =>
        this.o.onError?.('test steps usage not kept', err),
      );
    if ('error' in answer) return { code: 'failed', error: `No steps drafted: ${answer.error}.` };
    const row = {
      prNumber: fix,
      steps: answer.steps,
      by: by.toLowerCase(),
      hint: asked,
      model: answer.model ?? STEPS_MODEL,
      at: now.toISOString(),
    };
    await this.o.db
      .insert(qaDraftedSteps)
      .values({ issueNumber: issue, ...row })
      .onConflictDoUpdate({ target: qaDraftedSteps.issueNumber, set: row });
    return row;
  }
}
