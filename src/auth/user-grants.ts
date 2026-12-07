// Someone's leave for the Hub to comment on GitHub as them (#101, PR 5).
// They give it once, from Settings, through the App's user authorization:
// its tokens are kept here, encrypted with the deployment's USER_TOKEN_KEY
// and bound to their account (a row copied onto another account doesn't
// open). GitHub's user tokens last 8 hours and are renewed by a refresh
// token that lasts 6 months and is replaced at each refresh: a refresh is
// taken one at a time per person, or two at once would leave one holding a
// refresh token GitHub has ended.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { userGrants, users } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { type GitHubOAuth, OAuthError, type UserTokens } from './github-oauth.js';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const VERSION = 'v1.';
/** A token this close to its end is renewed first: a comment is never sent with one about to lapse. */
const RENEW_MS = 5 * 60_000;
/** A token GitHub refuses this soon after its renewal is tried again, not taken for revoked. */
const RENEWED_MS = 60_000;

/** USER_TOKEN_KEY: 32 random bytes, in hex or base64 (`openssl rand -base64 32`). */
export function parseKey(raw: string): Buffer {
  const v = raw.trim();
  const key = /^[0-9a-f]{64}$/i.test(v) ? Buffer.from(v, 'hex') : Buffer.from(v, 'base64');
  if (key.length !== KEY_BYTES) throw new Error('USER_TOKEN_KEY must be 32 bytes, in hex or base64');
  return key;
}

const aad = (userId: number) => Buffer.from(`user-grant:${userId}`);

/** `plain` encrypted for `userId`'s row alone (AES-256-GCM). */
export function seal(key: Buffer, userId: number, plain: string): string {
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(userId));
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return VERSION + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

/** What `seal` made for `userId`; throws for another account's, another key's or an altered one. */
export function unseal(key: Buffer, userId: number, sealed: string): string {
  if (!sealed.startsWith(VERSION)) throw new Error('not a sealed token');
  const raw = Buffer.from(sealed.slice(VERSION.length), 'base64url');
  // The full tag only: a shorter one would be easier to forge.
  const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
  d.setAAD(aad(userId));
  d.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
  return Buffer.concat([d.update(raw.subarray(IV_BYTES + TAG_BYTES)), d.final()]).toString('utf8');
}

/** What Settings shows of a grant: since when, and by when it must be used to keep it (null: never). */
export interface GrantInfo {
  since: string;
  renewBy: string | null;
}

export type GrantOAuth = Required<Pick<GitHubOAuth, 'refresh' | 'revoke'>>;

