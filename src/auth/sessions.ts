// Session storage: a random token in the cookie, its SHA-256 in Postgres.

import { createHash } from 'node:crypto';
import { eq, lt } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema.js';
import { type GitHubUser, randomToken } from './github-oauth.js';
import { renameHubPerson } from './sign-in-people.js';

export const SESSION_DAYS = 30;

export interface SessionUser {
  id: number;
  login: string;
  name: string | null;
  avatarUrl: string | null;
  /** The roles of the sign-in teams they are on, as GitHub last answered (src/auth/team.ts). */
  roles: string[];
}

/** The same roles, in any order. */
export function sameRoles(a: string[], b: string[]) {
  return a.length === b.length && a.every((r) => b.includes(r));
}

/** The user a `users` row describes. */
export function userOf(u: typeof users.$inferSelect): SessionUser {
  return { id: u.githubId, login: u.login, name: u.name, avatarUrl: u.avatarUrl, roles: u.roles };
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

/** Records the user with their roles and opens a session; returns the token for the cookie. */
export async function createSession(db: Db, user: GitHubUser, now: Date, roles: string[]): Promise<string> {
  const token = randomToken();
  const at = now.toISOString();
  await db
    .insert(users)
    .values({
      githubId: user.id,
      login: user.login,
      name: user.name,
      avatarUrl: user.avatarUrl,
      roles,
      lastSignInAt: at,
    })
    .onConflictDoUpdate({
      target: users.githubId,
      set: { login: user.login, name: user.name, avatarUrl: user.avatarUrl, roles, lastSignInAt: at },
    });
  // Listed by login, they may have renamed since: the list follows.
  await renameHubPerson(db, user.id, user.login);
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
    user: userOf(row.u),
    expiresAt: row.s.expiresAt,
    checkedAt: row.s.checkedAt,
  };
}

/** Their roles as GitHub answered at a recheck: someone moved to another team sees what it gives. */
export async function setUserRoles(db: Db, userId: number, roles: string[]) {
  await db.update(users).set({ roles }).where(eq(users.githubId, userId));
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
