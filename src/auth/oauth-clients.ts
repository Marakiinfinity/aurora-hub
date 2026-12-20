// The apps that may ask a person to sign them in (./oauth.ts), two ways:
//   - a Client ID Metadata Document: the client id is an https URL whose
//     JSON names the app and its redirect URIs, read here when it signs in;
//   - Dynamic Client Registration (RFC 7591): the app registers itself, kept
//     in `oauth_clients`, and forgotten once unused for long.
// Either way an app names itself: the Allow page shows the name as its own
// claim, with where it sends the person back.

import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { apiTokens, oauthClients } from '../db/schema.js';
import { randomToken } from './github-oauth.js';

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  /** Known by its metadata document's URL, rather than registered here. */
  document: boolean;
}

export const CLIENT_PREFIX = 'hubc_';
const MAX_URIS = 10;
const MAX_URI = 2000;
/** As a token's name in Settings (MAX_NAME_LENGTH), where the connection is listed. */
const MAX_NAME = 60;
/** Registrations made in the last day and never used, past which new ones wait: the endpoint is open to anyone. */
const MAX_FRESH = 1000;
/** A registration never used is forgotten after a day, one unused this long once it was. */
const NEVER_USED_MS = 24 * 60 * 60_000;
const UNUSED_MS = 90 * 24 * 60 * 60_000;
/** Schemes no app is sent back to: they run or read something in the browser. */
const REFUSED_SCHEMES = new Set(['javascript', 'data', 'file', 'vbscript', 'about', 'blob', 'filesystem', 'ws', 'wss']);
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether an app may be sent back to `uri` (RFC 8252 and OAuth 2.1): https,
 * http to this machine only (a native app's loopback), or an app's own
 * scheme (`cursor://…`); no fragment, no credentials.
 */
export function allowedRedirect(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > MAX_URI) return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || uri.includes('#') || u.username || u.password) return false;
  const scheme = u.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'https') return true;
  if (scheme === 'http') return LOOPBACK.has(u.hostname);
  return /^[a-z][a-z0-9+.-]*$/.test(scheme) && !REFUSED_SCHEMES.has(scheme);
}

/**
 * Whether `asked` is one of the app's redirect URIs: the same string, but
 * a loopback's port, which a native app picks when it starts (RFC 8252 §7.3).
 */
export function redirectMatches(registered: string[], asked: string): boolean {
  if (registered.includes(asked)) return true;
  let a: URL;
  try {
    a = new URL(asked);
  } catch {
    return false;
  }
  if (a.protocol !== 'http:' || !LOOPBACK.has(a.hostname)) return false;
  return registered.some((r) => {
    const u = new URL(r);
    if (u.protocol !== 'http:' || u.hostname !== a.hostname) return false;
    u.port = a.port;
    return u.href === a.href;
  });
}

/** A name of printable characters, trimmed to its length, or null. */
function cleanClientName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  let n = '';
  for (const ch of name.trim()) if (ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) !== 0x7f) n += ch;
  n = n.trim().slice(0, MAX_NAME);
  return n || null;
}

/** The redirect URIs of a registration or a document, or an error saying what is wrong. */
function redirectUrisOf(v: unknown): string[] | { error: string } {
  if (!Array.isArray(v) || v.length === 0 || v.length > MAX_URIS)
    return { error: `redirect_uris is a list of 1 to ${MAX_URIS} addresses` };
  const bad = v.find((u) => !allowedRedirect(u));
  if (bad !== undefined) return { error: `redirect URI refused: ${String(bad).slice(0, 200)}` };
  return v as string[];
}

/** What a registration (RFC 7591) asks for, or an error. Only public clients with PKCE. */
export function registration(
  body: unknown,
):
  | { name: string; redirectUris: string[] }
  | { error: string; code: 'invalid_redirect_uri' | 'invalid_client_metadata' } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const uris = redirectUrisOf(b.redirect_uris);
  if ('error' in uris) return { ...uris, code: 'invalid_redirect_uri' };
  const grants = b.grant_types ?? ['authorization_code'];
  if (!Array.isArray(grants) || grants.some((g) => g !== 'authorization_code' && g !== 'refresh_token'))
    return { error: 'grant_types: authorization_code and refresh_token only', code: 'invalid_client_metadata' };
  const types = b.response_types ?? ['code'];
  if (!Array.isArray(types) || types.some((t) => t !== 'code'))
    return { error: 'response_types: code only', code: 'invalid_client_metadata' };
  const name = cleanClientName(b.client_name) ?? (new URL(uris[0] as string).host || 'An app');
  return { name, redirectUris: uris };
}

