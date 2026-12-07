// Someone's leave for the Hub to comment as them (src/auth/user-grants.ts):
// kept encrypted and bound to their account, renewed when near its end, one
// refresh at a time, gone once GitHub no longer renews it, and revoked on
// GitHub when dropped.

import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OAuthError, type UserTokens } from '../../src/auth/github-oauth.js';
import { createSession } from '../../src/auth/sessions.js';
import { type GrantOAuth, parseKey, seal, UserGrants, unseal } from '../../src/auth/user-grants.js';
import type { Db } from '../../src/db/client.js';
import { userGrants } from '../../src/db/schema.js';
import { testDb } from '../helpers/db.js';

const KEY = randomBytes(32);
const CLEO = { id: 50, login: 'Cleo', name: null, avatarUrl: null };
const NOW = new Date('2026-12-06T12:00:00Z');
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

describe('parseKey', () => {
  it('takes 32 bytes in hex or base64, and nothing else', () => {
    expect(parseKey(KEY.toString('hex'))).toEqual(KEY);
    expect(parseKey(` ${KEY.toString('base64')}\n`)).toEqual(KEY);
    expect(() => parseKey('short')).toThrow(/32 bytes/);
    expect(() => parseKey(randomBytes(16).toString('base64'))).toThrow(/32 bytes/);
  });
});

describe('seal', () => {
  it('opens for its own account only, with its own key, unaltered', () => {
    const sealed = seal(KEY, 50, 'ghu_secret');
    expect(sealed).not.toContain('ghu_secret');
    expect(unseal(KEY, 50, sealed)).toBe('ghu_secret');
    // The same text twice: two different seals.
    expect(seal(KEY, 50, 'ghu_secret')).not.toBe(sealed);
    expect(() => unseal(KEY, 51, sealed)).toThrow();
    expect(() => unseal(randomBytes(32), 50, sealed)).toThrow();
    const raw = Buffer.from(sealed.slice(3), 'base64url');
    raw[raw.length - 1] = (raw[raw.length - 1] as number) ^ 1;
    expect(() => unseal(KEY, 50, `v1.${raw.toString('base64url')}`)).toThrow();
  });
});

