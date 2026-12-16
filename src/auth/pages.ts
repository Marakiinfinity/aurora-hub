// Bare server-rendered pages for sign-in and its errors. Same palette as
// the web app; the theme follows the choice saved in Settings when the
// built app's /theme.js is there, else the system's.

import type { FastifyReply } from 'fastify';

// The web app's tokens (web/src/style.css): the page, a card, ink, muted and the violet white reads on at 5.7:1.
const DARK =
  '--bg:#080b1d;--glow:#13183a;--panel:#10132a;--ink:#e8edfb;--muted:#9aa6c6;--violet:#7c3aed;color-scheme:dark';
const LIGHT =
  '--bg:#eceef6;--glow:#dfe3f7;--panel:#fff;--ink:#171b2e;--muted:#4a5470;--violet:#7c3aed;color-scheme:light';

/**
 * `title` is fixed text; `body` must already be escaped. `formAction`: the
 * sources a form on it may post to or be redirected to, past the Hub itself
 * (the browser checks the redirect after the post too).
 */
export function page(reply: FastifyReply, status: number, title: string, body: string, formAction = '') {
  return reply
    .code(status)
    .header('content-type', 'text/html; charset=utf-8')
    .header(
      'content-security-policy',
      `default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; form-action 'self'${
        formAction ? ` ${formAction}` : ''
      }; frame-ancestors 'none'; base-uri 'none'`,
    )
    .header('cache-control', 'no-store')
    .send(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="theme-color" content="#1b1e26">
<title>${title}</title>
<link rel="manifest" href="/manifest.webmanifest"><link rel="icon" href="/icons/favicon.svg" type="image/svg+xml">
<script src="/theme.js"></script>
<style>
:root{${DARK}}
@media (prefers-color-scheme:light){:root:not([data-theme=dark]){${LIGHT}}}
:root[data-theme=light]{${LIGHT}}
body{font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(ellipse at top,var(--glow) 0%,var(--bg) 60%);color:var(--ink);display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:26rem;margin:1rem;padding:1.5rem 2rem 2rem;background:var(--panel);border-radius:3px}
h1{font-size:20px;margin:.5rem 0 1rem}p{color:var(--muted)}p b{color:var(--ink)}
.logo{width:56px;height:56px}
code{font:13px ui-monospace,monospace;color:var(--ink);overflow-wrap:anywhere}
a:focus-visible,button:focus-visible{outline:2px solid var(--muted);outline-offset:2px}
a.button,button{display:inline-block;background:var(--violet);color:#fff;border:0;border-radius:3px;padding:.5rem 1rem;font:inherit;text-decoration:none;cursor:pointer}
button.secondary{background:transparent;color:var(--ink);box-shadow:inset 0 0 0 1px var(--muted)}
form.choice{display:flex;gap:.75rem;margin-top:1.25rem}
</style></head>
<body><main><img class="logo" src="/icons/favicon.svg" alt=""><h1>${title}</h1>${body}</main></body></html>`);
}
