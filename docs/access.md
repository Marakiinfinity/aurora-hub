# Access: who sees what

Who may sign in, and what each person sees once they have, follow two
things: the **role** their GitHub team gives them, and the **rule** the
planners set for that role (or for them alone). The Hub applies the rule on
the server, to everything it sends: the cards and their live updates, Today,
the pages, search, the board, a PR's side panel. What a rule leaves out never
reaches the page (`src/access/`).

## Roles

`signIn.teams` in `hub.config.yaml` lists the teams of `signIn.org` whose
members may sign in, each with the role it gives:

```yaml
signIn:
  org: Aurora-Viewer
  teams:
    - team: Devs
      role: dev
    - team: QA
      role: qa
```

A role is lower-case words joined by dashes. Someone on two of the teams
has both roles; two teams can give the same role. The older form,
`signIn: {org, team}`, still works: its one team gives `dev`.

Membership and roles are read from GitHub at sign-in and again every hour
([GitHub App](github-app.md#sign-in)). Someone moved to another team gets its
role at that recheck; an open page is sent its cards again with the new
role. Someone off every team is signed out.

## Rules

A rule gives each kind a level:

| Kind   | All                                    | Their own                                                                  | None                        |
| ------ | -------------------------------------- | -------------------------------------------------------------------------- | --------------------------- |
| PRs    | every PR                               | the PRs they wrote, are reviewing or posted a review on                    | no PR                       |
| Issues | every issue                            | the issues assigned to them                                                | no issue                    |
| QA     | the QA page, every issue given to a QA | the issues given to them (`qa-assigned`, the board's QA field naming them) | no QA page, nothing to test |

PRs and issues can also list **labels**: an item carrying one shows whatever
the level. A PR counts its own labels and those of the issues it closes. So
"the QAs see only their QA reviews, and one of them the mac issues too" is
the `qa` role at PRs none, issues none, QA their own, and that person's own
rule at the same plus the `mac` label on issues.

- **Several roles**: the widest of their rules, kind by kind (their labels
  added up).
- **A person's own rule** replaces their roles' rules entirely.
- **A role without a rule** sees only their own (PRs, issues and QA at
  "their own"), until a planner sets one.
- **Planners** (`planners:` in `hub.config.yaml`) see everything, whatever
  the rules.

The Hub starts with one rule: `dev` sees every PR and issue, and no QA work
(the QA page and Today's To test are the QAs' and the planners'). An issue
given to a QA still shows as an issue to whoever sees it, without its QA.

What each kind holds:

- **PRs**: the PR cards, the Ship view, the merge queue's runs (their
  branches name the PRs), merges in Activity and on a person's page, a PR's
  panel and page (as if there were no such PR otherwise), the PRs closing an
  issue (on the board, an epic's or milestone's page, Today).
- **Issues**: the board, epics, crashes, the issues on a person's, epic's or
  milestone's page, Today's issues, opened issues in Activity, the issues a
  PR closes.
- **QA**: the QA page, Today's To test, an issue's QA on the board.

Milestones (their counts), releases, CI, the runners, `TASKS.md` and the
reporters' tasks are none of these: everyone signed in sees them. The page
also leaves out the views and cards a rule empties (Ship without PRs, QA
without QA work, the PR cards and the issue cards).

## The Access window

The planners set the rules in the **Access** window, the shield icon in the
top bar, shown to planners only:

- **Roles**: each role of `signIn.teams`, with its rule or "no rule: only
  their own", to edit or remove. A role whose team left the config keeps its
  rule until it is removed.
- **People**: the sign-in teams' members (read from GitHub every 10
  minutes), anyone who has signed in, and anyone with a rule of their own,
  with their roles. Each follows their roles, or has a rule of their own, set
  from the pencil.
- **History**: every change (who, what, when).

A change applies at once: every open page is sent its cards again. Nothing
is written to GitHub.

The endpoints behind the window are in the [API](api.md#access).
