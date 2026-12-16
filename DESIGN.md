---

name: Aurora Hub
description: The team's GitHub work on one live, self-hosted page that says what waits on you, and why.
colors: {
surface-0: "#0d0a20",
surface-1: "#16112f",
surface-2: "#241c48",
surface-3: "#2c1f5a",
ink: "#e8edfb",
muted: "#9aa6c6",
muted-dim: "#808cb0",
on-accent: "#ffffff",
violet: "#7c3aed",
violet-light: "#a78bfa",
indigo: "#4f46e5",
hl-green: "#34d399",
teal: "#5eead4",
success: "#4ade80",
amber: "#fcd34d",
warn: "#fb923c",
danger: "#f87171",
blue: "#7cb7fb",
pink: "#f49ac8",
gold: "#f8c57a",
periwinkle: "#a5b4fc",
sky: "#38bdf8"
}
typography: {
display: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "28px", fontWeight: 600, lineHeight: 1.15, letterSpacing: "-0.022em", fontFeature: "\"tnum\"" },
headline: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "20px", fontWeight: 600, lineHeight: 1.45 },
title: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "16px", fontWeight: 600, lineHeight: 1.45, letterSpacing: "-0.011em" },
body: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "14px", fontWeight: 400, lineHeight: 1.45 },
row-title: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "14px", fontWeight: 500, lineHeight: 1.45 },
detail: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "13px", fontWeight: 400, lineHeight: 1.45, fontFeature: "\"tnum\"" },
label: { fontFamily: "Inter, system-ui, -apple-system, Segoe UI, sans-serif", fontSize: "12px", fontWeight: 600, lineHeight: 1.45, letterSpacing: "0.04em" },
mono: { fontFamily: "JetBrains Mono, ui-monospace, monospace", fontSize: "12px", fontWeight: 400, lineHeight: 1.45 }
}
rounded: {
radius: "3px",
radius-sm: "2px",
radius-pill: "999px"
}
spacing: {
sp-half: "2px",
sp-1: "4px",
sp-2: "8px",
sp-3: "12px",
sp-4: "16px",
sp-5: "24px",
sp-6: "32px"
}
components: {
button: { backgroundColor: "{colors.surface-2}", textColor: "{colors.ink}", typography: "{typography.body}", rounded: "{rounded.radius}", padding: "8px 12px" },
button-primary: { backgroundColor: "{colors.violet}", textColor: "{colors.on-accent}", typography: "{typography.body}", rounded: "{rounded.radius}", padding: "8px 12px" },
icon-button: { backgroundColor: "{colors.surface-2}", textColor: "{colors.ink}", rounded: "{rounded.radius}", padding: "8px" },
chip: { backgroundColor: "{colors.surface-0}", textColor: "{colors.muted}", typography: "{typography.label}", rounded: "{rounded.radius}", padding: "2px 8px" },
chip-active: { backgroundColor: "{colors.violet}", textColor: "{colors.on-accent}" },
segmented: { backgroundColor: "{colors.surface-0}", rounded: "{rounded.radius}", padding: "2px" },
segmented-option: { textColor: "{colors.muted}", rounded: "{rounded.radius}", padding: "4px 12px" },
segmented-option-active: { backgroundColor: "#261b51", textColor: "{colors.ink}" },
tag: { backgroundColor: "{colors.surface-0}", typography: "{typography.label}", rounded: "{rounded.radius}", padding: "0 8px" },
field: { backgroundColor: "{colors.surface-0}", textColor: "{colors.ink}", typography: "{typography.body}", rounded: "{rounded.radius}", padding: "8px 12px" },
card: { backgroundColor: "{colors.surface-1}", rounded: "{rounded.radius}" },
card-head: { backgroundColor: "{colors.surface-0}", textColor: "{colors.ink}", typography: "{typography.row-title}", padding: "12px 16px" },
row: { textColor: "{colors.ink}", typography: "{typography.row-title}", padding: "8px 16px 8px 12px" },
row-hover: { backgroundColor: "{colors.surface-0}" },
tile: { backgroundColor: "{colors.surface-1}", textColor: "{colors.ink}", typography: "{typography.detail}", rounded: "{rounded.radius}", padding: "16px" },
tile-you: { backgroundColor: "{colors.surface-3}", typography: "{typography.body}" },
nav-item: { textColor: "{colors.muted}", typography: "{typography.body}", rounded: "{rounded.radius}", padding: "4px 8px", height: "32px" },
nav-item-hover: { backgroundColor: "{colors.surface-2}", textColor: "{colors.ink}" },
nav-item-current: { backgroundColor: "{colors.surface-3}", textColor: "{colors.ink}" },
next-action: { backgroundColor: "{colors.surface-1}", textColor: "{colors.ink}", typography: "{typography.display}", rounded: "{rounded.radius}", padding: "24px" },
dialog: { backgroundColor: "{colors.surface-1}", textColor: "{colors.ink}", rounded: "{rounded.radius}", width: "min(560px, calc(100vw - 24px))" },
bar: { textColor: "{colors.ink}", typography: "{typography.title}", padding: "8px 16px", height: "52px" },
tab-bar-item: { textColor: "{colors.muted}", typography: "{typography.label}", height: "48px" }
}
---

