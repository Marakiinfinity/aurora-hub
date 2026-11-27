// Web Push without a library: the Hub sends pushes with no payload (nothing
// to encrypt), so only the VAPID signature (RFC 8292) is needed: an ES256
// JWT for the push service, signed with the Hub's own P-256 key. The service
// worker then asks the Hub what is waiting (/api/push/waiting), with the
// person's session.

import { createPrivateKey, generateKeyPairSync, type KeyObject, sign } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { syncMeta } from '../db/schema.js';

export interface Vapid {
  /** The public key as browsers take it: the raw P-256 point, base64url. */
  publicKey: string;
  privateKey: KeyObject;
}

type Jwk = { kty: string; crv: string; x: string; y: string; d?: string };

const rawPublic = (jwk: Jwk) =>
  Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString(
    'base64url',
  );

/** The Hub's key pair, made on first use and kept in the database. */
export async function loadVapid(db: Db): Promise<Vapid> {
  const [row] = await db.select().from(syncMeta).where(eq(syncMeta.key, 'vapid'));
  let jwk = (row?.value as { privateJwk?: Jwk } | null)?.privateJwk;
  if (!jwk?.d) {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    jwk = privateKey.export({ format: 'jwk' }) as Jwk;
    await db
      .insert(syncMeta)
      .values({ key: 'vapid', value: { privateJwk: jwk } })
      .onConflictDoNothing();
    // Two Hubs starting together: keep the one that won.
    const [kept] = await db.select().from(syncMeta).where(eq(syncMeta.key, 'vapid'));
    jwk = (kept?.value as { privateJwk?: Jwk } | undefined)?.privateJwk ?? jwk;
  }
  return { publicKey: rawPublic(jwk), privateKey: createPrivateKey({ key: jwk, format: 'jwk' }) };
}

/** The Authorization header for one push to `endpoint`, valid 12 hours. */
export function vapidHeader(vapid: Vapid, endpoint: string, subject: string, now = new Date()): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ typ: 'JWT', alg: 'ES256' });
  const body = enc({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + 12 * 3600,
    sub: subject,
  });
  const sig = sign('sha256', Buffer.from(`${head}.${body}`), {
    key: vapid.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  return `vapid t=${head}.${body}.${sig}, k=${vapid.publicKey}`;
}

/**
 * Push services the Hub calls: the browsers' own (Chrome, Firefox, Edge,
 * Safari). A subscription to anything else is refused, so the Hub can't be
 * made to call an arbitrary address.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
  /^web\.push\.apple\.com$/,
];

/**
 * One spelling per address: a host's case or a #fragment doesn't make
 * another device of a teammate's endpoint. Browsers give it this way already.
 */
export function canonicalEndpoint(endpoint: string): string {
  const u = new URL(endpoint);
  u.hash = '';
  return u.href;
}

export function allowedEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 1000) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}
