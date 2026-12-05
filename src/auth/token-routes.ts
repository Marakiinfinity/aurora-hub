// Managing one's personal API tokens, from the signed-in page only: a token
// can't list, create or revoke tokens, so a leaked one can't mint more.
//
//   GET    /api/tokens        → [{id, name, scope, prefix, createdAt, lastUsedAt, lastRoute, expiresAt}]
//   POST   /api/tokens {name, scope?, lifetime?} → the same plus `token`, shown this once
//          (scope `read`, the default, or `report` for the agent-task reporter;
//          lifetime 30, 90 or 365 days, or null for never; its default by scope)
//   DELETE /api/tokens/:id    → 204

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/client.js';
import {
  cleanName,
  createApiToken,
  DEFAULT_LIFETIME,
  listApiTokens,
  MAX_NAME_LENGTH,
  MAX_TOKENS_PER_USER,
  revokeApiToken,
  TOKEN_LIFETIMES,
  TOKEN_SCOPES,
  type TokenLifetime,
  type TokenScope,
} from './api-tokens.js';
import type { SessionUser } from './sessions.js';

export interface TokenRouteOptions {
  db: Db;
  publicUrl: string;
  now: () => Date;
}

export async function registerTokenRoutes(app: FastifyInstance, o: TokenRouteOptions) {
  const origin = new URL(o.publicUrl).origin;
  const noStore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
  };
  // The session cookie is SameSite=Lax, which already keeps it off cross-site
  // POSTs; the Origin check covers the rest (DELETE, same-site subdomains).
  const sameOrigin = async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.headers.origin !== origin) return reply.code(403).send({ error: 'cross-origin request refused' });
  };
  const user = (req: FastifyRequest) => req.user as SessionUser;

  app.get('/api/tokens', { preHandler: [app.requireSession, noStore] }, async (req) =>
    listApiTokens(o.db, user(req).id),
  );

  app.post('/api/tokens', { preHandler: [sameOrigin, app.requireSession, noStore] }, async (req, reply) => {
    const body = req.body as { name?: unknown; scope?: unknown; lifetime?: unknown } | undefined;
    const name = cleanName(body?.name);
    if (!name) return reply.code(400).send({ error: `a name of 1 to ${MAX_NAME_LENGTH} characters is needed` });
    const scope = body?.scope ?? 'read';
    if (!(TOKEN_SCOPES as readonly unknown[]).includes(scope))
      return reply.code(400).send({ error: `scope is one of ${TOKEN_SCOPES.join(', ')}` });
    const lifetime = body?.lifetime === undefined ? DEFAULT_LIFETIME[scope as TokenScope] : body.lifetime;
    if (lifetime !== null && !(TOKEN_LIFETIMES as readonly unknown[]).includes(lifetime))
      return reply.code(400).send({ error: `lifetime is ${TOKEN_LIFETIMES.join(', ')} (days) or null for never` });
    const created = await createApiToken(
      o.db,
      user(req).id,
      name,
      o.now(),
      scope as TokenScope,
      req.confirmedAt ?? undefined,
      lifetime as TokenLifetime,
    );
    if (!created)
      return reply.code(409).send({ error: `at most ${MAX_TOKENS_PER_USER} tokens: revoke one you no longer use` });
    req.log.info({ login: user(req).login, tokenId: created.id, scope, lifetime }, 'API token created');
    return reply.code(201).send(created);
  });

  app.delete('/api/tokens/:id', { preHandler: [sameOrigin, app.requireSession] }, async (req, reply) => {
    const id = Number((req.params as { id: string }).id);
    if (!Number.isSafeInteger(id) || !(await revokeApiToken(o.db, user(req).id, id)))
      return reply.code(404).send({ error: 'no such token' });
    req.log.info({ login: user(req).login, tokenId: id }, 'API token revoked');
    return reply.code(204).send();
  });
}
