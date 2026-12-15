# Design tokens

Every rule of `web/src/style.css` takes its type sizes, its spacing and its
backgrounds from a few custom properties at its top. A new rule uses them;
`test/web/contrast.test.ts` fails on a font size, a padding, a margin or a
gap written in pixels, and on a text colour that reads below 4.5:1.

## Type

Inter, the Aurora face (the Viewer's `docs/BRANDING.md`), bundled with the
app (`web/src/fonts`, OFL); JetBrains
Mono for code-like text only (branches, commits, keys, paths). A part's name
(a tile's, a panel section's, a sidebar zone's, a side card's) is 12 px
semi-bold capitals spaced 0.04 em; a figure (a tile's value, the next
action) is drawn tight (−0.022 em), its unit a step down beside it.

Six sizes, 14 px the body: `--fs-12` (labels, keys, tags), `--fs-13` (a
row's details: reasons, ages), `--fs-14` (body, row titles), `--fs-16`
(section headings), `--fs-20` and `--fs-28` (page titles, the next action).
Counts, ages and timers use tabular numerals.

## Spacing

Six steps for padding, margins and gaps: `--sp-1` 4 px, `--sp-2` 8, `--sp-3`
12, `--sp-4` 16, `--sp-5` 24, `--sp-6` 32. `--sp-half` (2 px) is for the
inside of a chip, a tag or a key, and the tightest gaps within one group
(the choices of a switch, a heading and its line). Widths, heights, borders
and positions stay in pixels: they are sizes, not spacing.

**Density** (Settings, per device, kept like the theme): Comfortable, the
default, or Compact, which brings the middle steps closer (`--sp-2` 6 px,
`--sp-3` 10, `--sp-4` 14) for more on a screen, a little tighter than the
Hub was before the tokens; type stays.
`web/public/theme.js` sets `data-density` on `<html>` before the first
paint.

## Surfaces

Four levels, from the page up, flat (no glow):

| Token         | Dark      | Light     | For                                                                              |
| ------------- | --------- | --------- | -------------------------------------------------------------------------------- |
| `--surface-0` | `#080b1d` | `#eceef6` | the page, and what is set into a card: fields, tags, a card's or a dialog's head |
| `--surface-1` | `#10132a` | `#ffffff` | cards, dialogs, the bar, the sidebar                                             |
| `--surface-2` | `#1c2141` | `#e2e5ee` | what is raised on them: a row that needs you, a key, a hover                     |
| `--surface-3` | `#1a1640` | `#ede9fe` | a highlight: the current view, the selection                                     |

## Shape and motion

`--radius` (3 px) for every box; `--radius-sm` (2 px) for a bar, a track or
a swatch; `--radius-pill` for a count badge. Shadows only on what floats
(`--shadow`: dialogs, menus); the dialogs', the PR panel's and the phone
drawer's backdrop is `--backdrop`.

**Controls.** A button lifts towards ink under the pointer (`--hover`) and
sinks towards the page when pressed (`--press`); the primary one lightens
(`--primary-hover`). Disabled is half opacity, never a hover. Hovers and
state changes fade over `--ease` (120 ms, easing out), never a snap; the
only thing a hover moves is a tile's arrow, 2 px towards where it leads.

**Motion** says that something arrived; besides it, only an Urgent issue's
pulse and a highlight's moving edge move on their own ([The row](#the-row),
[Highlights](priorities.md#highlights)): the next action rises into place
when it changes (Today), a row pushed into a list on screen slides in under
a violet glow that fades (`useArrival` in `web/src/WorkRow.tsx`; not when
the reader clicked or typed in the 3 seconds before: a filter, a page they
asked for), and the PR
panel comes in from its edge. With
`prefers-reduced-motion`, a fade or the glow alone. A theme change is
instant (`public/theme.js` holds the fades for that frame).

**The bar** and the panel's head are the card's level, see-through, the page
blurred under them as it scrolls.

**Focus.** One ring for everything the keyboard reaches: 2 px of
`--violet-light`, 1 px off the edge (inside the edge for a field that fills
its dialog). A field shows it round its whole box, never as a border colour.

## Pages

The bar names the page: a page never repeats it as a title. It opens on one
muted lead line (`.page-lead`: counts, or what the page is for), with its
tools on the right of it (View as, a search). Every page is centred beside
the sidebar: 920 px wide to read, 1180 px for the pages of columns and tiles
(Today, Pulse, Pull requests, the Control room, My machines once a PC
reports).

Until its first read, a card says `Loading…`; when the read fails, why, in
red (`Pending` in `web/src/widgets.tsx`), never `Loading…` for ever. An
empty list says so in muted words. What folds shows one chevron before its
summary (`summary.fold`), turned down when open.

An address that is no page answers a browser with a page in the sign-in
pages' look that says so and leads to the start page; an API call keeps
its JSON 404.

## Colour means state

Violet for focus, selection and the one primary button; red for broken (red
CI, a conflict, stuck, Urgent); orange for a decision a human must take;
amber for slow, or waiting on you; teal for QA and builds; green only for a
status dot: a healthy row shows no colour, a healthy tile's value is in
ink after a green dot (`Big` in `web/src/Pulse.tsx`), and the Hub's state is
green only when updates arrive and GitHub is read (`web/src/Status.tsx`).
The current choice (the sidebar's page, a tab, a span, a segmented option)
sits on the one violet wash (20% violet on the card's level, in ink); a
pressed chip is solid violet. A board Priority is a muted tag, Urgent in
red, wherever it shows. Something working (an agent, a session) is said in
ink: teal stays QA's and builds'. An undoable change says so with **Undo**
for 8 seconds (`web/src/UndoLine.tsx`) rather than a confirm first. One
that can't be undone (words lost, a write to GitHub) asks on a line in its
place, what will happen and two buttons (`web/src/ConfirmLine.tsx`), not
the browser's own dialog (Ideas and the Showcase so far; the other pages
still use it). A change that didn't go through says so where it
was asked, under its idea, release or form (`web/src/FailedLine.tsx`), not
at the top of the page.
Where a row's state is a fact rather than something to act on (merged, an
idea's stage, where a Showcase entry came from, a section's name), it is a
muted tag or a muted part name, with no colour of its own. One primary
button at a time: an open form's submit; the button that opens a form is
plain. An inline form takes focus into its first field and gives it back
to what opened it once it closes (`web/src/useFormFocus.ts`); placeholders
are in the muted ink.

Each text colour (`--ink`, `--muted`, `--muted-dim`, `--violet-light` and the
state colours) reads at 4.5:1 or more on the page and the cards, in both
themes; ink, muted and violet-light on every level; white (`--on-accent`) on
violet and indigo. The state colours are not checked on the raised and
highlight levels: none is written there. The dialogs' backdrops are a
see-through navy, not a surface. The light theme is the
dark one's roles moved in lightness.

## The row

Every list draws its items with one row (`web/src/WorkRow.tsx`): Today, a
person's page, Pull requests, Reviews, My machines and the Board (My PRs and
Contribute keep Contribute's rows).

- **Line 1**: the state's icon, the title (one line, cut with an ellipsis),
  then the number, muted, and a violet dot when the PR moved since your
  last visit (named with what happened: the header's chip lists them).
- **The keyboard**: `j`/`k` put the focus on a row's title (its own focus
  ring), or on the row itself when it has no link.
- **Line 2**: what to do or what it waits on, in a few words, in the
  state's colour ("Fix red CI", "Rebase", "Review it", "Test it",
  "Decide"; on someone else's page, what they wait on), then one detail.
  Healthy states (CI OK, a review pending) are not written.
- **At the end**: at most two tags (the hat, when someone wears several; the
  Priority, or the entry that placed it), the avatar of whose it is (their
  initial in a colour of their own, to their page), and the age, amber when
  slow and red when stuck, never coloured otherwise. On a phone, one tag and
  never the hat: the role picker already says which.
- **The rail** on the left is the state's colour; a healthy row has none.
- **An Urgent issue** (Today, the Board, Contribute) has a red rail and a
  red tint fading to the right, and on Today and the Board a filled alert
  icon. Where it moves, a red glow swells and fades round it every 2.6
  seconds, slow enough never to count as flashing: on the Board and
  Contribute always, on Today in Act now and Up next, where Urgent is the
  first Priority to move ([Highlights](priorities.md#highlights)).
  Elsewhere, and for `prefers-reduced-motion`, a still red outline.
- **A click** on a PR or an issue opens its side panel; Ctrl, Cmd or a middle
  click, GitHub.