# Design System: Aurora Hub

This file is the overview, its tokens in the front matter. The detailed rulebook is
[docs/design.md](docs/design.md): where the two seem to differ, docs/design.md
wins and this file is the one to fix. The tokens below are copied from the top
of `web/src/style.css` (dark theme, Comfortable density, the defaults);
`test/web/contrast.test.ts` enforces them.

## Overview

**Creative North Star: "The Aurora Strip Board"**

The Hub is a strip board under the northern lights. Each piece of work is a
strip: one row, its title first, a coloured rail on its left edge when it
needs a hand. The eye goes first to the few strips in red, orange or amber,
reads the few words beside them (whose move, and why), and acts. Around
them the board is warm and alive: what invites you is violet, what went
well is green and says thank you, every part of the Hub and every chart has
its own hue, and a soft aurora glows behind the top of each page. The page
sits in a pinned tab beside the editor all day, so it has to be pleasant to
come back to and still answer "what next?" in one glance.

The world is the Aurora Viewer's night sky, lit: a warm navy leaning to
violet, stacked in four flat levels, Inter, the Viewer's violet for focus,
choice and invitation, a few state colours that each mean one thing, and
the Hub's hues for places, charts and people. Corners are almost square
(3 px) and nothing floats unless it really floats. Rejected: the glassy
SaaS dashboard (shadows and glows on every card), the GitHub clone (lists
of everything with no "why"), and the sterile grey board where nothing is
ever good news.

**Key Characteristics:**

- Dark by default, light on request; Comfortable or Compact density, per device.
- Four flat surface levels; shadows only on what floats.
- Colour means something: states, invitations, good news, places, data and people; red, orange and amber stay for what needs a hand.
- One row for every list; one way to show a PR, an issue or a person.
- Short, warm words that say whose move it is.
- Motion only to say that something arrived.

## Colors