describe('UserGrants', () => {
  let db: Db;
  let close: () => Promise<void>;
  let refreshes: string[];
  let revoked: [string, string][];
  /** What GitHub answers a refresh with: new tokens, or an error. */
  let answer: () => Promise<UserTokens>;
  let now: Date;
  let grants: UserGrants;
  const tokens = (n: number, life = 8 * 3_600_000): UserTokens => ({
    access: `ghu_${n}`,
    accessExpiresAt: new Date(now.getTime() + life).toISOString(),
    refresh: `ghr_${n}`,
    refreshExpiresAt: new Date(now.getTime() + 180 * 86_400_000).toISOString(),
  });
  let next: number;

  beforeEach(async () => {
    ({ db, close } = await testDb());
    await createSession(db, CLEO, NOW, ['contributor']);
    refreshes = [];
    revoked = [];
    now = NOW;
    next = 2;
    answer = async () => tokens(next++);
    const oauth: GrantOAuth = {
      refresh: async (r) => {
        refreshes.push(r);
        // Slow enough for a second ask to arrive meanwhile.
        await new Promise((ok) => setTimeout(ok, 20));
        return answer();
      },
      revoke: async (token, what) => {
        revoked.push([token, what]);
      },
    };
    grants = new UserGrants(
      db,
      oauth,
      KEY,
      () => {},
      () => now,
    );
  });
  afterEach(async () => {
    await close();
  });

  it('keeps the tokens sealed, and says since when and until when', async () => {
    await grants.save(CLEO.id, tokens(1));
    const [row] = await db.select().from(userGrants);
    expect(row?.access).not.toContain('ghu_1');
    expect(row?.refresh).not.toContain('ghr_1');
    expect(await grants.info(CLEO.id)).toEqual({ since: NOW.toISOString(), renewBy: tokens(1).refreshExpiresAt });
    expect(await grants.info(99)).toBeNull();
    expect(await grants.holder('cleo')).toBe(CLEO.id);
    expect(await grants.holder('someone')).toBeNull();
  });

  it('gives the token while fresh, and renews it near its end, once for two asks at once', async () => {
    await grants.save(CLEO.id, tokens(1));
    expect(await grants.tokenFor('CLEO')).toBe('ghu_1');
    expect(refreshes).toEqual([]);
    now = new Date(NOW.getTime() + 8 * 3_600_000 - 60_000);
    const [a, b] = await Promise.all([grants.tokenOf(CLEO.id), grants.tokenOf(CLEO.id)]);
    expect([a, b]).toEqual(['ghu_2', 'ghu_2']);
    expect(refreshes).toEqual(['ghr_1']);
    // The new refresh token is the one kept.
    const [row] = await db.select().from(userGrants);
    expect(unseal(KEY, CLEO.id, row?.refresh as string)).toBe('ghr_2');
    expect(Date.parse(row?.refreshedAt as string)).toBe(now.getTime());
  });

  it('forgets a grant GitHub no longer renews, and keeps one GitHub just did not answer for', async () => {
    await grants.save(CLEO.id, tokens(1, 0));
    answer = async () => {
      throw new Error('fetch failed');
    };
    await expect(grants.tokenOf(CLEO.id)).rejects.toThrow('fetch failed');
    expect(await grants.info(CLEO.id)).not.toBeNull();
    answer = async () => {
      throw new OAuthError('token exchange failed: bad_refresh_token', 'bad_refresh_token');
    };
    expect(await grants.tokenOf(CLEO.id)).toBeNull();
    expect(await grants.info(CLEO.id)).toBeNull();
  });

  it('forgets one whose refresh token ran out, without asking GitHub', async () => {
    await grants.save(CLEO.id, { ...tokens(1, 0), refreshExpiresAt: at(-1) });
    expect(await grants.tokenOf(CLEO.id)).toBeNull();
    expect(refreshes).toEqual([]);
    expect(await grants.info(CLEO.id)).toBeNull();
  });

  it('keeps a token that never expires (expiring tokens off on the App)', async () => {
    await grants.save(CLEO.id, { access: 'ghu_9', accessExpiresAt: null, refresh: null, refreshExpiresAt: null });
    now = new Date(NOW.getTime() + 400 * 86_400_000);
    expect(await grants.tokenOf(CLEO.id)).toBe('ghu_9');
    expect(await grants.info(CLEO.id)).toEqual({ since: NOW.toISOString(), renewBy: null });
  });

  it('drops a grant here and on GitHub, with a token renewed for it when needed', async () => {
    await grants.save(CLEO.id, tokens(1));
    expect(await grants.drop(CLEO.id, 'token')).toBe(true);
    expect(revoked).toEqual([['ghu_1', 'token']]);
    expect(await grants.info(CLEO.id)).toBeNull();
    expect(await grants.drop(CLEO.id, 'token')).toBe(false);

    await grants.save(CLEO.id, tokens(1, 0));
    expect(await grants.drop(CLEO.id, 'grant')).toBe(true);
    expect(revoked.at(-1)).toEqual(['ghu_2', 'grant']);
  });

  it('forgets one sealed with another key, and one whose last token ran out', async () => {
    await new UserGrants(db, { refresh: async () => tokens(9), revoke: async () => {} }, randomBytes(32)).save(
      CLEO.id,
      tokens(1),
    );
    expect(await grants.tokenOf(CLEO.id)).toBeNull();
    expect(await db.select().from(userGrants)).toEqual([]);

    await grants.save(CLEO.id, { ...tokens(1, 0), refreshExpiresAt: at(1000) });
    expect(await grants.info(CLEO.id)).not.toBeNull();
    now = new Date(NOW.getTime() + 2000);
    // Settings asks again: it can no longer be used.
    expect(await grants.info(CLEO.id)).toBeNull();
  });

  it('forgets the token GitHub refused, unless another was kept since or it was just renewed', async () => {
    await grants.save(CLEO.id, tokens(1));
    // Not the one kept (allowed again meanwhile): kept.
    expect(await grants.forget('cleo', 'ghu_old')).toBe(true);
    expect(await grants.info(CLEO.id)).not.toBeNull();
    expect(await grants.forget('cleo', 'ghu_1')).toBe(true);
    expect(await grants.info(CLEO.id)).toBeNull();

    // Renewed seconds ago: GitHub may not know it everywhere yet, tried again.
    await grants.save(CLEO.id, tokens(1, 0));
    expect(await grants.tokenOf(CLEO.id)).toBe('ghu_2');
    expect(await grants.forget('cleo', 'ghu_2')).toBe(false);
    expect(await grants.info(CLEO.id)).not.toBeNull();
    now = new Date(NOW.getTime() + 2 * 60_000);
    expect(await grants.forget('cleo', 'ghu_2')).toBe(true);
    expect(await grants.info(CLEO.id)).toBeNull();
  });

  it('finds a login on the account that signed in with it last', async () => {
    await grants.save(CLEO.id, tokens(1));
    expect(await grants.holder('Cleo')).toBe(CLEO.id);
    // Cleo renamed; someone else took the login and signed in since: not her grant.
    await createSession(db, { id: 77, login: 'Cleo', name: null, avatarUrl: null }, new Date(NOW.getTime() + 60_000), [
      'contributor',
    ]);
    expect(await grants.holder('Cleo')).toBeNull();
    expect(await grants.tokenFor('Cleo')).toBeNull();
    expect(await grants.info(CLEO.id)).not.toBeNull();
  });

  it('forgets one whose refresh token no longer opens, without asking GitHub', async () => {
    await new UserGrants(db, { refresh: async () => tokens(9), revoke: async () => {} }, randomBytes(32)).save(
      CLEO.id,
      tokens(1, 0),
    );
    expect(await grants.tokenOf(CLEO.id)).toBeNull();
    expect(refreshes).toEqual([]);
    expect(await db.select().from(userGrants)).toEqual([]);
  });

  it('drops it here even when GitHub does not answer', async () => {
    await grants.save(CLEO.id, tokens(1, 0));
    answer = async () => {
      throw new Error('fetch failed');
    };
    expect(await grants.drop(CLEO.id, 'grant')).toBe(true);
    expect(revoked).toEqual([]);
    expect(await grants.info(CLEO.id)).toBeNull();
  });
});
