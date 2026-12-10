# Showcase

What is coming in the next release and what each release brought, in
words a user reads, at `/showcase` (the sidebar's Team zone; issue #146).
Releases lists the PRs as the developers titled them; the Showcase tells
of them as the community managers write it. It stays inside the Hub,
behind sign-in (the owner's choice): to post it elsewhere, copy it.

The page is `web/src/Showcase.tsx`, its rule `src/widgets/showcase.ts`,
its entries `src/showcase/store.ts`.

## Who does what

| Who                                    | Can                                                                                    |
| -------------------------------------- | -------------------------------------------------------------------------------------- |
| Everyone signed in                     | read the entries of the next release and of each stable release, copy them as Markdown |
| A community manager (`community` role) | write, change and delete entries; hide a PR, show an internal one; it is their home    |
| A planner                              | the same                                                                               |

Writes come from the Hub's own page, with the person's session: no agent
writes the Showcase. Nothing reaches GitHub: entries live in the Hub's
database.

## The releases

The same as [Releases](dashboard.md#releases): stable releases only, a PR
in the first one published after it merged. On top, **Coming in the next
release**, open: what merged since the latest. Each release below is
folded to its line until opened.

## Entries

An entry has a **kind** (New, Improved or Fixed), a **title** (120
characters at most), an optional **blurb** (1000) and the **merged PRs**
it tells of: one or several, so a feature that took three PRs reads as one
line. A PR is in one entry at most.

- An entry shows under the release of its **newest** PR: the one that
  finished it.
- In a release, New comes first, then Improved, then Fixed; in each, the
  entry with the newest merge first.
- The kind starts from the PRs' titles: a `feat` makes it New, only
  `fix`es make it Fixed, anything else Improved. It can be changed.
- **Held until released**: an entry of the next release a reader doesn't
  see (a security fix) until its release is out. The editors see it with a
  mark; Copy as Markdown leaves it out of the next release.
- Changing an entry can take a PR out of it (it goes back to To write);
  deleting it puts all its PRs back.

## To write and Left out

The editors see, under each release, the PRs no entry tells of yet: **To
write**. They pick one or more and write an entry of them, or **Hide**
one a user wouldn't notice.

PRs whose title's type is internal (`refactor`, `test`, `ci`, `build`,
`chore`, `docs`, `revert`, `style`) are left out unless shown. **Left
out**, folded, lists them with the hidden ones; **Show** puts one back
under To write. Bots' PRs are never there, as on Releases.

A reader sees the entries only, and how many PRs of a release no entry
tells of yet ("2 more changes not written up yet").

## Copy as Markdown

Each release with entries copies as a changelog, ready to post:

```markdown
## Aurora Viewer v1.1

### New

- **A dark theme**: Easier on the eyes at night.

### Fixed

- **Cloud shadows**
```

The next release's heading is "Coming in the next release".

## Later

The roadmap (issues a community manager picks, moved to the next release
when a PR naming them merges), the open PRs, blurbs an agent drafts, a
`## Release note` section in the PR template, and the Feature ideas linked
(TASKS.md).
