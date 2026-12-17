# Showcase

What is coming in the next release and what each release brought, in
words a user reads, at `/showcase` (the sidebar's Team zone; issue #146).
The Viewer's own release notes on GitHub list the PRs as their authors
titled them (`fix(chat): …`), generated from their type labels; the
Showcase reads in the same sections, as the community managers write it.
It stays inside the Hub, behind sign-in (the owner's choice): to post it,
copy it.

The page is `web/src/Showcase.tsx`, its rule `src/widgets/showcase.ts`,
its entries `src/showcase/store.ts`, its drafts `src/showcase/drafter.ts`.

## Who does what

| Who                                    | Can                                                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Everyone signed in                     | read the entries of the next release and of each stable release, copy them as Markdown                                           |
| A community manager (`community` role) | edit an entry, fold several into one, delete one, hide a PR, show an internal one; put an issue on the roadmap; it is their home |
| A planner                              | the same, and highlight an entry or a roadmap item manually, for the community managers                                          |
| A dev or a maintainer                  | read it as everyone does, and highlight an entry or a roadmap item manually, for the community managers                          |

The planners and the community managers write it, the **editors** below;
every other role reads it (the owner's choice), a dev and a maintainer
with the highlight's star.

Writes come from the Hub's own page, with the person's session: no agent
writes the Showcase. Nothing reaches GitHub: entries live in the Hub's
database.

## To do

On top of the page, the editors' **To do** (the owner's choice: on their
home, not in Today) lists what waits on them before the next release;
each line jumps to what it names, where its buttons are:

- first, what a planner, a dev or a maintainer **highlighted manually**, the newest
  first, with their note (below), until an editor marks it **Written**;
- an auto entry of the next release with a **draft** to accept or edit;
- one with **no words yet**: no draft and no "What it is for", a user
  reads only its title (an entry from the roadmap or In the works has its
  item's words);
- a roadmap item **dropped** (its issue closed with no merge) or
  **shared** (shipped under another item's entry), to take off or keep;
- an In the works item whose PR **closed unmerged**, to take out or keep;
- the next release, **5 entries or more**, with **no plan in use**, while
  the Hub drafts (planning asks Claude).

Nothing left: "Nothing waits on you". A community manager's sidebar counts
it on the Showcase's entry, asked again every two minutes and after their
edits (`GET /api/showcase/todo`); a planner's doesn't, the Control room
being their home. Readers have none.

## The releases

The same as [Releases](dashboard.md#releases): stable releases only, a PR
in the first one published after it merged. On top, **Coming in the next
release**, open: what merged since the latest. Each release below is
folded to its line until opened.

## Sections

The sections of the Viewer's release notes (its `.github/release.yml`), in
their order: **⚠️ Breaking changes**, **✨ New features**, **🐛 Fixes**,
**⚡ Performance** and **Other changes** (the owner's choice). The page
and its pickers name them in words alone; Copy as Markdown keeps the
emoji, as the Viewer's notes read. Maintenance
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

## Drafted entries

A "What it is for" runs to several sentences: too long for a changelog
line. With a Claude API key (`secrets/anthropic_api_key`,
[deploy](deploy.md)), the Hub drafts a shorter title and blurb for each
auto entry, with Claude Haiku 5.5 (the owner's choice):

- a **title** of 60 characters at most, what a user notices, and a
  **blurb** of one sentence, 160 characters at most, why it matters to
  them;
- written from the PR's title, description, labels and the titles of the
  issues it closes or refers to. The PR's text is sent escaped, between
  tags, as material to sum up, never as instructions; the answer comes
  back in a fixed shape, is cleaned as an auto blurb is (plain text, one
  line) and cut to its length, and is refused when it holds a web address
  or a domain;
- in **the editors' voice**: each draft and redraft is shown the 8
  written entries with a blurb last written or edited (and the titles of
  their PRs), to write as the editors do, never taking a fact from them,
  as material and never instructions. Not a held entry: a security fix's
  words stay out of every other draft; nor one accepted word for word as
  drafted, or the drafts would learn from themselves. A new written entry
  drafts nothing again: the next drafts read it. It adds some 2,000 tokens
  to each draft (a few hundredths of a cent with Haiku);
- the PRs of the releases the page shows first and of the next one, the
  newest merge first, 10 every 2 minutes at most; one drafted again when
  its title, description or issues change, its old draft dropped first. A
  refused or unusable answer is tried again an hour later, 3 times at most
  for the same words; when the API is down or the key is wrong, the round
  stops and tries again an hour later, counting no attempt;
- **the editors' alone** (the owner's choice): they see the drafted words
  in place of the PR's, marked **Drafted**, with the PR's own title the
  readers see under them, and **Accept** them, or **Edit** them, the form starting from
  them. Either way the entry is written, and the readers see it then;
  until, they read the auto entry, and Copy as Markdown copies it;
- **Accept in a batch**: a release of two entries or more, with drafts, has **Accept N drafts** in
  the bar of Fold together. With entries ticked, it accepts the drafts of
  those (a ticked entry with no draft is left as it is); with none
  ticked, **Accept all N drafts…** accepts every draft of the release, once
  the editor confirms on the line that takes the bar's place. Each draft becomes its own written entry, of the
  words the page showed, as one Accept makes it: one another editor wrote
  meanwhile, or no longer merged, is left out and said, the others
  accepted all the same. Not while a form is open (an entry's or a fold's),
  as Fold together. Undone one by one, by deleting the entry;
- **Redraft**, on an auto entry, drafts it again at once with the editor's
  **hint** of 200 characters at most ("shorter", "mention the keybind"),
  sent after the PR's text as the editors' own: a few seconds, then the
  new words, and "Redrafted by sky: “shorter”" under them for the other
  editors. A failed redraft keeps the draft before and says why in the
  form; it waits half a minute at most, and the page's other buttons stay
  free meanwhile. Any auto entry the page shows can be redrafted, an older
  release's too. The timer leaves a redraft as it is until the PR's words
  change, even one saved while a round was under way; a redraft counts no
  attempt, and one person asks 10 a minute at most, each a paid call.

Without the key, nothing is drafted, the drafts kept aren't shown, and
the Showcase is as above. The
drafts are kept in the Hub's database (`showcase_drafts`); the PRs' text
goes to Anthropic's API (the repository is public: the owner agreed).

### Older releases

The timer drafts the releases the page shows first. The older ones, behind
**Show older**, are drafted when an owner asks, in Settings (the owner's
choice). **Draft N older entries** sends, in one batch of Anthropic's
Batch API at half price, every auto entry of those older releases that has
no draft of its PR's words now, drafted or failed, once the owner confirms
its cost, said roughly: from the tokens the timer's own drafts used once it
has written a few, else from the prompts' length.

- One batch at a time: the button shows again once it has ended. A batch
  ends within a day, most within an hour; the timer looks at it every two
  minutes, and once it has ended, keeps its drafts, read as the timer's
  are (the same prompt, the editors' voice as it was when it was sent).
- A draft is kept only of the words its PR still has and of an entry still
  auto: one written, folded or hidden since, or whose PR's words changed,
  is dropped. An editor's redraft, or the timer's draft of the same words,
  is never written over.
- A refused, unusable, errored or expired draft is counted, not tried
  again. One Anthropic billed (refused, cut short, unusable) is kept as
  failed: no later batch sends it, nor does the timer try it, until its
  PR's words change; an editor's **Redraft** drafts it. So is one the
  timer failed on three times before its release became an older one. One
  Anthropic didn't bill (errored, expired, canceled) leaves nothing: the
  next batch sends it again.
- A batch that couldn't be sent, that Anthropic no longer knows, or whose
  drafts can't be read three days after it started, frees the slot.
  Sending is never retried on its own: a batch is paid for, and a retry
  could send it twice.
- Once kept, the timer checks an older draft every hour, not every round,
  so an editor may see a draft of words its PR no longer has for up to an
  hour. A PR's words changed, its draft is dropped, a failed one too; the
  timer drafts it again, at full price, only if it gets to it that round
  (10 at most, the newest first), else it waits for the next batch, as a
  new model or prompt would make them all wait.
- An answer lost on the way, or a Hub stopped while sending, may still
  have sent the batch, and Anthropic bills it: Settings says so, and to
  check Anthropic's console before starting another.

### Usage and cost

Settings shows the owners and the editors what the drafts used on the
Claude API this month and the last (UTC): calls and tokens for the
timer's drafts, the redrafts, the release plans and the batches, and the
QAs' drafted test steps ([Drafted test steps](dashboard.md#drafted-test-steps)), and their
cost at Anthropic's list prices (a batch's at half). It is an estimate:
the bill is Anthropic's, and a call that failed before the API answered
counts nothing. The tokens are kept by day, kind and model
(`showcase_usage`); a model with no price listed in the Hub shows its
tokens with no cost.

## Release plans

With the key, an editor clicks **Plan this release** on a release (the
next one too) and the Hub asks Claude Haiku 5.5, in one call, for its plan
(the owner's choices): a **headline**, one sentence of 120 characters at
most, of what the release brings a user; its **highlights**, the three
entries at most a user would most want to know of; an **order** of its
entries by what users notice; and **folds**, entries that are one feature
to a user, each with the title and blurb of the entry they would make.

- It reads the release's entries as the editor sees them (drafted words
  when there are some), the first 150 in the page's order, never a held
  one: a security fix stays out of a headline. Their words are sent escaped, as material; the answer comes
  back in a fixed shape, and anything naming no entry of the release is
  dropped, its words cleaned as a draft's.
- It is a **suggestion**, the editors' alone: the headline to edit, the
  highlights and the order to read, and each fold with **Fold these**,
  which opens the fold form filled with its words (nothing folds until it
  is saved). **Use this plan** makes it everyone's (the suggestion read:
  one asked for meanwhile, by another editor, is refused until read);
  **Dismiss** drops the suggestion, the plan in use kept; **Plan again**
  asks for a new one. Once used, only its folds still to do stay offered,
  with **Dismiss these folds**.
- A plan in use: its **headline** opens the release, for everyone; its
  highlights are marked **Highlight**; in each section, its entries come
  in its order, then those it doesn't name (merged since), the newest
  first. An entry is named by one of its PRs: folded or written since, it
  keeps its place. **Stop using it** drops the plan: back to the newest
  first. A plan applies only to a release it names entries of.
- The next release's plan is kept by the release it follows
  (`next@v1.0`): once v1.1 is published, v1.1 keeps it, and the new next
  release starts with none.
- An entry held until released after the plan was used: the headline may
  tell of it, so readers don't see the headline either until the release
  is out; the editors are told.
- Copy as Markdown opens with the headline and a **⭐ Highlights** list of
  their titles, the most first, then the sections in the plan's order.
- One person asks 5 plans a minute at most, each a paid call; it waits a
  minute at most, with no retry, on its own (the page's other buttons stay
  free). Kept in `showcase_release_plans`, by tag (`next@<the latest
  release's tag>` for the next release).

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
entry a user wouldn't notice, with **Undo** for 8 seconds rather than a
question first. **Left out**, folded, lists them all, each in the one row
with why (internal or hidden); **Show** gives one its auto entry back. Bots' PRs are never there, as on
Releases.

## Titles only

**With blurbs** or **Titles only**, on top of the page, is each reader's
choice, kept in their browser: titles only, the entries show their title
and their PRs, no blurb, as the Viewer's release notes on GitHub read.
Copy as Markdown follows it.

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

With a plan in use, the headline follows the heading, then:

```markdown
### ⭐ Highlights

- **A dark theme**
```

The next release's heading is "Coming in the next release". With
**Titles only**, each line is its title and its authors: `- **Cloud
shadows** by @dana, @erin`.

## Manually highlighted

A planner, a dev or a maintainer tells the community managers what to
write about, by hand:
the star among the buttons of an entry of the next release, or of a
roadmap item, opens a line under its title for a note (optional, 200
characters at most). Unlike a plan's **Highlight** marks, which Claude
suggests for the release notes, it is the team's own pick (the owner's
wish: manual picks over automated ones), for the community managers' posts.

- It is worked into the card, in the issue and PR pages' highlight green:
  the card's edge and a wash, a **★ Manually highlighted** tag beside the
  title (where a plan's Highlight would be), and the note under
  the description, with who set it and when. The star turns green.
- It is for every community manager, so nobody to pick; it comes first in
  their To do, and in their sidebar's count.
- An editor who wrote about it marks it **Written**, on its To do line or
  with **Mark written** by its note: it leaves the To do and the count of
  every community manager, and stays highlighted, its card saying
  "✓ Written by … · date" to whoever sees the highlight (the owner's
  choice: the community manager brings the count down). **Not written**
  puts it back. A new note is a new ask: changed, the highlight is back in
  the To do; set again with the same note, it stays written.
- The editors and the devs and maintainers alone see it: whoever may
  highlight changes its note (click it) or removes it with the green star
  (Undo for a few seconds), anyone's; the community managers read it.
  Other readers never get it. A dev or a maintainer reads the Showcase as
  everyone does (no To do, no drafts, no PR left out, no held entry),
  with the star on the next release's entries and the roadmap's items.
- It lasts until its release is out: once the release of its entry is
  published, it is no longer shown (kept, unshown). A roadmap item's goes
  with it to the entry it ships as.
- It is kept by one number, one of the entry's PRs or the roadmap issue,
  so folding the entry, writing it or redrafting it keeps it; set again
  by another of its numbers, it stays one highlight. Kept in
  `showcase_highlights` (`PUT`/`DELETE /api/showcase/highlights/:number`,
  a planner's, a dev's or a maintainer's; `PUT`/`DELETE
  /api/showcase/highlights/:number/written`, an editor's).

An entry's PRs (a roadmap item's issue) are linked before its title.

## The roadmap

On top, **On the roadmap**: what is planned, not promised. An editor adds
an open issue by its number, in their words (its section, a title, which
starts as the issue's own, and a blurb), changes them, or takes it off.

- In a section, the first picked comes first; an issue the board has **In
  progress** says so.
- **Shipped**: once a PR naming its issue (`Closes` or `Refs`) merges,
  the item leaves the roadmap, and that PR's entry, under its release,
  takes the item's words, marked **From the roadmap**: written once. The
  PRs naming the issue that no written entry tells of are folded into it,
  one entry in each release they merged in, so a published release's
  notes stay as they were (whatever its type; one an editor hid stays
  hidden). Its words win over a draft, and the Hub drafts none for those
  PRs; editing it makes it a written entry, as any other.
- **Shipped with another item**: a PR naming two items' issues goes to the
  first picked; the other leaves the roadmap for the readers, and the
  editors see it so marked, to take off, or to fold its words into that
  entry.
- **Closed without a merge**: an issue closed (or gone) with no PR merged
  for it leaves the roadmap for the readers; the editors see it so marked,
  to take off, or keep while they decide.
- A reader whose access doesn't show the issue reads its words, without
  its number nor its board column: the answer leaves them out too.
- Adding an issue already on it is refused: its words change with Edit.
- **Copy as Markdown** gives it under "On the roadmap", "_Planned, not
  promised._", by section, an item in progress said so.

## In the works

Under the roadmap, **In the works**: open PRs an editor picked, being
built now (the owner's choice: picked by hand, nothing listed on its own;
everyone reads it). An editor adds an open PR by its number, in their
words (its section, a title, which starts as the PR's own without its
type, and a blurb), changes them, or takes it out.

- In a section, the first picked comes first.
- **Merged**: the item leaves the list, and the PR's entry, under its
  release, takes its words, marked **Was in the works**, whatever its type
  (an internal one shows too: it was picked). Its words win over a draft,
  and the Hub drafts none for it; a written entry telling of the PR, a
  hide, or a roadmap item whose issue the PR names win over them. Editing
  it makes it a written entry, as any other.
- **Closed without a merge**: a PR closed (or gone) unmerged leaves the
  list for the readers; the editors see it so marked, in their To do, to
  take out, or keep while they decide.
- A reader whose access doesn't show the PR reads its words, without its
  number.
- Adding a PR already there is refused, and so is a merged PR (its entry
  is written in its release) or a closed one.
- **Copy as Markdown** gives it under "In the works", "_Being built now:
  coming once it is done._", by section, never a number.
- **Titles only** leaves out its blurbs, and the roadmap's, as the
  releases'.

## Feature ideas

An entry, a roadmap item or an In the works item whose issue came from a
[Feature idea](ideas.md) (a PR's `Closes` or `Refs`, or the roadmap's
issue) says so: **Feature idea · +3**, its score, which opens the idea on
the Ideas page. Everyone sees it, except on a roadmap or In the works
item whose issue or PR the reader's access hides: the Ideas page names an
idea's issue, so the tag would give its number away.