/** One person's grant at a time: a renewal, or a new grant saved meanwhile. */
const lock = (tx: Pick<Db, 'execute'>, userId: number) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`user-grant:${userId}`}, 0))`);

export class UserGrants {
  constructor(
    private db: Db,
    private oauth: GrantOAuth,
    private key: Buffer,
    private log: (msg: string, err?: unknown) => void = () => {},
    private now: () => Date = () => new Date(),
  ) {}

  /** Keeps `tokens` for `userId`, in place of any they gave before. */
  async save(userId: number, tokens: UserTokens): Promise<void> {
    const row = this.sealed(userId, tokens);
    await this.db.transaction(async (tx) => {
      // After a renewal under way: it would write the old authorization's tokens over these.
      await lock(tx, userId);
      await tx
        .insert(userGrants)
        .values({ userId, ...row, grantedAt: this.now().toISOString() })
        .onConflictDoUpdate({
          target: userGrants.userId,
          set: { ...row, grantedAt: this.now().toISOString(), refreshedAt: null },
        });
    });
  }

  /** Theirs while it can still be used: one whose last token ran out is none (Settings asks again). */
  async info(userId: number): Promise<GrantInfo | null> {
    const [g] = await this.db.select().from(userGrants).where(eq(userGrants.userId, userId));
    if (!g) return null;
    const renewBy = g.refresh ? g.refreshExpiresAt : g.accessExpiresAt;
    if (renewBy && Date.parse(renewBy) <= this.now().getTime()) return null;
    return { since: iso(g.grantedAt), renewBy: renewBy ? iso(renewBy) : null };
  }

  /**
   * The account id of `login` when they gave their leave: null otherwise.
   * A login is not unique over time (renamed, then taken by someone else):
   * the account that signed in last with it.
   */
  async holder(login: string): Promise<number | null> {
    const [u] = await this.db
      .select({ id: users.githubId, granted: userGrants.userId })
      .from(users)
      .leftJoin(userGrants, eq(users.githubId, userGrants.userId))
      .where(sql`lower(${users.login}) = ${login.toLowerCase()}`)
      .orderBy(desc(users.lastSignInAt))
      .limit(1);
    return u?.granted ?? null;
  }

  /**
   * GitHub refused `token`, `login`'s (revoked on GitHub): forgotten,
   * Settings asks again. Only if it is still the one kept (they may have
   * allowed it again meanwhile), and not just after a renewal, which GitHub
   * may not know everywhere yet: false then, and the write tries again.
   */
  async forget(login: string, token: string): Promise<boolean> {
    const id = await this.holder(login);
    if (id === null) return true;
    return this.db.transaction(async (tx) => {
      await lock(tx, id);
      const [g] = await tx.select().from(userGrants).where(eq(userGrants.userId, id));
      let kept: string | null = null;
      try {
        kept = g ? unseal(this.key, id, g.access) : null;
      } catch {
        kept = null;
      }
      if (!g || kept !== token) return true;
      if (g.refreshedAt && this.now().getTime() - Date.parse(g.refreshedAt) < RENEWED_MS) return false;
      this.log(`user grant of ${id} ended: GitHub refused its token`);
      await tx.delete(userGrants).where(eq(userGrants.userId, id));
      return true;
    });
  }

  /** A user token to write as `login` with, renewed when near its end; null when they gave none or it ended. */
  async tokenFor(login: string): Promise<string | null> {
    const id = await this.holder(login);
    return id === null ? null : this.tokenOf(id);
  }

  /**
   * `userId`'s user token, renewed first when near its end. Null when they
   * gave no leave, or GitHub no longer renews it (it ended, or they took it
   * back on GitHub): the row goes then. Throws when GitHub doesn't answer:
   * the write tries again.
   */
  async tokenOf(userId: number): Promise<string | null> {
    return this.db.transaction(async (tx) => {
      // One refresh at a time per person: the next waits here and reads the tokens it left.
      await lock(tx, userId);
      const [g] = await tx.select().from(userGrants).where(eq(userGrants.userId, userId));
      if (!g) return null;
      const t = this.now().getTime();
      const fresh = (at: string | null) => at === null || Date.parse(at) - t > RENEW_MS;
      const gone = async (why: string) => {
        this.log(`user grant of ${userId} ended: ${why}`);
        await tx.delete(userGrants).where(eq(userGrants.userId, userId));
        return null;
      };
      // Sealed with another key (USER_TOKEN_KEY changed): it never opens again.
      const open = (sealed: string) => {
        try {
          return unseal(this.key, userId, sealed);
        } catch {
          return null;
        }
      };
      if (fresh(g.accessExpiresAt)) return open(g.access) ?? gone('it does not open with this key');
      if (!g.refresh || (g.refreshExpiresAt && Date.parse(g.refreshExpiresAt) <= t))
        return gone('its refresh token expired');
      const refresh = open(g.refresh);
      if (refresh === null) return gone('it does not open with this key');
      let tokens: UserTokens;
      try {
        tokens = await this.oauth.refresh(refresh);
      } catch (err) {
        if (err instanceof OAuthError && err.code === 'bad_refresh_token') return gone('GitHub refused its refresh');
        throw err;
      }
      await tx
        .update(userGrants)
        .set({ ...this.sealed(userId, tokens), refreshedAt: this.now().toISOString() })
        .where(eq(userGrants.userId, userId));
      return tokens.access;
    });
  }

  /**
   * Forgets `userId`'s leave, and ends it on GitHub: their token (`token`,
   * Settings' Stop), or the whole authorization (`grant`, someone leaving
   * the team). Gone here even when GitHub doesn't answer.
   */
  async drop(userId: number, what: 'token' | 'grant'): Promise<boolean> {
    let access: string | null = null;
    try {
      access = await this.tokenOf(userId);
    } catch (err) {
      this.log(`user grant of ${userId}: no token to revoke`, err);
    }
    const gone = await this.db.delete(userGrants).where(eq(userGrants.userId, userId)).returning();
    if (access)
      await this.oauth.revoke(access, what).catch((err) => this.log(`revoking the ${what} of ${userId} failed`, err));
    return gone.length > 0;
  }

  private sealed(userId: number, t: UserTokens) {
    return {
      access: seal(this.key, userId, t.access),
      accessExpiresAt: t.accessExpiresAt,
      refresh: t.refresh ? seal(this.key, userId, t.refresh) : null,
      refreshExpiresAt: t.refreshExpiresAt,
    };
  }
}
