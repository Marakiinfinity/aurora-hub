// Personal API tokens: `hub_` and 43 random characters, sent as
// `Authorization: Bearer hub_…`. Only the SHA-256 is stored.

import { and, asc, eq, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { apiTokens, users } from '../db/schema.js';
import { randomToken } from './github-oauth.js';
import { hashToken, type SessionUser, userOf } from './sessions.js';

export const TOKEN_PREFIX = 'hub_';
/** Enough for a few tools per person; stops a runaway script filling the table. */
export const MAX_TOKENS_PER_USER = 20;
export const MAX_NAME_LENGTH = 60;
/** `lastUsedAt` is written at most once a minute per token, not on every request. */
const TOUCH_MS = 60_000;

export const TOKEN_SCOPES = ['read', 'report'] as const;
/** `read`: the read API. `report`: only sends its owner's agent tasks, reads nothing. */
export type TokenScope = (typeof TOKEN_SCOPES)[number];

/** The lifetimes a token may be given, in days; null (never) is allowed too. */
export const TOKEN_LIFETIMES = [30, 90, 365] as const;
export type TokenLifetime = (typeof TOKEN_LIFETIMES)[number] | null;
/**
 * A new token's lifetime when its owner picks none. A report token runs
 * unattended in the tray app, which would stop without a word: it doesn't expire.
 */
export const DEFAULT_LIFETIME: Record<TokenScope, TokenLifetime> = { read: 90, report: null };
/**
 * An expired token stays listed this long, so its owner sees why a tool
 * stopped; it goes when they make their next token.
 */
const EXPIRED_KEPT_MS = 30 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export interface ApiTokenInfo {
  id: number;
  name: string;
  scope: TokenScope;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The last request it made, `GET /api/me/work`: the route, never its query. */
  lastRoute: string | null;
  /** Null: it doesn't expire. */
  expiresAt: string | null;
}

export interface FoundToken {
  id: number;
  scope: TokenScope;
  user: SessionUser;
  checkedAt: string;
  lastUsedAt: string | null;
  lastRoute: string | null;
  expiresAt: string | null;
}

export function looksLikeToken(s: string): boolean {
  return s.startsWith(TOKEN_PREFIX) && /^[A-Za-z0-9_-]{40,60}$/.test(s.slice(TOKEN_PREFIX.length));
}

/** A trimmed name of 1 to 60 printable characters, or null. */
export function cleanName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const n = name.trim();
  if (!n || n.length > MAX_NAME_LENGTH) return null;
  for (const ch of n) if (ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f) return null;
  return n;
}

/** Postgres returns `2026-11-23 10:00:00+00`; the API speaks ISO 8601. */
const iso = (t: string) => new Date(t).toISOString();

const info = (r: typeof apiTokens.$inferSelect): ApiTokenInfo => ({
  id: r.id,
  name: r.name,
  scope: r.scope,
  prefix: r.prefix,
  createdAt: iso(r.createdAt),
  lastUsedAt: r.lastUsedAt ? iso(r.lastUsedAt) : null,
  lastRoute: r.lastRoute,
  expiresAt: r.expiresAt ? iso(r.expiresAt) : null,
});

export async function listApiTokens(db: Db, userId: number): Promise<ApiTokenInfo[]> {
  const rows = await db.select().from(apiTokens).where(eq(apiTokens.userId, userId)).orderBy(asc(apiTokens.id));
  return rows.map(info);
}

/**
 * A new token for `userId`, or null at the limit. The token is in the result
 * only. `confirmedAt`: when GitHub last confirmed the creator's membership
 * (default now), so a token made from a session in its grace period doesn't
 * start a grace period of its own. `lifetime`: days until it expires, null
 * for never (the default here; the page's route applies DEFAULT_LIFETIME).
 */
export async function createApiToken(
  db: Db,
  userId: number,
  name: string,
  now: Date,
  scope: TokenScope = 'read',
  confirmedAt: string = now.toISOString(),
  lifetime: TokenLifetime = null,
): Promise<(ApiTokenInfo & { token: string }) | null> {
  const expiresAt = lifetime === null ? null : new Date(now.getTime() + lifetime * DAY_MS).toISOString();
  return db.transaction(async (tx) => {
    // One at a time per person: two requests at once would both count under the limit.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`api-tokens:${userId}`}, 0))`);
    // Long expired: no longer worth a place under the limit.
    await tx
      .delete(apiTokens)
      .where(
        and(
          eq(apiTokens.userId, userId),
          lt(apiTokens.expiresAt, new Date(now.getTime() - EXPIRED_KEPT_MS).toISOString()),
        ),
      );
    const count = (await tx.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.userId, userId))).length;
    if (count >= MAX_TOKENS_PER_USER) return null;
    const token = TOKEN_PREFIX + randomToken();
    const [row] = await tx
      .insert(apiTokens)
      .values({
        userId,
        name,
        scope,
        tokenHash: hashToken(token),
        prefix: token.slice(0, 12),
        checkedAt: confirmedAt,
        expiresAt,
      })
      .returning();
    return { ...info(row as typeof apiTokens.$inferSelect), token };
  });
}

/** Deletes one of the user's tokens; false when it isn't theirs or doesn't exist. */
export async function revokeApiToken(db: Db, userId: number, id: number): Promise<boolean> {
  const gone = await db
    .delete(apiTokens)
    .where(and(eq(apiTokens.id, id), eq(apiTokens.userId, userId)))
    .returning({ id: apiTokens.id });
  return gone.length > 0;
}

export async function findApiToken(db: Db, token: string): Promise<FoundToken | null> {
  if (!looksLikeToken(token)) return null;
  const [row] = await db
    .select({ t: apiTokens, u: users })
    .from(apiTokens)
    .innerJoin(users, eq(users.githubId, apiTokens.userId))
    .where(eq(apiTokens.tokenHash, hashToken(token)));
  if (!row) return null;
  return {
    id: row.t.id,
    scope: row.t.scope,
    user: userOf(row.u),
    checkedAt: row.t.checkedAt,
    lastUsedAt: row.t.lastUsedAt,
    lastRoute: row.t.lastRoute,
    expiresAt: row.t.expiresAt ? iso(row.t.expiresAt) : null,
  };
}

/** Whether `t` has expired at `now`. */
export function hasExpired(t: { expiresAt: string | null }, now: Date): boolean {
  return t.expiresAt !== null && Date.parse(t.expiresAt) <= now.getTime();
}

export async function markTokenChecked(db: Db, id: number, at: Date) {
  await db.update(apiTokens).set({ checkedAt: at.toISOString() }).where(eq(apiTokens.id, id));
}

/** `route`: the request being made, as `GET /api/me/work`. Kept with the time, at most once a minute. */
export async function touchApiToken(db: Db, t: FoundToken, now: Date, route: string | null = null) {
  if (t.lastUsedAt && now.getTime() - Date.parse(t.lastUsedAt) < TOUCH_MS) return;
  await db.update(apiTokens).set({ lastUsedAt: now.toISOString(), lastRoute: route }).where(eq(apiTokens.id, t.id));
}

/** Someone left the team: their tokens stop working with their sessions. */
export async function deleteUserTokens(db: Db, userId: number) {
  await db.delete(apiTokens).where(eq(apiTokens.userId, userId));
}
