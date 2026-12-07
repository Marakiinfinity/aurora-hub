# Writes to GitHub

The Hub reads GitHub, and writes to it only what this page lists: each
kind agreed in an issue ([#101](https://github.com/Marakiinfinity/aurora-hub/issues/101)),
done the way the Aurora Viewer's own rules for issues say (its AGENTS.md,
"GitHub issues": the board, "Reply and close"), and switched on by whoever
runs the Hub.

## The kinds

| Kind         | What it does on GitHub                                  | Made as | Asked by                                                   | Switch (`hub.config.yaml`) |
| ------------ | ------------------------------------------------------- | ------- | ---------------------------------------------------------- | -------------------------- |
| `assign`     | Assigns someone to an issue: their claim                | the App | the person, claiming an issue offered to them (Contribute) | `writes.claims`            |
| `unassign`   | Takes them off it: the claim let go                     | the App | the claimer letting it go, or a planner releasing it       | `writes.claims`            |
| `open-issue` | Opens an approved idea's Feature issue, its area labels | the App | the team's votes (`aurora-hub`), or a planner's Try again  | `writes.ideas`             |

Planned in #101, each in its own pull request: the board's Status (In
progress when the work starts, Todo when it is dropped, Done on close),
the release of a claim quiet for 14 days with a comment by the Hub,
comments written as the person (their own authorisation, kept encrypted),
closing and reopening, and a QA's report with its Pass or Fail. Nothing
else: never a label, a merge, a workflow run, a milestone, a Priority or
a pull request's content (an idea's issue aside, below). An idea's issue
follows the repository's issue rules ([ideas](ideas.md)): the Feature
type and its area labels, only labels the repository has (the Hub never
creates one), never an assignee, a milestone or a Priority; the board's
Triage is where the QA sorts it.

## How a write is made

- **One module writes.** `src/github/writes.ts` holds the only calls that
  change GitHub, the routes its kinds need and no other, and only the
  queue calls it; `test/tooling/github-writes.test.ts` fails otherwise,
  and if any other file of `src/` calls GitHub with a method other than
  GET or holds a GraphQL mutation (GraphQL reads, the App's webhook
  redelivery and the sign-in's token exchange aside).
- **Every write is a row first** (`github_writes`): its kind, the issue,
  whom it is about and who asked, then its state: `queued`, `sending`,
  `done`, `skipped` (GitHub can't, with why), `failed` (GitHub refused it,
  or five tries went unanswered, with the last error) or `cancelled`
  (never sent: the claim was let go or had ended first).
- **In order, issue by issue.** A worker sends the due ones one at a time;
  an issue's writes go in the order they were queued (an unassign never
  overtakes its assign), and one waiting to be tried again holds back only
  its own issue's. It tries again after 1, 5, 15 and 60 minutes when GitHub
  doesn't answer, waits as long as GitHub says on a rate limit, and gives
  up at once on a 403, 404, 410 or 422. A write left mid-way by a restart
  is sent again (GitHub takes an assign or unassign twice the same). An
  `open-issue` is the exception: GitHub may have opened an issue it didn't
  answer for, so any failure but a rate limit fails it at once, and so
  does one left mid-way by a restart or by the switch turned off; a
  planner's Try again on the Ideas page sends it again once they have
  looked.
- **Checked before it is sent.** An assign goes only for a claim still
  waiting for it, on an issue still open with no one else assigned; an
  unassign only for someone the Hub may have assigned (its assign made, or
  tried before an error). The others are cancelled.
- **What GitHub answers is kept at once**: the issue as GitHub returns it
  is stored, so the Hub shows the change before the webhook comes back.
- **The Team page's history** lists each write once it is settled: who
  asked, what, and a link to the issue; a skipped or failed one says why. A
  cancelled one is left out: nothing happened on GitHub.
- **Only with the App.** With a personal token (no App) nothing is written,
  whatever the switches say.
- **Off by default.** A switch turns a kind on once the organisation has
  accepted the App's permission for it (docs/github-app.md). Switched off,
  what was queued is cancelled at the next start, never sent later
  (an approved idea keeps waiting, and its issue is queued at the first
  start with `writes.ideas` on).

## Claims

A contributor claims an issue offered to them on Contribute (the
[dashboard](dashboard.md#contribute)). With `writes.claims` on:

- The claim is made in the Hub at once, as before, then the Hub assigns
  them on GitHub. While it is queued, Contribute says so; once done, the
  claim and the GitHub assignment are one: the claim holds while they are
  the issue's only assignee.
- GitHub assigns only someone who may be: anyone with write access, an
  organisation member with read access, or anyone who has commented on the
  issue (asked per issue first). When they can't be yet (an outside
  contributor who hasn't commented), the write is skipped and the claim
  stays the Hub's alone; Contribute says why. A later pull request lets
  them comment from the Hub, as themselves, which makes them assignable.
- Letting it go (the claimer's Never mind, or a planner's Release) cancels
  an assignment not sent yet, or unassigns them on GitHub after it; the
  planners' offers of the issue stay for when it is free again.
- Someone else assigned on GitHub ends the claim, as before: GitHub wins,
  and an assignment not sent yet never is. So does a claimer taken off the
  issue on GitHub once the Hub had assigned them.

With `writes.claims` off, a claim is the Hub's alone, as it always was:
their own assignment on GitHub ends it too.
