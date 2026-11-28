# Priorities: the order of My queue

My queue's **Next up** is one list: the issues assigned to you that are
in the board's **Todo** (epics left out: they are landmarks, on their own
card) and up to ten PRs ready for your review. Only Todo, the ones you
claimed included: an issue In progress is picked up already (Work in
progress shows it), one in Waiting Review is with its QA, and one in
Triage, Backlog or on no board isn't planned yet. Today keeps its own
statuses. It follows three keys, in this order
(`src/domain/priorities.ts`):

1. the board's **Priority** field (Urgent, High, Medium, Low, then none). A
   PR is not on the board: it takes the best Priority of the issues it
   closes;
2. the **entries** of the profiles: your own profile's first, then the team
   focus's, each in its planner's order. An entry is a **label**, or **PR
   review**: the PRs ready for your review (not yours, nobody reviewing
   them, no conflict, no review of yours since their last update). An item
   takes the place of its best entry; a PR counts its own labels and those
   of the issues it closes, and PR review;
3. **how long it has waited** (opened), the longest first.

So PR review placed first puts the PRs to review before your issues of the
same Priority; placed last, after the issues with a listed label. Without
it, a PR to review is placed by its labels like an issue. The board
Priority still comes first: a PR that closes no prioritised issue comes
after your prioritised issues, wherever PR review is.

Each row shows what it is (an issue, or a PR to review), its Priority, the
entry it matched, and how long it has waited. A line above Next up names
the profiles in use.

## Limits and priorities

Each entry is either only a **priority** (the default) or a **limit** (the
lock in the window). A priority orders the queue and leaves everything
else in it. A limit also filters: when your profile or the team focus has
limits, only the items matching one of them show, and a line under Next up
counts the others (for PRs, those that would have had one of its ten
places). The limits of the two profiles add up: an item matching any of
them shows, and a label can be a limit in one profile and only a priority in
the other (a limit in either is a limit). So a team focus with `crash` as a
limit keeps everyone on crashes; a person whose own labels have PR review as
a limit, under a team focus without limits, sees only PRs to review.

The limits hold for what you would pick up next: Today's next reviews,
issues to test and your issues follow them too, and a planner's
maintenance work its label limits (PR review doesn't limit it), with a
count at the bottom of what it would have listed (its board issues; the
reviews that would have had one of the next places, unless the page shows
them as a maintainer's work; the maintenance work), and a
person's page suggests the PRs to review within them, with how many they
took a place from. Your own PRs, the reviews you are in, a maintainer's
work on a PR suggested to you to review and the issues you
[claimed](dashboard.md#contribute) are never left out. A limit in the team focus holds for
everyone: a team focus whose limits leave PR review out leaves the PRs to
review out of everyone's suggestions, until it is ticked or added.

[Today](dashboard.md#today) follows the same order in each of its groups:
your PRs waiting on you, your reviews, the issues you test as a QA, a
planner's maintenance work and your issues (Triage, Todo and In progress,
and the ones you claimed).
There the third key is the time an item shows: a PR's time in its Ship
lane, an urgent or quiet issue's time since its last update, and an issue
to test's since it reached Waiting Review. The next reviews keep My queue's
order, after the reviews you are in.

A contributor's own profile (a shared one set as theirs, or their own
labels) also **offers** them the Todo issues nobody is assigned that carry
one of its labels, a priority or a limit alike, on the
[contributor view](dashboard.md#contribute): a contributor whose profile
has `good first issue` is offered those. Only for the `contributor` role:
anyone else's profile only orders their queue. The team focus offers
nothing.

## Profiles

A **profile** is a name, what it is for, and entries in order. The
**planners** (`planners:` in `hub.config.yaml`, the project manager and
whoever else steers the work) make and change the **shared profiles** in the
**Priorities** window (the numbered-list icon in the top bar), set the
**team focus** that orders everyone's queue, and set each person's profile.

Each person's profile is set by a planner, under **People** in the same
window: a shared profile, or **their own labels**, an ordered list for that
person alone (the areas they work on, say), edited with a preview of the
order it gives. Their own labels come before the team focus, in their queue
only, and can't be the team focus. Own labels are each person's alone: two
people's own labels never share a label, even own labels that are not in
use, so the areas a planner gives two people don't overlap (PR review is
not a label: anyone's own labels may have it). The editor marks a label
someone else already has (and whose), and saving is refused until it is
removed from one of the two. Shared profiles and the team focus can use
any label. Developers see their profile and its entries in the window,
read-only. People lists everyone in the sign-in teams (read from GitHub every
10 minutes), the [sign-in logins](access.md#sign-in-logins), anyone who has
signed in, and anyone else who has own labels, so a profile can be set
before someone's first visit and any label freed.

The editor's preview shows the order an edit gives, the team focus after
it, in one list as Next up shows it: the first ten PRs ready for a review
(anyone's) and the board's Todo issues, 19 rows at most, with
how many its limits leave out.

Every change is kept in the window's history (who, what, when). Nothing is
written to GitHub: the Priority and labels are read as they are.

The endpoints behind the window are in the [API](api.md#priorities).
