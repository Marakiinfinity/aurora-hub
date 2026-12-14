# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The Aurora Viewer team. The main user is **a dev at their desk**. The Hub sits in a pinned tab beside the editor and the terminals all day. The dev glances at it between tasks to see what waits on them: a review, a PR of theirs that needs a move, the next issue. Then they act in a short burst and go back to the code.

The Hub serves the other roles too, each with its own home page:

- **QA**: the QA page and Test bench, what to test in which build.
- **Contributors**: Contribute, their own PRs and the issues offered to them.
- **Planners**: Priorities, Team and Control room, to keep the team moving.
- **Community managers**: Showcase and Releases.

When two pages compete for attention, the dev's daily pages come first: Today, Pull requests, the Board, and the issue and PR side panels.

## Product Purpose

The Hub puts the team's GitHub work on one self-hosted page that updates as things happen: open PRs and their reviews, the merge queue, CI and builds, the project board, milestones and `TASKS.md`. It works out, per person and role, **what waits on you and why**, so nobody has to read GitHub to know their next move. Success means a glance at Today answers "what should I do next?", and nothing waiting on someone goes unseen.

## Positioning

The Hub knows the team's own rules. It is ported from the Viewer's scripts (`prs.ps1`, the review queue), and it reads the reporters running on each person's PCs: their tasks and Claude sessions. So it can say who a PR waits on and what to do next. A generic GitHub dashboard can only list what exists.

## Operating Context

- **Where:** a desktop browser tab, beside an IDE and terminals, with the PCs' agents running.
- **How often:** glanced at many times a day and acted on briefly. The phone is for quick checks.
- **Live updates:** pages change over a websocket while the person watches, so they read at a glance and stay calm when they change.
- **Around it:** GitHub, where writes happen except the few the Hub does itself (`docs/writes.md`); the desktop tray app; Claude Code sessions on the team's PCs.

## Capabilities and Constraints

- **Server and web app:** widgets are computed on the server as pure functions of a snapshot. The web app only draws them.
- **Navigation:** a sidebar by role, an icon rail under 1200 px, and a tab bar on a phone. A role selector switches between roles. Keyboard shortcuts and search actions.
- **Per device:** a dark theme (the default) or a light one, and a Comfortable or a Compact density.
- **Access:** set per role and per person. A page and its rows show only what the reader may see.
- **Writes to GitHub:** narrow, and switched on by whoever runs the Hub (`docs/writes.md`).
- **Terms:** Today, Up next, Act now, claim, Team Focus, Highlighted, Pulse, lanes (decision, ready, queue…).

## Brand Commitments

- **Name:** Aurora Hub, a companion to the Aurora Viewer.
- **Identity:** the Inter face and the violet accent of the Viewer's branding. The Aurora wolf marks devs and above.
- **Voice:** warm and encouraging, still short. It speaks to the person ("waiting on you", "your queue"), thanks people and marks a merge or a finished task kindly, and always says why something is listed. No jargon the team doesn't use, no filler, at most one exclamation mark.

## Evidence on Hand

The e2e fixtures (`test/e2e/fixtures.ts`, served by `test/e2e/serve.ts`) are the only data for screenshots. Real team data and real names stay out of the repository.

## Product Principles

1. **What waits on you, and why.** Every listed item says whose move it is and the reason.
2. **A glance is enough.** The most important thing reads first. Detail opens on demand, in a side panel or a fold.
3. **One way to show one thing.** A PR, an issue or a person looks the same on every page.
4. **Calm under live updates.** Changes are noticeable but never jumpy.
5. **Each role sees its own work.** Nothing shown that the reader can't act on or isn't allowed to see.

## Accessibility & Inclusion

WCAG AA contrast on both themes, enforced by `test/web/contrast.test.ts`. Every action works from the keyboard and every control has a visible name. Motion respects `prefers-reduced-motion`.
