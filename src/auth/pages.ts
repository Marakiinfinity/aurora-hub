// Bare server-rendered pages for sign-in, until the web app of step 6.

import type { FastifyReply } from 'fastify';

/** `title` is fixed text; `body` must already be escaped. */
export function page(reply: FastifyReply, status: number, title: string, body: string) {
  return reply
    .code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'")
    .header('cache-control', 'no-store')
    .send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${title}</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;background:#14121c;color:#e8e6f0;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:28rem;padding:2rem}a.button,button{display:inline-block;background:#7c5cff;color:#fff;border:0;border-radius:4px;padding:.5rem 1rem;font:inherit;text-decoration:none;cursor:pointer}
</style></head>
<body><main><h1>${title}</h1>${body}</main></body></html>`);
}
