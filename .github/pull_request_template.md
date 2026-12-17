<!-- Title: type(area): summary, e.g. fix(web): the merge queue timer stops at zero (CONTRIBUTING.md). -->

Closes #<issue> (or "No issue")

## What it is for

<!-- 2–3 sentences, from the user's point of view. -->

## What changes

<!-- Short bullets by area: server, web app, database, CI, docs. New settings with their default. -->

## GitHub access

<!-- "None" or the new App permission / webhook event / GraphQL field / kind of write, and why. The Hub writes only through its write path (docs/writes.md). -->

## Screenshots

<!-- UI changes, with fixture data only: scripts/pr-screenshots.sh prints the Markdown (CONTRIBUTING.md, "Screenshots"). -->

## Limits and follow-up

<!-- What this PR leaves undone: follow-ups, known limits, what to check once deployed. "None" if nothing. A maintainer files them in the plan at merge (AGENTS.md, "The Plan"). -->

## Tests

- [ ] `scripts/npm.sh run lint`, `typecheck` and `test` pass
- [ ] Browser tests pass (`test:e2e`), or the change has no UI
- [ ] A migration comes with any schema change
- [ ] README / docs updated
