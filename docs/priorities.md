# Priorities: the order of your work

Your [work](dashboard.md#your-work-one-engine), which Today, My queue and
your person page show, is in five stages; **Up next** is one list: up to ten
PRs ready for your review and the issues assigned to you that are in the
board's **Todo**, your urgent ones in **Triage**, and the ones you claimed
and haven't started (epics left out: they are landmarks, on their own
card). An issue In progress is under way (In flight), one in Waiting Review
is with its QA, and one in Triage that isn't urgent, in Backlog or on no
board isn't planned yet. Every stage follows three keys, in this order
(`src/domain/priorities.ts`):

1. the board's **Priority** field (Urgent, High, Medium, Low, then none). A
   PR is not on the board: it takes the best Priority of the issues it
   closes or refers to (`Refs #n`);
2. the **entries** of the profiles: your own profile's first, then the team
   focus's, each in its planner's order. An entry is a **label**, or **PR
   review**: the PRs ready for your review (not yours, nobody reviewing
   them, no conflict, no review of yours since their last update). An item
   takes the place of its best entry; a PR counts its own labels and those
   of those issues, and PR review;
3. **how long it has waited** (opened), the longest first.

So PR review placed first puts the PRs to review before your issues of the
same Priority; placed last, after the issues with a listed label. Without
it, a PR to review is placed by its labels like an issue. The board
Priority still comes first: a PR that closes no prioritised issue comes
after your prioritised issues, wherever PR review is.

Each row shows what it is (an issue, or a PR to review), its Priority, the
entry it matched, and how long it has waited. Up next's line on Today names
the profiles in use, its stage empty or not; for a planner it opens the
Priorities page.

## Limits and priorities

Each entry is either only a **priority** (the default) or a **limit** (the
lock on the page). A priority orders the queue and leaves everything
else in it. A limit also filters: when your profile or the team focus has
limits, only the items matching one of them show; the others are parked
and counted (for PRs, those that would have had one of the ten places). The limits of the two profiles add up: an item matching any of
them shows, and a label can be a limit in one profile and only a priority in
the other (a limit in either is a limit). So a team focus with `crash` as a
limit keeps everyone on crashes; a person whose own labels have PR review as
a limit, under a team focus without limits, sees only PRs to review.

The limits hold for what you would pick up next, in Act now and Up next:
the next reviews, the issues to test and your Todo and urgent issues, and a
maintainer's moves their label limits (PR review doesn't limit those); what
they leave out is parked and counted, once, unless another stage shows it.
Your own PRs, the reviews you are in, your work under way, a maintainer's
move on your PR or on a PR suggested to you to review, and the issues you
[claimed](dashboard.md#contribute) are never left out. A limit in the team focus holds for
everyone: a team focus whose limits leave PR review out leaves the PRs to
review out of everyone's suggestions, until it is ticked or added.

The third key is the time an item shows: a PR's time in its lane (`src/domain/pipeline.ts`), an
urgent or quiet issue's time since its last update, an issue to test's
since it reached Waiting Review, any other issue's since it was opened.
Your waiting sessions come first in Act now, and the next reviews keep
their own order (by the time since they were opened) within Up next.

A contributor's own profile (a shared one set as theirs, or their own
labels) also **offers** them the Todo issues nobody is assigned that carry
one of its labels, a priority or a limit alike, on the
[contributor view](dashboard.md#contribute): a contributor whose profile
has `good first issue` is offered those. Only for the `contributor` role:
anyone else's profile only orders their queue. The team focus offers
nothing.

## Profiles

A **profile** is a name, what it is for, and entries in order. The
**planners** (the `planner` role, [Access](access.md#the-roster): the
project manager and whoever else steers the work) make and change the **shared profiles** in the
**Priorities** page (`/plan/priorities`, from the foot of the sidebar or
the Control room), set the
**team focus** that orders everyone's queue, and set each person's profile.

Each person's profile is set by a planner, under **People** on the same
page: a shared profile, or **their own labels**, an ordered list for that
person alone (the areas they work on, say), edited with a preview of the
order it gives. Their own labels come before the team focus, in their queue
only, and can't be the team focus. Own labels are each person's alone: two
people's own labels never share a label, even own labels that are not in
use, so the areas a planner gives two people don't overlap (PR review is
not a label: anyone's own labels may have it). The editor marks a label
someone else already has (and whose), and saving is refused until it is
removed from one of the two. Shared profiles and the team focus can use
any label. The page, and its API, are the planners' alone: anyone else is
refused, and sees only what Today says of their order (the profiles' names
on Up next's line, each row's reason). People lists the
[roster](access.md#the-roster) (the sign-in teams' members, read from GitHub
every 10 minutes, the sign-in logins and the owners), whether or not they
have signed in yet, and anyone else who has own labels, so a profile can be
set before someone's first visit and any label freed.

The editor's preview shows the order an edit gives, the team focus after
it, in one list as Up next orders it: the first ten PRs ready for a review
(anyone's) and the board's Todo issues, 19 rows at most, with
how many its limits leave out.

Every change is kept in the page's history (who, what, when). Nothing is
written to GitHub: the Priority and labels are read as they are.

The endpoints behind the page are in the [API](api.md#priorities).
