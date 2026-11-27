# Priorities: the order of My queue

My queue's **Next to review** and **Issues assigned to me** follow three
keys, in this order (`src/domain/priorities.ts`):

1. the board's **Priority** field (Urgent, High, Medium, Low, then none). A
   PR is not on the board: it takes the best Priority of the issues it
   closes;
2. the **labels** of the profiles: your own profile's first, then the team
   focus's, each in its planner's order. An item takes the place of its best
   label; a PR counts its own labels and those of the issues it closes;
3. **how long it has waited** (opened), the longest first.

Each row shows what placed it: its Priority, the label it matched, and how
long it has waited. A line above Next to review names the profiles in use.

## Profiles

A **profile** is a name, what it is for, and labels in order. The
**planners** (`planners:` in `hub.config.yaml`, the project manager and
whoever else steers the work) make and change the **shared profiles** in the
**Priorities** window (the numbered-list icon in the top bar), set the
**team focus** that orders everyone's queue, and set each person's profile.

Your profile is a shared one, or **your own labels**: an ordered list you
set yourself in the same window (the areas you work on, say), with a preview
of the order it gives. Saving them makes them your profile; they come before
the team focus, never in anyone else's queue, and can't be the team focus.
Planners see everyone's own labels under People and can set them.

Every change is kept in the window's history (who, what, when). Nothing is
written to GitHub: the Priority and labels are read as they are.

The endpoints behind the window are in the [API](api.md#priorities).
