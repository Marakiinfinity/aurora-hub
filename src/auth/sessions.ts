// Session storage: a random token in the cookie, its SHA-256 in Postgres.

import { createHash } from 'node:crypto';
import { eq, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema.js';
import { type GitHubUser, randomToken } from './github-oauth.js';

export const SESSION_DAYS = 30;

export interface SessionUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
}

export interface Session {
  tokenHash: string;
  user: SessionUser;
  expiresAt: string;
  checkedAt: string;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** Records the user and opens a session; returns the token for the cookie. */
export async function createSession(db: Db, user: GitHubUser, now: Date): Promise<string> {
  const token = randomToken();
  const at = now.toISOString();
  await db
    .insert(users)
    .values({ githubId: user.id, login: user.login, name: user.name, avatarUrl: user.avatarUrl, lastSignInAt: at })
    .onConflictDoUpdate({
      target: users.githubId,
      set: { login: user.login, name: user.name, avatarUrl: user.avatarUrl, lastSignInAt: at },
    });
  await db.insert(sessions).values({
    tokenHash: hashToken(token),
    userId: user.id,
    expiresAt: new Date(now.getTime() + SESSION_DAYS * 86_400_000).toISOString(),
    checkedAt: at,
  });
  return token;
}

/** The session for a cookie token, or null when unknown or expired. */
export async function findSession(db: Db, token: string, now: Date): Promise<Session | null> {
  const [row] = await db
    .select({ s: sessions, u: users })
    .from(sessions)
    .innerJoin(users, eq(users.githubId, sessions.userId))
    .where(eq(sessions.tokenHash, hashToken(token)));
  if (!row) return null;
  if (Date.parse(row.s.expiresAt) <= now.getTime()) {
    await deleteSession(db, row.s.tokenHash);
    return null;
  }
  return {
    tokenHash: row.s.tokenHash,
    user: { id: row.u.githubId, login: row.u.login, name: row.u.name, avatarUrl: row.u.avatarUrl },
    expiresAt: row.s.expiresAt,
    checkedAt: row.s.checkedAt,
  };
}

export async function markChecked(db: Db, tokenHash: string, now: Date) {
  await db.update(sessions).set({ checkedAt: now.toISOString() }).where(eq(sessions.tokenHash, tokenHash));
}

export async function deleteSession(db: Db, tokenHash: string) {
  await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
}

/** Someone left the team: every session of theirs ends. */
export async function deleteUserSessions(db: Db, userId: number) {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}

export async function purgeExpiredSessions(db: Db, now: Date) {
  await db.delete(sessions).where(lt(sessions.expiresAt, now.toISOString()));
}
