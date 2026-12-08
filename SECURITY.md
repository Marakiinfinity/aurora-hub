# Security policy

Aurora Hub runs on the open internet and holds a GitHub App's key, sessions,
API tokens, and the GitHub authorizations people let it keep to comment as
them (encrypted). Reports of security problems are very welcome.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private reporting
instead: the repository's **Security** tab › **Report a vulnerability**.
Include what an attacker can do, the steps to reproduce it, and the version
or commit you tested.

You should hear back within a week. Once a fix is released, the advisory is
published with credit to you, unless you prefer otherwise.

## Scope

In scope: this repository's code and its default configuration, for example:

- signing in and the team gate (`src/auth/`), sessions and personal API
  tokens, the OAuth sign-in that gives agents their tokens
  (`src/auth/oauth.ts`), and the GitHub authorizations kept to comment as
  someone (`src/auth/user-grants.ts`);
- the webhook endpoint and its signature check (`src/webhooks/`);
- the read API, the websocket and the calendar feed (`src/http/`,
  `src/calendar/`);
- anything that could make the Hub write to GitHub what its write path
  (docs/writes.md) doesn't allow, or for someone who may not ask it,
  leak a secret, show data to someone outside the sign-in teams, or show
  someone what their access leaves out (`src/access/`, `src/github/writes.ts`).

Out of scope: a particular deployment's setup (its proxy, its VM, its
secrets), GitHub itself, and denial of service by sheer traffic.

## Supported versions

Only the latest release gets fixes.