/** A new registration, or null while too many made lately were never used. */
export async function registerClient(
  db: Db,
  name: string,
  redirectUris: string[],
  now: Date,
): Promise<OAuthClient | null> {
  // Forget the registrations nobody uses: one per sign-in attempt adds up.
  await db
    .delete(oauthClients)
    .where(
      or(
        and(
          isNull(oauthClients.lastUsedAt),
          lt(oauthClients.createdAt, new Date(now.getTime() - NEVER_USED_MS).toISOString()),
        ),
        and(
          lt(oauthClients.lastUsedAt, new Date(now.getTime() - UNUSED_MS).toISOString()),
          sql`not exists (select 1 from ${apiTokens} where ${apiTokens.clientId} = ${oauthClients.id})`,
        ),
      ),
    );
  const [fresh] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(oauthClients)
    .where(isNull(oauthClients.lastUsedAt));
  if ((fresh?.n ?? 0) >= MAX_FRESH) return null;
  const id = CLIENT_PREFIX + randomToken();
  await db.insert(oauthClients).values({ id, name, redirectUris, createdAt: now.toISOString() });
  return { id, name, redirectUris, document: false };
}

/** Fetches a client's metadata document: its parsed JSON, or throws. */
export type FetchDocument = (url: URL) => Promise<unknown>;

/** Whether a client id is a metadata document's URL: https, with a path, nothing else. */
export function isDocumentId(id: string): boolean {
  try {
    const u = new URL(id);
    return u.protocol === 'https:' && u.pathname !== '/' && !u.hash && !u.username && !u.password && !u.search;
  } catch {
    return false;
  }
}

// One list per family: a BlockList checks an IPv4 address against its IPv6
// ranges too, through their IPv4-mapped form, and ::ffff:0:0/96 holds every
// IPv4 address, so one shared list refused them all.
const PRIVATE_V4 = new BlockList();
const PRIVATE_V6 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as const)
  PRIVATE_V4.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [
  ['::', 127],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['::ffff:0:0', 96],
  // NAT64 and 6to4 reach IPv4 addresses, private ones included.
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['2002::', 16],
  ['2001:db8::', 32],
] as const)
  PRIVATE_V6.addSubnet(net, bits, 'ipv6');

/** Whether an address is on the public internet: none of the Hub's own network, nor a reserved range. */
export function isPublicAddress(address: string, family: number): boolean {
  return family === 6 ? !PRIVATE_V6.check(address, 'ipv6') : !PRIVATE_V4.check(address, 'ipv4');
}

const MAX_DOCUMENT = 64 * 1024;
const LOOKUP_MS = 3000;
const FETCH_MS = 5000;

/** A name's addresses, as `dns.lookup` with `all` gives them. */
export type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

