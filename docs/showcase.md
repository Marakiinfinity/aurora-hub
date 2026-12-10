# Showcase

What is coming in the next release and what each release brought, in
words a user reads, at `/showcase` (the sidebar's Team zone; issue #146).
The Viewer's own release notes on GitHub list the PRs as their authors
titled them (`fix(chat): …`), generated from their type labels; the
Showcase reads in the same sections, as the community managers write it.
It stays inside the Hub, behind sign-in (the owner's choice): to post it,
copy it.

The page is `web/src/Showcase.tsx`, its rule `src/widgets/showcase.ts`,
its entries `src/showcase/store.ts`.

## Who does what

| Who                                    | Can                                                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Everyone signed in                     | read the entries of the next release and of each stable release, copy them as Markdown                                           |
| A community manager (`community` role) | edit an entry, fold several into one, delete one, hide a PR, show an internal one; put an issue on the roadmap; it is their home |
| A planner                              | the same                                                                                                                         |

Writes come from the Hub's own page, with the person's session: no agent
writes the Showcase. Nothing reaches GitHub: entries live in the Hub's
database.

## The releases

The same as [Releases](dashboard.md#releases): stable releases only, a PR
in the first one published after it merged. On top, **Coming in the next
release**, open: what merged since the latest. Each release below is
folded to its line until opened.

## Sections

The sections of the Viewer's release notes (its `.github/release.yml`), in
their order: **⚠️ Breaking changes**, **✨ New features**, **🐛 Fixes**,
**⚡ Performance** and **Other changes** (the owner's choice). Maintenance
and docs are left out (below). In a section, the entry with the newest
merge comes first.

## Auto entries

Every merged PR no written entry tells of has an **auto entry**, kept
nowhere, made from the PR:

- its **title**: the PR's, without its `type(area):`, its first letter a
  capital (`fix(render): cloud shadows` → "Cloud shadows");
- its **blurb**: the description's **What it is for**, which the Viewer's
  template asks to be written from the user's point of view: plain text,
  links keep their words, cut at a sentence past 400 characters; none
  when the PR has no such section;
- its **section**: from its title's type, as the release notes sort it
  (`feat` New features, `fix` Fixes, `perf` Performance, a `!` Breaking
  changes, anything else Other changes).

Everyone reads them; the editors see them marked **Auto**. A new merge
shows at once, with nothing to do.

## Written entries

An editor **edits** an auto entry (its section, title of 120 characters at
most, blurb of 1000): saved, it is written, and stays as written. A
written entry:

- tells of one or more **merged PRs**, each in one entry at most, and
  shows under the release of its **newest** PR: the one that finished it;
- can be **held until released**: an entry of the next release a reader
  doesn't see (a security fix), nor any auto entry of its PRs, until its
  release is out. The editors see it marked; Copy as Markdown leaves it
  out of the next release. It holds the Showcase only: Releases and Builds
  still list every merged PR by its title (the owner's choice for them);
- an edit or a fold keeps the entry's PRs of a release older than the
  page read, which it can't show;
- can be changed to take a PR out (it gets its auto entry back), or
  deleted (all its PRs get theirs back).

## Folding entries together

A project of several PRs reads as one line: an editor ticks its entries,
auto or written, and **Fold together**. The form starts from the first
written one picked (else the first picked), with every PR of them all
and the first of their sections; saved, it replaces them. Saving refuses
(409, nothing changed) when one of the written entries was deleted or
folded by someone else meanwhile. Deleting the fold gives each PR its auto
entry back.

## Left out

PRs whose title's type is internal (`refactor`, `test`, `ci`, `build`,
`chore`, `docs`, `revert`, `style`), and those of the `tooling` area
whatever their type (`feat(tooling): …`, the owner's choice), have no
entry unless an editor shows them. An editor can also **Hide** any auto
entry a user wouldn't notice. **Left out**, folded, lists them all;
**Show** gives one its auto entry back. Bots' PRs are never there, as on
Releases.

## Copy as Markdown

Each release with entries copies as a changelog, ready to post, its
authors credited as the Viewer's release notes do (every author of the PRs
folded into an entry, once each):

```markdown
## Aurora Viewer v1.1

### ✨ New features

- **A dark theme**: Easier on the eyes at night. by @dana

### 🐛 Fixes

- **Cloud shadows** by @dana, @erin
```

The next release's heading is "Coming in the next release".

## The roadmap

On top, **On the roadmap**: what is planned, not promised. An editor adds
an open issue by its number, in their words (its section, a title, which
starts as the issue's own, and a blurb), changes them, or takes it off.

- In a section, the first picked comes first; an issue the board has **In
  progress** says so.
- **Shipped**: once a PR naming its issue (`Closes` or `Refs`) merges,
  the item leaves the roadmap, and that PR's entry, under its release,
  takes the item's words, marked **From the roadmap**: written once. Every
  PR naming the issue that no written entry tells of is folded into it
  (whatever its type; one an editor hid stays hidden). Editing it makes it
  a written entry, as any other.
- **Closed without a merge**: an issue closed (or gone) with no PR merged
  for it leaves the roadmap for the readers; the editors see it so marked,
  to take off, or keep while they decide.
- A reader whose access doesn't show the issue reads its words, without
  its number.
- **Copy as Markdown** gives it under "On the roadmap", "_Planned, not
  promised._", by section, an item in progress said so.

## Later

The open PRs, blurbs an agent drafts, and the Feature ideas linked
(TASKS.md).
