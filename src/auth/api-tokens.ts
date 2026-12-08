// Personal API tokens: `hub_` and 43 random characters, sent as
// `Authorization: Bearer hub_…`. Only the SHA-256 is stored. An app signed
// in through OAuth (./oauth.ts) holds one too, a read token that lasts an
// hour, renewed with a refresh token (`hubr_…`) until 90 days go by unused.

import { and, asc, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { apiTokens, oauthCodes, users } from '../db/schema.js';
import { randomToken } from './github-oauth.js';
import { hashToken, type SessionUser, userOf } from './sessions.js';

export const TOKEN_PREFIX = 'hub_';
export const REFRESH_PREFIX = 'hubr_';
/** A signed-in app's access token: renewed every hour, so one that leaks stops soon. */
export const ACCESS_MS = 60 * 60_000;
/** A signed-in app's connection ends after this long without renewing (the owner's choice). */
export const CONNECTION_IDLE_MS = 90 * 24 * 60 * 60_000;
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
  /** Null: it doesn't expire. For a signed-in app, when its connection ends unless used before. */
  expiresAt: string | null;
  /** Made by an app signed in through OAuth (its client id), not in Settings. */
  app: string | null;
}

export interface FoundToken {
  id: number;
  scope: TokenScope;
  user: SessionUser;
  checkedAt: string;
  lastUsedAt: string | null;
  lastRoute: string | null;
  expiresAt: string | null;
  /** A signed-in app's access token: its client id. */
  app: string | null;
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
  expiresAt: r.clientId ? iso(r.refreshExpiresAt as string) : r.expiresAt ? iso(r.expiresAt) : null,
  app: r.clientId,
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
    if (!(await roomFor(tx, userId, now))) return null;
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

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Whether `userId` may have one more token, under the person's lock. Long
 * expired tokens and ended app connections go first: no longer worth a place.
 */
async function roomFor(tx: Tx, userId: number, now: Date): Promise<boolean> {
  // One at a time per person: two requests at once would both count under the limit (taken twice is fine).
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`api-tokens:${userId}`}, 0))`);
  await tx
    .delete(apiTokens)
    .where(
      and(
        eq(apiTokens.userId, userId),
        or(
          and(
            isNull(apiTokens.clientId),
            lt(apiTokens.expiresAt, new Date(now.getTime() - EXPIRED_KEPT_MS).toISOString()),
          ),
          and(isNotNull(apiTokens.clientId), lt(apiTokens.refreshExpiresAt, now.toISOString())),
        ),
      ),
    );
  const count = (await tx.select({ id: apiTokens.id }).from(apiTokens).where(eq(apiTokens.userId, userId))).length;
  return count < MAX_TOKENS_PER_USER;
}

export interface AppTokens {
  access: string;
  refresh: string;
  /** Seconds the access token lasts. */
  expiresIn: number;
}

/** A new access and refresh token, and the columns they set. */
const appTokens = (now: Date) => {
  const access = TOKEN_PREFIX + randomToken();
  const refresh = REFRESH_PREFIX + randomToken();
  return {
    tokens: { access, refresh, expiresIn: ACCESS_MS / 1000 },
    row: {
      tokenHash: hashToken(access),
      expiresAt: new Date(now.getTime() + ACCESS_MS).toISOString(),
      refreshHash: hashToken(refresh),
      refreshExpiresAt: new Date(now.getTime() + CONNECTION_IDLE_MS).toISOString(),
    },
  };
};

/** The person's least recently used app connection, which gives way at the limit; null when they have none. */
async function oldestApp(tx: Tx, userId: number): Promise<number | null> {
  const [row] = await tx
    .select({ id: apiTokens.id })
    .from(apiTokens)
    .where(and(eq(apiTokens.userId, userId), isNotNull(apiTokens.clientId)))
    .orderBy(sql`${apiTokens.lastUsedAt} asc nulls first`, asc(apiTokens.id))
    .limit(1);
  return row?.id ?? null;
}

/**
 * Whether an app may connect for `userId`: room under the limit, or an app
 * connection to give way. For the Allow page, so the person is told first.
 */
export async function roomForApp(db: Db, userId: number, now: Date): Promise<boolean> {
  return db.transaction(async (tx) => (await roomFor(tx, userId, now)) || (await oldestApp(tx, userId)) !== null);
}

/**
 * A new connection for an app the person allowed: a read token of its own.
 * A registered app's earlier connection for them goes (it registered again
 * on the same machine); an app known by its metadata document shares its id
 * between every install, so each keeps its own. At the limit, the least
 * recently used app connection gives way (the owner's choice), never a
 * token made in Settings: null when there is none.
 */
export async function connectApp(
  db: Db,
  userId: number,
  app: { clientId: string; name: string; registered: boolean },
  now: Date,
  confirmedAt: string,
): Promise<(AppTokens & { id: number }) | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`api-tokens:${userId}`}, 0))`);
    if (app.registered)
      await tx.delete(apiTokens).where(and(eq(apiTokens.userId, userId), eq(apiTokens.clientId, app.clientId)));
    if (!(await roomFor(tx, userId, now))) {
      const oldest = await oldestApp(tx, userId);
      if (oldest === null) return null;
      await tx.delete(apiTokens).where(eq(apiTokens.id, oldest));
    }
    const { tokens, row } = appTokens(now);
    const [made] = await tx
      .insert(apiTokens)
      .values({
        userId,
        name: app.name,
        scope: 'read',
        checkedAt: confirmedAt,
        clientId: app.clientId,
        // The access token's start, to tell connections apart: kept as it renews.
        prefix: tokens.access.slice(0, 12),
        ...row,
      })
      .returning({ id: apiTokens.id });
    return { ...tokens, id: (made as { id: number }).id };
  });
}

