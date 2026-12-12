// What the Showcase's drafts cost (docs/showcase.md, "Usage and cost"):
// the tokens the Claude API counted, and their price in dollars as
// Anthropic lists it. Pure, for the server and the web app alike.

/**
 * What a call was for: the timer's draft, an editor's redraft, a release
 * plan, the backfill's batch; a QA's test steps (src/qa/steps-drafter.ts).
 */
export type UsageKind = 'draft' | 'redraft' | 'plan' | 'backfill' | 'steps';
export const USAGE_KINDS: readonly UsageKind[] = ['draft', 'redraft', 'plan', 'backfill', 'steps'];

/** The tokens of one call, or of a sum of them. */
export interface Tokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const NO_TOKENS: Tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export const addTokens = (a: Tokens, b: Tokens): Tokens => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
});

/**
 * Dollars per million tokens, as Anthropic lists them (a prompt under 100K
 * tokens, as every draft's is). A model not listed is counted in tokens,
 * with no price.
 */
export const PRICES: Readonly<Record<string, { input: number; output: number; cacheRead?: number }>> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  // Its cache reads cost a twentieth of an input token, not a tenth.
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  // Sonnet 5.5's fallback when it declines a draft of test steps.
  'claude-sonnet-5': { input: 2, output: 10 },
};
/** A cache read costs a tenth of an input token (unless the model lists its own), a write a quarter more. */
const CACHE_READ = 0.1;
const CACHE_WRITE = 1.25;
/** The Batch API's: half of every token. */
export const BATCH_DISCOUNT = 0.5;

/** What these tokens cost, in dollars; null for a model with no price listed. */
export function costOf(model: string, t: Tokens, batch = false): number | null {
  const p = PRICES[model];
  if (!p) return null;
  const dollars =
    (t.input * p.input +
      t.cacheRead * (p.cacheRead ?? p.input * CACHE_READ) +
      t.cacheWrite * p.input * CACHE_WRITE +
      t.output * p.output) /
    1_000_000;
  return batch ? dollars * BATCH_DISCOUNT : dollars;
}

/** A kind's calls in a month, all models together. */
export interface UsageLine {
  kind: UsageKind;
  calls: number;
  tokens: Tokens;
  /** Null when a model of these calls has no price listed. */
  cost: number | null;
}

/** A month's usage (UTC), its kinds in USAGE_KINDS's order, those with no call left out. */
export interface UsageMonth {
  /** `2026-12`. */
  month: string;
  lines: UsageLine[];
  cost: number | null;
}

/** A backfill, as Settings shows it. */
export interface BackfillRun {
  state: 'running' | 'ended' | 'failed';
  prs: number;
  drafted: number;
  failed: number;
  error: string | null;
  by: string;
  startedAt: string;
  endedAt: string | null;
}

/** GET /api/showcase/usage. */
export type ShowcaseUsage =
  | { drafting: false }
  | {
      drafting: true;
      /** This month and the last, the newest first. */
      months: UsageMonth[];
      backfill: {
        /** The auto entries of the older releases with no draft of their words now; 0 while a batch runs (not read). */
        waiting: number;
        /** Its cost through the Batch API, roughly, in dollars; null with no price listed. */
        estimate: number | null;
        /** The run under way, or the last one. */
        last: BackfillRun | null;
        /** Whether the asking person may start one: an owner. */
        canStart: boolean;
      };
    };

/** The month (UTC) of a day `YYYY-MM-DD` or a time. */
export const monthOf = (at: string) => at.slice(0, 7);

/** The month before `2026-12`: `2026-11`. */
export function monthBefore(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** A day's rows summed into months: `months` only, in their order. */
export function usageMonths(
  rows: readonly { day: string; kind: UsageKind; model: string; calls: number; tokens: Tokens }[],
  months: readonly string[],
): UsageMonth[] {
  return months.map((month) => {
    const lines = USAGE_KINDS.flatMap((kind): UsageLine[] => {
      const of = rows.filter((r) => r.kind === kind && monthOf(r.day) === month);
      if (!of.length) return [];
      let cost: number | null = 0;
      for (const r of of) {
        const c = costOf(r.model, r.tokens, kind === 'backfill');
        cost = c === null || cost === null ? null : cost + c;
      }
      return [
        {
          kind,
          calls: of.reduce((n, r) => n + r.calls, 0),
          tokens: of.reduce((t, r) => addTokens(t, r.tokens), NO_TOKENS),
          cost,
        },
      ];
    });
    const cost = lines.reduce<number | null>((n, l) => (n === null || l.cost === null ? null : n + l.cost), 0);
    return { month, lines, cost };
  });
}