/** Its addresses, within three seconds: a name server that never answers holds one of the few threads lookups share. */
const addressesOf: Resolve = async (host) => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error('the name did not resolve in time')), LOOKUP_MS);
  });
  try {
    return await Promise.race([lookup(host, { all: true }), late]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The connection's own lookup: the name is looked up once, and the socket
 * goes to the addresses checked. Looking it up first and letting the fetch
 * look it up again would let a name that changes in between (DNS
 * rebinding) reach the Hub's own network.
 */
export function publicLookup(resolve: Resolve, isPublic = isPublicAddress): LookupFunction {
  return (host, options, callback) => {
    resolve(host).then(
      (addresses) => {
        if (!addresses.length || addresses.some((a) => !isPublic(a.address, a.family)))
          return callback(new Error('not a public address'), '', 0);
        if (options.all) return callback(null, addresses);
        const [first] = addresses;
        callback(null, first.address, first.family);
      },
      (err: Error) => callback(err, '', 0),
    );
  };
}

export interface FetcherOptions {
  resolve?: Resolve;
  isPublic?: (address: string, family: number) => boolean;
  /** Tests only: plain http to a port of theirs, the rest unchanged. */
  transport?: { request: typeof request; port: number };
}

/**
 * The fetch the server uses: https on its own port, to a public address
 * only (the Hub's own network isn't anyone's to probe), no redirect, eight
 * seconds with the lookup, 64 KB at most, stopped as soon as it is more.
 */
export function documentFetcher(options: FetcherOptions = {}): FetchDocument {
  const { resolve = addressesOf, isPublic = isPublicAddress, transport } = options;
  const lookupPublic = publicLookup(resolve, isPublic);
  const send = transport?.request ?? request;
  return (url) =>
    new Promise((resolveDoc, rejectDoc) => {
      // A destroyed answer still ends and errors: the first outcome stands, the rest is dropped.
      let settled = false;
      const done = (doc: unknown) => {
        if (settled) return;
        settled = true;
        resolveDoc(doc);
      };
      const fail = (err: unknown) => {
        if (settled) return;
        settled = true;
        rejectDoc(err);
      };
      if (url.protocol !== 'https:' || (url.port !== '' && url.port !== '443'))
        return fail(new Error('not https on port 443'));
      // An address in the URL is never looked up: it is checked here.
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (isIP(host) && !isPublic(host, isIP(host))) return fail(new Error('not a public address'));
      const req = send(
        {
          hostname: host,
          port: transport?.port ?? 443,
          path: url.pathname + url.search,
          lookup: lookupPublic,
          // No pooled socket: each document is read on a connection of its own lookup.
          agent: false,
          headers: {
            accept: 'application/json',
            // Read as sent: nothing here decompresses, so no host should compress.
            'accept-encoding': 'identity',
            // As fetch sent one: some hosts refuse a request with no user agent.
            'user-agent': 'aurora-hub',
          },
          signal: AbortSignal.timeout(LOOKUP_MS + FETCH_MS),
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // A redirect is refused, as any answer but a 2xx.
          if (status < 200 || status >= 300) {
            res.destroy();
            return fail(new Error(`answered ${status}`));
          }
          if (Number(res.headers['content-length'] ?? 0) > MAX_DOCUMENT) {
            res.destroy();
            return fail(new Error('too large'));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (chunk: Buffer) => {
            size += chunk.byteLength;
            if (size > MAX_DOCUMENT) {
              res.destroy();
              return fail(new Error('too large'));
            }
            chunks.push(chunk);
          });
          res.on('error', fail);
          res.on('end', () => {
            try {
              done(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch (err) {
              fail(err);
            }
          });
        },
      );
      req.on('error', fail);
      // A 101 never reaches the callback above, and with no listener here Node drops the socket
      // without an error: the read would wait for ever.
      req.on('upgrade', (res, socket) => {
        socket.destroy();
        fail(new Error(`answered ${res.statusCode}`));
      });
      req.end();
    });
}

export const fetchDocument: FetchDocument = documentFetcher();

/** Metadata documents read lately, by URL, for ten minutes. */
const DOCUMENT_MS = 10 * 60_000;
const FAILED_MS = 30_000;
const MAX_CACHED = 200;

export interface ClientDirectory {
  /** The app a client id names, or an error to show (never a redirect). */
  find: (id: string) => Promise<OAuthClient | { error: string }>;
  /** Notes that it was used (its Allow page, its tokens), so a registration in use isn't forgotten. */
  used: (clientId: string) => Promise<void>;
}

export function clientDirectory(db: Db, now: () => Date, fetchDoc: FetchDocument = fetchDocument): ClientDirectory {
  const cache = new Map<string, { client: OAuthClient | { error: string }; until: number }>();
  async function fromDocument(id: string): Promise<OAuthClient | { error: string }> {
    let doc: unknown;
    try {
      doc = await fetchDoc(new URL(id));
    } catch {
      // Why it failed stays here: the page is open to anyone, and would tell them what the Hub can reach.
      return { error: "the app's metadata document could not be read" };
    }
    const d = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
    if (d.client_id !== id) return { error: "the app's metadata document names another client_id" };
    const uris = redirectUrisOf(d.redirect_uris);
    if ('error' in uris) return { error: `the app's metadata document: ${uris.error}` };
    const auth = d.token_endpoint_auth_method ?? 'none';
    if (auth !== 'none') return { error: 'only public clients (token_endpoint_auth_method none) sign in here' };
    return { id, name: cleanClientName(d.client_name) ?? new URL(id).host, redirectUris: uris, document: true };
  }
  return {
    async find(id) {
      if (isDocumentId(id)) {
        const t = now().getTime();
        const hit = cache.get(id);
        if (hit && hit.until > t) return hit.client;
        const client = await fromDocument(id);
        if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value as string);
        // A failure is kept briefly: the app may be fixing its document.
        cache.set(id, { client, until: t + ('error' in client ? FAILED_MS : DOCUMENT_MS) });
        return client;
      }
      if (!id.startsWith(CLIENT_PREFIX)) return { error: 'unknown client_id' };
      const [row] = await db.select().from(oauthClients).where(eq(oauthClients.id, id));
      if (!row) return { error: 'unknown client_id: register the app again' };
      return { id, name: row.name, redirectUris: row.redirectUris, document: false };
    },
    async used(clientId) {
      if (clientId.startsWith(CLIENT_PREFIX))
        await db.update(oauthClients).set({ lastUsedAt: now().toISOString() }).where(eq(oauthClients.id, clientId));
    },
  };
}
