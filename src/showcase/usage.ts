// The Claude API's tokens the Showcase used, kept by day, kind and model
// (showcase_usage): what Settings shows (src/widgets/showcase-usage.ts).

import { gte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { showcaseUsage } from '../db/schema.js';
import {
  monthBefore,
  monthOf,
  type Tokens,
  type UsageKind,
  type UsageMonth,
  usageMonths,
} from '../widgets/showcase-usage.js';

/** The tokens of an API answer's `usage`; none when it has none. */
export function tokensOf(
  u:
    | {
        input_tokens: number;
        output_tokens: number;
        cache_read_input_tokens?: number | null;
        cache_creation_input_tokens?: number | null;
      }
    | null
    | undefined,
): Tokens | undefined {
  if (!u) return undefined;
  return {
    input: u.input_tokens,
    output: u.output_tokens,
    cacheRead: u.cache_read_input_tokens ?? 0,
    cacheWrite: u.cache_creation_input_tokens ?? 0,
  };
}

/** Adds one call's tokens to its day's line; `calls` calls at once for a batch's results. */
export async function recordUsage(db: Db, kind: UsageKind, model: string, t: Tokens, at: Date, calls = 1) {
  const day = at.toISOString().slice(0, 10);
  await db
    .insert(showcaseUsage)
    .values({
      day,
      kind,
      model,
      calls,
      inputTokens: t.input,
      outputTokens: t.output,
      cacheReadTokens: t.cacheRead,
      cacheWriteTokens: t.cacheWrite,
    })
    .onConflictDoUpdate({
      target: [showcaseUsage.day, showcaseUsage.kind, showcaseUsage.model],
      set: {
        calls: sql`${showcaseUsage.calls} + ${calls}`,
        inputTokens: sql`${showcaseUsage.inputTokens} + ${t.input}`,
        outputTokens: sql`${showcaseUsage.outputTokens} + ${t.output}`,
        cacheReadTokens: sql`${showcaseUsage.cacheReadTokens} + ${t.cacheRead}`,
        cacheWriteTokens: sql`${showcaseUsage.cacheWriteTokens} + ${t.cacheWrite}`,
      },
    });
}

/** This month's usage and the last's (UTC), the newest first. */
export async function loadUsage(db: Db, now: Date): Promise<UsageMonth[]> {
  const month = monthOf(now.toISOString());
  const last = monthBefore(month);
  const rows = await db
    .select()
    .from(showcaseUsage)
    .where(gte(showcaseUsage.day, `${last}-01`));
  return usageMonths(
    rows.map((r) => ({
      day: r.day,
      kind: r.kind,
      model: r.model,
      calls: r.calls,
      tokens: {
        input: r.inputTokens,
        output: r.outputTokens,
        cacheRead: r.cacheReadTokens,
        cacheWrite: r.cacheWriteTokens,
      },
    })),
    [month, last],
  );
}
