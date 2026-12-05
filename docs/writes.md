# Writes to GitHub

The Hub reads GitHub, and writes to it only what this page lists: each
kind agreed in an issue ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101)),
done the way the Aurora Viewer's own rules for issues say (its AGENTS.md,
"GitHub issues": the board, "Reply and close"), and switched on by whoever
runs the Hub.

## The kinds

| Kind       | What it does on GitHub                   | Made as | Asked by                                                   | Switch (`hub.config.yaml`) |
| ---------- | ---------------------------------------- | ------- | ---------------------------------------------------------- | -------------------------- |
| `assign`   | Assigns someone to an issue: their claim | the App | the person, claiming an issue offered to them (Contribute) | `writes.claims`            |
| `unassign` | Takes them off it: the claim let go      | the App | the claimer letting it go, or a planner releasing it       | `writes.claims`            |

Planned in #101, each in its own pull request: the board's Status (In
progress when the work starts, Todo when it is dropped, Done on close),
the release of a claim quiet for 14 days with a comment by the Hub,
comments written as the person (their own authorisation, kept encrypted),
closing and reopening, and a QA's report with its Pass or Fail. Nothing
else: never a label, a merge, a workflow run, a milestone, a Priority or
a pull request's content.

## How a write is made

- **One module writes.** `src/github/writes.ts` holds the only calls that
  change GitHub; `test/tooling/github-writes.test.ts` fails if any other
  file of `src/` calls GitHub with a method other than GET (the webhook
  redelivery aside, the App's own).
- **Every write is a row first** (`github_writes`): its kind, the issue,
  whom it is about, who asked and from where, then its state: `queued`,
  `done` (with what GitHub answered), `skipped` (GitHub can't, and the
  reason) or `failed` (after five tries, the last error). A worker sends
  the queued ones in order, one at a time, and tries again later when
  GitHub doesn't answer or asks to wait.
- **What GitHub answers is kept at once**: the issue as GitHub returns it
  is stored, so the Hub shows the change before the webhook comes back.
- **The Team page's history** lists each write once it is settled: who
  asked, what, and a link to the issue; a skipped or failed one says why.
- **Only with the App.** With a personal token (no App) nothing is written,
  whatever the switches say.
- **Off by default.** A switch turns a kind on once the organisation has
  accepted the App's permission for it (docs/github-app.md).

## Claims

A contributor claims an issue offered to them on Contribute (the
[dashboard](dashboard.md#contribute)). With `writes.claims` on:

- The claim is made in the Hub at once, as before, then the Hub assigns
  them on GitHub. While it is queued, Contribute says so; once done, the
  claim and the GitHub assignment are one: the claim stays the Hub's while
  they are the issue's only assignee.
- GitHub assigns only someone who may be: anyone with write access, an
  organisation member with read access, or anyone who has commented on the
  issue. When they can't be yet (an outside contributor who hasn't
  commented), the write is skipped and the claim stays the Hub's alone;
  Contribute says why. A later pull request lets them comment from the
  Hub, as themselves, which makes them assignable.
- Letting it go (the claimer's Never mind, or a planner's Release)
  unassigns them on GitHub, if the Hub assigned them.
- Someone else assigned on GitHub ends the claim, as before: GitHub wins.
  So does a claimer taken off the issue on GitHub once the Hub had assigned
  them.

With `writes.claims` off, a claim is the Hub's alone, as it always was.
