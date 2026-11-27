# Priorities: the order of My queue

My queue's **Next to review** and **Issues assigned to me** (epics left
out: they are landmarks, on their own card) follow three keys, in this
order (`src/domain/priorities.ts`):

1. the board's **Priority** field (Urgent, High, Medium, Low, then none). A
   PR is not on the board: it takes the best Priority of the issues it
   closes;
2. the **labels** of the profiles: your own profile's first, then the team
   focus's, each in its planner's order. An item takes the place of its best
   label; a PR counts its own labels and those of the issues it closes;
3. **how long it has waited** (opened), the longest first.

Each row shows what placed it: its Priority, the label it matched, and how
long it has waited. A line above Next to review names the profiles in use.

[Today](dashboard.md#today) follows the same order in each of its groups:
your PRs waiting on you, your reviews, a planner's maintenance work and your
issues (Triage, Todo and In progress). There the third key is the time an
item shows: a PR's time in its Ship lane, and an urgent or quiet issue's
time since its last update. The next reviews keep My queue's order, after
the reviews you are in.

## Profiles

A **profile** is a name, what it is for, and labels in order. The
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
use, so the areas a planner gives two people don't overlap. The editor marks
a label someone else already has (and whose), and saving is refused until it
is removed from one of the two. Shared profiles and the team focus can use
any label. Developers see their profile and its labels in the window,
read-only. People lists everyone in the sign-in team (read from GitHub every
10 minutes), anyone who has signed in, and anyone else who has own labels,
so a profile can be set before someone's first visit and any label freed.

Every change is kept in the window's history (who, what, when). Nothing is
written to GitHub: the Priority and labels are read as they are.

The endpoints behind the window are in the [API](api.md#priorities).