A warm navy night with the Viewer's violet, four state colours, green for
good news and five hues for places and data, each tied to its meaning; the light theme keeps every role and moves it in lightness
(values in the sidecar and in [docs/design.md#surfaces](docs/design.md#surfaces)).

### Primary

- **Aurora Violet** (#7c3aed): focus, selection, the current choice (an active chip, a segmented option, the role picker) and the page's one primary button, with white on it (5.7:1).
- **Lilac Signal** (#a78bfa): violet as text and ink-weight marks: the focus ring, links on hover, "Open Control room", and what invites you: "Review it", "Start it", a stateless row's icon, the Me zone's icons.
- **Deep Indigo** (#4f46e5): the count badges on the nav and the role picker, and a custom role's tag, white on it.

### Secondary

- **Aurora Green** (#34d399): the aurora's second colour beside violet: the highlight's moving edge, the end of a progress bar, the last chart series, the page's glow.

### Hues (places and data, never a state)

- **Sky Blue** (#7cb7fb), **Aurora Pink** (#f49ac8), **Lantern Gold** (#f8c57a), **Periwinkle** (#a5b4fc), **Clear Sky** (#38bdf8): the sidebar zones (Me violet, Team blue, Project pink, the planners' Team page gold), the Pulse and Control room tiles' topics, a chart's series. Clear Sky is also the one state among them: something working (an agent's session, a reporter reporting).

### State

- **Broken Red** (#f87171): red CI, a conflict, stuck, Urgent; a stuck age.
- **Decision Orange** (#fb923c): a decision a human must take.
- **Waiting Amber** (#fcd34d): slow, or waiting on you; a slow age.
- **Bench Teal** (#5eead4): QA and builds.
- **Good-news Green** (#4ade80): done, merged, approved, passed, main's CI green, a clear list's check, Done today's edge, the Hub's state when all is well.

### Neutral

- **Polar Night** (#0d0a20, `surface-0`, under the aurora `--glow`): the page, and what is set into a card (fields, tags, chips, a card's or dialog's head).
- **Midnight Slate** (#16112f, `surface-1`): cards, dialogs, the bar, the sidebar.
- **Raised Dusk** (#241c48, `surface-2`): what is raised on a card: a button, a key, a hover; also the hairline between the bar or sidebar and the page.
- **Violet Hush** (#2c1f5a, `surface-3`): a highlight: the current nav item, the "You" strip on Pulse.
- **Snowfield Ink** (#e8edfb): text.
- **Frost** (#9aa6c6, `muted`) and **Dim Frost** (#808cb0, `muted-dim`): details, ages, counts, zone labels, empty lists.

### Named Rules

**The Good News Rule.** What went well is said, in green, and kindly: a merge, an approval, a clear list ("All clear: nothing waits on you"), the day's work ("Nice work today, thank you."). A healthy row still carries no rail and lists don't write "CI OK" on every row: colour goes on what invites and what went well, not on noise. Detail: [docs/design.md#colour-means-something](docs/design.md#colour-means-something).

**The Kept Alarm Rule.** Red, orange and amber mean broken, a decision and slow, and nothing else; the hues never stand in for a state. However colourful the page, what needs a hand is found first.

**The One Primary Rule.** One primary (solid violet) button per view; the current choice sits on the violet wash.

## Typography

**UI font:** Inter (bundled, OFL), falling back to system-ui; a variable face drawn at 400, 500 and 600.
**Mono font:** JetBrains Mono at 400, for code-like text only: branches, commits, keys, paths.

Six sizes on a 14 px body, tabular numerals on every count, age and timer.
The full rules are in [docs/design.md#type](docs/design.md#type).

### Hierarchy

- **Display** (600, 28 px, 1.15, -0.022 em): the one figure that answers the page: Today's next action, a Pulse tile's value (its unit a step down at 16 px).
- **Headline** (600, 20 px): a panel's title, a person's name on their sheet.
- **Title** (600, 16 px): the bar's page name and a page's section headings (Act now, Up next, a lane).
- **Body** (400, 14 px, 1.45): text, buttons, nav items; a row's title at 500.
- **Detail** (400, 13 px): a row's second line, ages, numbers.
- **Label** (600, 12 px, 0.04 em, capitals): the name of a part: a tile, a side card, a sidebar zone, a panel section. Tags, chips and keys are 12 px too, in sentence case.

### Named Rules

**The Sentence Case Rule.** Every label, heading, button and tab is written in sentence case ("Suggest open issues", not "Suggest open issues"). Capitals come only from CSS on part names; proper names and GitHub's own Status names keep their spelling.

## Layout

A 232 px sidebar and a sticky 52 px bar frame every page. Under 1200 px the
sidebar folds to a 60 px icon rail; under 600 px, or on a touch screen under
720 px, it becomes a drawer behind a fixed bottom tab bar (48 px targets, up
to five tabs, kept together on a wider touch screen). Pages centre
in the room beside the sidebar: 920 px to read, 1180 px for pages of columns
and tiles (Today, Pulse, Pull requests, Control room, My machines). Today
puts the main column beside a column of side cards, which drops under it on
the rail and the phone; Pulse is a grid of tiles at least 300 px wide.

Spacing is a six-step scale from 4 to 32 px plus a 2 px half step; Compact
density tightens the middle three steps (8/12/16 to 6/10/14) and leaves type
alone. Sizes, borders and positions stay in pixels. Detail:
[docs/design.md#spacing](docs/design.md#spacing) and
[docs/design.md#pages](docs/design.md#pages).

## Elevation & Depth

Flat. Depth comes from four tonal levels, not from light: the page is the
deepest, cards one step up, raised controls one more, and the highlight
level for the current choice. A card's head is set back into the page's
level, a band inside the card. Shadows exist only on what floats.

**Shadow Vocabulary**

- **Float** (`0 12px 40px rgb(0 0 0 / 0.5)`; light theme `rgb(23 27 46 / 0.18)`): dialogs, menus, pickers and popups.
- **Float with edge** (Float plus `0 0 0 1px` of Lilac Signal at 20%): menus and popups that open over a card of the same level (the picker, the planner's popup).
- **Backdrop** (`rgb(7 11 31 / 0.55)`, 4 px blur): behind a dialog, the PR panel and the phone drawer. It is a veil, not a surface.

The bar and a panel's head are the card's level at 82% with the page blurred
under them as it scrolls: translucency, not shadow.

### Named Rules

**The Only What Floats Rule.** A box-shadow on anything that sits in the page's flow (a card, a tile, a row) is wrong. The one exception is the Urgent pulse, a red glow that is a state signal, not depth.

## Shapes

Almost square. Every box takes a 3 px radius (cards, buttons, chips, tags,
fields, dialogs); a bar, a track or a swatch takes 2 px; a count badge is a
pill; avatars and status dots are circles. Edges are drawn by tone rather
than lines: a card has no border, a tile has a 1 px border in Raised Dusk,
and the only thick line is the row's 3 px state rail on its left edge.
Detail: [docs/design.md#shape-and-motion](docs/design.md#shape-and-motion).

## Components

### Buttons

Quiet slabs that lift under the pointer. A button is Raised Dusk with ink text
(8 by 12 px, 3 px corners). Hover lifts towards ink, press sinks towards the
page, both over 120 ms easing out. The primary button is Aurora Violet with
white text and lightens on hover. Disabled is half opacity with no hover. An
icon button is the same slab, square (8 px padding), with a visible name.

### Chips and segmented choices

Small set-in choices. A chip is set into the page's level (2 by 8 px, 12 px
muted text, its count in ink); the current chip is violet with white text. A
segmented switch is a Polar Night trough with 2 px gaps; the active option
sits on the violet wash, in ink, as the sidebar's current page and a tab do. Both filter what a list shows.

### Tags

Set-in 12 px semi-bold words on Polar Night, coloured by tone (a role, the
Priority, the hat). A row carries at most two, one on a phone.

### Fields

Set into the card, Polar Night with ink text and no border; focus shows the
violet ring round the whole box, never as a border colour.

### Cards

A card is Midnight Slate with 3 px corners and no border or shadow; its head
is a Polar Night band with a 14 px semi-bold name and a muted count on the
right. A side card (Today's Done today, My PRs, Main) names itself with a
label in capitals. What folds shows one chevron before its summary, turned
down when open.

### Navigation

The sidebar groups pages in zones (Me, Team, Project) under Dim Frost
capitals, under the Aurora wolf drawn in Lilac Signal. A nav item is a 32 px
muted row with an outline icon; hover raises it to Raised Dusk; the current
page sits on a violet wash (20% Aurora Violet), stronger than a hover, in
semi-bold ink with a violet icon. The role picker at the top is a segmented
switch, each role's Deep Indigo count after its name. The foot (Team,
Settings, the Hub's state, you) stays in sight; the pages scroll between.
On the rail the labels go and the icons stay, each named beside it on hover
and focus, and one button opens the roles; on a phone, the bottom tab bar
and a drawer take over.

### The row (signature)

The one row of every list: a state icon, a one-line title and a muted
number; under it, what to do in the state's colour and one detail; at the
end, up to two tags, the avatar (an initial on a colour of the person's
own), the age (amber slow, red stuck) and a star. The left rail carries the
state's colour and is absent when all is well; the icon is violet when the row carries no state, green for a merged PR. An Urgent issue adds a red
tint and, where it moves, a slow red pulse. Full anatomy:
[docs/design.md#the-row](docs/design.md#the-row).

### Next action (signature)

Today's answer to "what next?": a card with a full outline and a wash of its
state's colour (violet when it has none) from the top-left corner, a round tinted icon, the action as
the page's one display line, the item under it, and the primary button on
the right. It rises into place when it changes.

### Tiles

Pulse's tiles are links: Midnight Slate with a hairline border and a top
edge in their topic's hue, a part name in capitals in that hue, a display figure with its unit, and one or two lines. Hover
tints the border towards violet and slides the arrow 2 px; the "You" strip
on top sits on Violet Hush.

### Dialogs and panels

A dialog is Midnight Slate with the Float shadow over the Backdrop, its head a
Polar Night band. The side panel slides in from its edge; its head is
translucent like the bar.

## Do's and Don'ts

### Do:

- **Do** take every size, step and colour from the tokens at the top of `web/src/style.css`; a font size, padding, margin or gap in pixels fails `test/web/contrast.test.ts`.
- **Do** write sentence case for every label, heading, button and tab.
- **Do** draw icons from Tabler's outline set, one per page and no two pages alike; a filled glyph reads as current or urgent.
- **Do** say whose move it is and why on every listed item, in the state's colour or the invitation's violet, in a few words ("Fix red CI", "Review it", "Name a QA").
- **Do** mark good news in green and say it kindly.
- **Do** draw every list with the one row (`web/src/WorkRow.tsx`), and show a PR, an issue or a person the same way on every page.
- **Do** let the bar name the page and open the page on one muted lead line, its tools on the right.
- **Do** keep every text colour at 4.5:1 on the page and the cards in both themes.
- **Do** use the one focus ring (2 px of Lilac Signal, 1 px off the edge) on everything the keyboard reaches.
- **Do** fade hovers and state changes over `--ease` (120 ms, easing out), and give every motion a `prefers-reduced-motion` fade.

### Don't:

- **Don't** grey out what could carry meaning: a chart, a zone, a good result.
- **Don't** put a rail on a healthy row or write "CI OK" on every row.
- **Don't** use a state colour (red, orange, amber, teal) for anything but its state, or a hue for a state.
- **Don't** put more than one primary (violet) button in a view.
- **Don't** add a shadow or a glow to a card, a tile or a row; shadows are for what floats, the aurora glows once behind the page.
- **Don't** repeat the page's name as a title inside the page.
- **Don't** round past 3 px, or add borders where a tone step already separates.
- **Don't** set display text in Title Case or invent a capitals eyebrow above a heading; capitals are for part names only.
- **Don't** move anything on its own except an arrival, an Urgent pulse and a highlight's edge.
- **Don't** use emoji or glyph characters as icons; icons are the app's SVG set.
