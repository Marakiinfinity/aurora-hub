# Design tokens

Every rule of `web/src/style.css` takes its type sizes, its spacing and its
backgrounds from a few custom properties at its top. A new rule uses them;
`test/web/contrast.test.ts` fails on a font size, a padding, a margin or a
gap written in pixels, and on a text colour that reads below 4.5:1.

## Type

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

## Colour means state

Violet for focus, selection and the one primary button; red for broken (red
CI, a conflict, stuck, Urgent); orange for a decision a human must take;
amber for slow, or waiting on you; teal for QA and builds; green only for a
status dot: a healthy row shows no colour.

Each text colour (`--ink`, `--muted`, `--muted-dim`, `--violet-light` and the
state colours) reads at 4.5:1 or more on the page and the cards, in both
themes; ink, muted and violet-light on every level; white (`--on-accent`) on
violet and indigo. The state colours are not checked on the raised and
highlight levels: none is written there. The dialogs' backdrops are a
see-through navy, not a surface. The light theme is the
dark one's roles moved in lightness.

## The row

Every list draws its items with one row (`web/src/WorkRow.tsx`): Today, a
person's page, Pull requests, My machines and the Board.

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
  slow and red when stuck, never coloured otherwise.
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