export type Renewal = AppTokens | 'reused' | null;

/**
 * New tokens for a refresh token still valid, given by the app it was
 * issued to; the old pair stops at once. The refresh token it replaced,
 * shown again, was copied: the connection ends (`reused`). Null otherwise.
 */
export async function renewApp(db: Db, refresh: string, clientId: string, now: Date): Promise<Renewal> {
  if (!refresh.startsWith(REFRESH_PREFIX)) return null;
  const h = hashToken(refresh);
  const { tokens, row } = appTokens(now);
  const renewed = await db
    .update(apiTokens)
    .set({ ...row, previousRefreshHash: h })
    .where(
      and(
        eq(apiTokens.refreshHash, h),
        eq(apiTokens.clientId, clientId),
        gt(apiTokens.refreshExpiresAt, now.toISOString()),
      ),
    )
    .returning({ id: apiTokens.id });
  if (renewed.length) return tokens;
  const ended = await db.delete(apiTokens).where(eq(apiTokens.previousRefreshHash, h)).returning({ id: apiTokens.id });
  return ended.length ? 'reused' : null;
}

/** Ends the connection an app's access or refresh token belongs to (RFC 7009); false when none. */
export async function disconnectApp(db: Db, token: string, clientId: string): Promise<boolean> {
  const h = hashToken(token);
  const gone = await db
    .delete(apiTokens)
    .where(and(eq(apiTokens.clientId, clientId), or(eq(apiTokens.refreshHash, h), eq(apiTokens.tokenHash, h))))
    .returning({ id: apiTokens.id });
  return gone.length > 0;
}

/** Ends one app connection, by its id (a code traded twice). */
export async function endConnection(db: Db, id: number) {
  await db.delete(apiTokens).where(and(eq(apiTokens.id, id), isNotNull(apiTokens.clientId)));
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
    app: row.t.clientId,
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

/** Someone left the team: their tokens stop working with their sessions, and an app's code not traded yet. */
export async function deleteUserTokens(db: Db | Tx, userId: number) {
  await db.delete(apiTokens).where(eq(apiTokens.userId, userId));
  await db.delete(oauthCodes).where(eq(oauthCodes.userId, userId));
}
