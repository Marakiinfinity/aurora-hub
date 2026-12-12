// Drafts test steps for a QA (docs/dashboard.md, "Drafted test steps"): for
// an issue given to them whose fix PR has no How to test, at their ask from
// the test page. Reads the issue, its comments, the fix PR and its diff from
// GitHub (reads only), asks the Claude API, and keeps the steps in the Hub
// (qa_drafted_steps): nothing reaches GitHub. Their tokens are kept with the
// Showcase's (showcase_usage, kind `steps`), for Settings. On only with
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
  usage?: Tokens;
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
 * The Claude API, with the deployment's key. The QA waits on it in the
 * page: no retry, and a refusal falls back to the model's default chain.
 * `fetch` for the tests.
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
    const usage = tokensOf(m.usage);
    const model = m.model;
    if (m.stop_reason === 'refusal') return { error: 'the model declined', usage, model };
    if (m.stop_reason === 'max_tokens') return { error: 'the answer was cut short', usage, model };
    const text = m.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    let raw: z.infer<typeof Answer>;
    try {
      raw = answerFormat.parse(text);
    } catch {
      return { error: 'the answer could not be read', usage, model };
    }
    const steps = cleanSteps(raw);
    return typeof steps === 'string' ? { error: steps, usage, model } : { steps, usage, model };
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

export class StepsDrafter {
  /** The issues being drafted now: a second click waits for the first, never pays twice. */
  private readonly busy = new Set<number>();

  constructor(private readonly o: StepsDrafterOptions) {}

  /**
   * Drafts steps for `issue` from its fix PR `fix` (null: none), at `by`'s
   * ask with their hint, and keeps them as the issue's: the draft before is
   * replaced only by a good one.
   */
  async draft(
    issue: number,
    fix: number | null,
    hint: string | null,
    by: string,
    now = new Date(),
  ): Promise<DraftedSteps | StepsRefusal> {
    if (this.busy.has(issue)) return { code: 'busy', error: 'steps are being drafted for this issue already' };
    this.busy.add(issue);
    try {
      let source: StepsSource;
      try {
        source = await this.o.read(issue, fix);
      } catch (err) {
        this.o.onError?.(`no test steps for #${issue}: GitHub could not be read`, err);
        return { code: 'failed', error: 'GitHub could not be read: try again in a while' };
      }
      const asked = hint?.trim().slice(0, HINT_MAX) || null;
      let answer: StepsDrafted;
      try {
        answer = await this.o.draftWith(source, asked);
      } catch (err) {
        this.o.onError?.(`no test steps for #${issue}`, err);
        answer = { error: 'drafting failed', outage: true };
      }
      if (answer.usage)
        await recordUsage(this.o.db, 'steps', answer.model ?? STEPS_MODEL, answer.usage, now).catch((err) =>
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
    } finally {
      this.busy.delete(issue);
    }
  }
}
