// Who sees what: each of the Hub's fixed roles (ROLES) has a rule the
// planners set in the access table, and a person can have a few exceptions
// on top of their roles' rule. A rule gives PRs, issues and QA work a level
// each (all, only their own, none); PRs and issues can also list labels
// shown beyond that level. An exception sets another level for one of them,
// or adds labels. The server applies it to everything it sends (the widgets,
// the pages, search), so what a rule leaves out never reaches the page.
// docs/access.md.

import { type Offered, offeredTo } from '../domain/contribute.js';
import { linkedIssues } from '../domain/issue-refs.js';
import { areaEpicsOf, areasOf, type FocusItem, focusItems, NO_PRIORITIES } from '../domain/priorities.js';
import { hasQaLabel } from '../domain/qa.js';
import { isEpic } from '../widgets/epics.js';
import { heldIssues, taskTargets } from '../widgets/live-agents.js';
import type { Snapshot } from '../widgets/model.js';
import type { SnapshotSession } from '../widgets/work.js';

/**
 * The Hub's roles, fixed: a sign-in team or a sign-in login gives one of
 * them. Planners see everything and steer; maintainers are devs who also
 * merge; QA test; community managers tell the users what is coming
 * (#146); contributors (outside the team, often) take the issues offered to
 * them. Any other name, from before they were fixed, became `contributor`
 * (drizzle/0030).
 */
export const ROLES = ['planner', 'maintainer', 'dev', 'qa', 'community', 'contributor'] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (r: unknown): r is Role => (ROLES as readonly unknown[]).includes(r);

/**
 * The role someone let in by their login starts with, whose rule the Hub
 * seeds (drizzle/0022): editable before anyone has it, so a planner can set
 * it before letting the first one in.
 */
export const LOGIN_ROLE = 'contributor';

/**
 * The planners' role: they see everything and steer the Hub (Access,
 * Priorities, the Control room). Given like any role, by a sign-in team or
 * a sign-in login; hub.config.yaml `owners` have it unless they turn it off
 * (src/auth/roster.ts).
 */
export const PLANNER_ROLE = 'planner';

/** Whether these roles make someone a planner: every check goes through this. */
export const isPlanner = (roles: readonly string[] | undefined) => !!roles?.includes(PLANNER_ROLE);

/** A GitHub login, as the Team page takes one. */
export const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d-]{0,38})$/i;

/**
 * A rule kept under `key`, never one `Object.prototype` has: a role or a
 * login named `constructor` is a name like any other.
 */
export function ruleIn<T = Rule>(rules: Record<string, T>, key: string): T | null {
  return Object.hasOwn(rules, key) ? (rules[key] as T) : null;
}

/**
 * The levels of PRs and issues, widest first. `focus` and `areas` are their
 * own and more: the items carrying one of their Areas' labels
 * (docs/priorities.md), and for `focus` those the team's Focus in force
 * names too.
 */
export const LEVELS = ['all', 'focus', 'areas', 'mine', 'none'] as const;
export type Level = (typeof LEVELS)[number];

/** QA work has no Areas or Focus: all, their own or none. */
export const QA_LEVELS = ['all', 'mine', 'none'] as const satisfies readonly Level[];
export type QaLevel = (typeof QA_LEVELS)[number];

/** A level, and labels whose items show whatever the level. */
export interface Scope {
  level: Level;
  labels: string[];
}

export interface Rule {
  prs: Scope;
  issues: Scope;
  qa: QaLevel;
}

/** A person's exception for PRs or issues: another level than their roles' (none: theirs), labels on top. */
export interface ScopeException {
  level?: Level;
  labels: string[];
}

/**
 * A person's exceptions to their roles' rule: another level for PRs, issues
 * or QA, labels they also see. A full rule is one too: every level set.
 */
export interface Exceptions {
  prs: ScopeException;
  issues: ScopeException;
  qa?: QaLevel;
}

/** Every rule the planners set: by role, and each person's exceptions (lower-case login). */
export interface AccessRules {
  roles: Record<string, Rule>;
  people: Record<string, Exceptions>;
}

/** What one person sees, and why. */
export interface Access extends Rule {
  login: string;
  /** The roles of their sign-in teams and logins: a contributor's Areas offer issues (offeredIn). */
  roles?: string[];
  /** `planner`: the planner role, who see everything; `exceptions`: their roles' rule and their exceptions; `roles`: their roles'. */
  from: 'planner' | 'exceptions' | 'roles';
}

export const EVERYTHING: Rule = {
  prs: { level: 'all', labels: [] },
  issues: { level: 'all', labels: [] },
  qa: 'all',
};

/** A role nobody gave a rule yet: their own PRs, issues and QA work, until a planner decides. */
export const OWN: Rule = {
  prs: { level: 'mine', labels: [] },
  issues: { level: 'mine', labels: [] },
  qa: 'mine',
};

// A level this version doesn't know (a row from a later one) ranks as none: it never widens.
const rank = (l: Level) => (LEVELS.includes(l) ? LEVELS.length - 1 - LEVELS.indexOf(l) : 0);
const wider = <L extends Level>(a: L, b: L) => (rank(a) >= rank(b) ? a : b);
const same = (a: string | null | undefined, b: string) => !!a && a.toLowerCase() === b.toLowerCase();

function widerScope(a: Scope, b: Scope): Scope {
  const level = wider(a.level, b.level);
  if (level === 'all') return { level, labels: [] };
  const labels = [...a.labels];
  for (const l of b.labels) if (!labels.some((x) => same(x, l))) labels.push(l);
  return { level, labels };
}

/** Someone on two teams sees what either role shows. */
export function widest(rules: Rule[]): Rule {
  if (!rules.length) return OWN;
  return rules.reduce((a, b) => ({
    prs: widerScope(a.prs, b.prs),
    issues: widerScope(a.issues, b.issues),
    qa: wider(a.qa, b.qa),
  }));
}

export function isEverything(r: Rule): boolean {
  return r.prs.level === 'all' && r.issues.level === 'all' && r.qa === 'all';
}

/** A person's exceptions applied to their roles' rule: their levels instead, their labels added. */
export function withExceptions(base: Rule, ex: Exceptions): Rule {
  const scope = (b: Scope, e: ScopeException | undefined): Scope => {
    const level = e?.level ?? b.level;
    if (level === 'all') return { level, labels: [] };
    const labels = [...b.labels];
    for (const l of e?.labels ?? []) if (!labels.some((x) => same(x, l))) labels.push(l);
    return { level, labels };
  };
  return { prs: scope(base.prs, ex.prs), issues: scope(base.issues, ex.issues), qa: ex.qa ?? base.qa };
}

/** Whether exceptions change nothing: no level, no label. */
export function noExceptions(ex: Exceptions): boolean {
  return (
    !ex.prs?.level && !ex.issues?.level && !ex.qa && !(ex.prs?.labels ?? []).length && !(ex.issues?.labels ?? []).length
  );
}

/** The rule of these roles: the widest of theirs (OWN for a role without one). */
export const rolesRule = (roles: readonly string[], rules: AccessRules) =>
  widest(roles.map((r) => ruleIn(rules.roles, r) ?? OWN));

/** A planner sees everything; otherwise the widest of their roles' rules, with their exceptions. */
export function resolveAccess(login: string, roles: string[], rules: AccessRules): Access {
  if (isPlanner(roles)) return { login, roles, from: 'planner', ...EVERYTHING };
  const base = rolesRule(roles, rules);
  const own = ruleIn(rules.people, login.toLowerCase());
  if (own && !noExceptions(own)) return { login, roles, from: 'exceptions', ...withExceptions(base, own) };
  return { login, roles, from: 'roles', ...base };
}

/** Whether a level reads the person: their own items, their Areas. */
const personalLevel = (l: Level) => l !== 'all' && l !== 'none';

/**
 * People with the same key get the same widgets: `full` for everything, so
 * they share today's broadcast. The login counts only where a level is
 * "their own" (or more: their Areas), or issues are offered to them
 * (`offered`): everyone with the same rule otherwise shares one build.
 */
export function accessKey(a: Access, offered = false): string {
  if (isEverything(a)) return 'full';
  const personal =
    personalLevel(a.prs.level) ||
    personalLevel(a.issues.level) ||
    a.qa === 'mine' ||
    (offered && a.issues.level !== 'all');
  return JSON.stringify([personal ? a.login.toLowerCase() : null, a.prs, a.issues, a.qa]);
}

/**
 * Whether the shared widgets (SHARED_WIDGETS) come out as they are for this
 * access: every PR and every issue shown. None of them reads QA work (the
 * board's QA field), which only Today and the QA page show; a test holds
 * them to it.
 */
export function seesAllShared(a: Rule): boolean {
  return a.prs.level === 'all' && a.issues.level === 'all';
}

/** The words the window and the history use for a level. */
export const LEVEL_WORDS: Record<Level, string> = {
  all: 'all',
  focus: 'their own, labels and Team Focus',
  areas: 'their own and labels',
  mine: 'their own',
  none: 'none',
};

/** What a PR shows of itself to the rules. */
export interface PrFacts {
  number: number;
  author: string | null;
  labels: string[];
  closesIssues?: number[];
  refsIssues?: number[];
  reviewing?: string[];
}

/** What an issue shows of itself to the rules. */
export interface IssueFacts {
  number: number;
  assignees: string[];
  labels: string[];
  /** The board's QA field. */
  qa?: string | null;
  /** Who opened it: a row of the database calls it authorLogin. Read from the snapshot when neither is given. */
  author?: string | null;
  authorLogin?: string | null;
  /** Its milestone and epic, for the Focus: the database's milestoneNumber and parentNumber. */
  milestone?: number | null;
  milestoneNumber?: number | null;
  epic?: number | null;
  parentNumber?: number | null;
}

/** An open issue as the snapshot knows it: what a PR's or a bare row's Areas and Focus read. */
export interface KnownIssue {
  author?: string | null;
  labels: string[];
  milestone?: number | null;
  epic?: number | null;
}

/**
 * What else visibility depends on: the labels of the issues a PR closes or refers to, the
 * PRs they posted a review on, the issues offered to them or claimed by them.
 */
export interface VisibilityContext {
  issueLabels?: (n: number) => string[] | undefined;
  /** The open issue numbered `n`, as the snapshot has it. */
  issueOf?: (n: number) => KnownIssue | undefined;
  reviewed?: (n: number) => boolean;
  /**
   * For a founder (hub.config.yaml `founders.team`): the open PR numbered `n`
   * waits on the founders' approval (src/domain/team-reviews.ts), theirs to see.
   */
  foundersWait?: (n: number) => boolean;
  offered?: (n: number) => boolean;
  /** Their Areas' labels, read by the `areas` and `focus` levels. */
  areas?: readonly string[];
  /** Their Areas' epics, read by the same levels: an item under one is in their Areas. */
  areaEpics?: readonly number[];
  /** The team's Focus in force, read by the `focus` level. */
  focus?: readonly FocusItem[];
}

const hasLabel = (labels: string[], wanted: string[]) => labels.some((l) => wanted.some((w) => same(w, l)));

/** The rule applied to one item at a time. */
export class Visibility {
  constructor(
    readonly access: Access,
    private ctx: VisibilityContext = {},
  ) {}

  get full() {
    return isEverything(this.access);
  }

  /** The QA work they see: all of it, or the issues the board's QA field gives them. */
  qa(i: IssueFacts): boolean {
    const { qa } = this.access;
    if (qa === 'none') return false;
    if (qa === 'all') return hasQaLabel(i.labels) || !!i.qa;
    return hasQaLabel(i.labels) && same(i.qa, this.access.login);
  }

  /** Whether an item with these labels, milestones and epics is in their Areas, or the Focus for `focus`. */
  private inAreas(level: Level, labels: string[], milestones: number[], epics: number[]): boolean {
    if (level !== 'areas' && level !== 'focus') return false;
    if (hasLabel(labels, [...(this.ctx.areas ?? [])])) return true;
    if ((this.ctx.areaEpics ?? []).some((e) => epics.includes(e))) return true;
    if (level !== 'focus') return false;
    return (this.ctx.focus ?? []).some((f) =>
      'label' in f
        ? hasLabel(labels, [f.label])
        : 'milestone' in f
          ? milestones.includes(f.milestone)
          : epics.includes(f.epic),
    );
  }

  issue(i: IssueFacts): boolean {
    const { level, labels } = this.access.issues;
    if (level === 'all') return true;
    if (level !== 'none') {
      const known = this.ctx.issueOf?.(i.number);
      const login = this.access.login;
      const author = i.author ?? i.authorLogin ?? known?.author;
      // Their own: assigned to them, or opened by them.
      if (i.assignees.some((a) => same(a, login)) || same(author, login)) return true;
      const milestone = i.milestone ?? i.milestoneNumber ?? known?.milestone;
      const epic = i.epic ?? i.parentNumber ?? known?.epic;
      const nums = (v: number | null | undefined) => (typeof v === 'number' ? [v] : []);
      if (this.inAreas(level, i.labels, nums(milestone), nums(epic))) return true;
    }
    if (hasLabel(i.labels, labels)) return true;
    // An epic of their Areas, whatever the level: a planner gave it to them, and their "Your epics" names it.
    // What sits under it still follows their level.
    if ((this.ctx.areaEpics ?? []).includes(i.number)) return true;
    // An issue offered to them to take, or claimed (src/domain/contribute.ts), whatever the level.
    if (this.ctx.offered?.(i.number)) return true;
    // An issue to test is shown to whoever its QA work is shown to.
    return this.qa(i);
  }

  pr(p: PrFacts): boolean {
    const { level, labels } = this.access.prs;
    if (level === 'all') return true;
    const login = this.access.login;
    if (
      level !== 'none' &&
      (same(p.author, login) ||
        (p.reviewing ?? []).some((r) => same(r, login)) ||
        !!this.ctx.reviewed?.(p.number) ||
        // GitHub asks the founders for it, and won't merge it before one approves: like a review asked of them.
        !!this.ctx.foundersWait?.(p.number))
    )
      return true;
    const linked = linkedIssues(p);
    const labelsOf = (n: number) => this.ctx.issueLabels?.(n) ?? this.ctx.issueOf?.(n)?.labels ?? [];
    if (level === 'areas' || level === 'focus') {
      // Its own labels and its issues', their milestones and epics, and an epic it is for directly (as the Focus orders it).
      const all = [...p.labels, ...linked.flatMap(labelsOf)];
      const of = (k: 'milestone' | 'epic') =>
        linked.flatMap((n) => {
          const v = this.ctx.issueOf?.(n)?.[k];
          return typeof v === 'number' ? [v] : [];
        });
      if (this.inAreas(level, all, of('milestone'), [...of('epic'), ...linked])) return true;
    }
    if (!labels.length) return false;
    if (hasLabel(p.labels, labels)) return true;
    return linked.some((n) => hasLabel(labelsOf(n), labels));
  }
}

/** Whether these roles make someone a contributor, whose areas offer them issues. */
export const isContributor = (roles: readonly string[] | undefined) => !!roles?.includes(LOGIN_ROLE);

/** The role of a QA: the Test bench is their home. */
export const QA_ROLE = 'qa';

/**
 * The role of a maintainer dev, on top of their dev role: decisions after a
 * review, PRs ready to merge, runs to approve and a blocked or stuck merge
 * queue are theirs (a person's work, src/widgets/my-work.ts). Planners give
 * it, through a sign-in team or the Team page, only to people with write
 * access: approving and merging needs it.
 */
export const MAINTAINER_ROLE = 'maintainer';

/**
 * The role of a community manager: they read the board, the PRs and the
 * releases to tell the users what is coming (#146), with no review, QA or
 * claim of their own.
 */
export const COMMUNITY_ROLE = 'community';

/** The Hub's six hats, for the homes, the sidebar, the role selector and the tags of a person's work. */
export type Hat = 'dev' | 'maintainer' | 'qa' | 'community' | 'planner' | 'contributor';

/**
 * The hats `roles` give: `qa` a QA, `community` a community manager,
 * `contributor` a contributor, `planner` a
 * planner, `dev` a dev, and `maintainer` a dev who is a maintainer too
 * (their moves on the team's PRs have a hat of their own); with no role, a
 * dev. The server's work engine and the web app's sidebar both read it.
 */
export function workRoles(roles: readonly string[] | undefined): Hat[] {
  const r = roles ?? [];
  const out: Hat[] = [];
  if (r.includes('dev') || r.includes(MAINTAINER_ROLE)) out.push('dev');
  if (r.includes(MAINTAINER_ROLE)) out.push('maintainer');
  if (r.includes(QA_ROLE)) out.push('qa');
  if (r.includes(COMMUNITY_ROLE)) out.push('community');
  if (r.includes(LOGIN_ROLE)) out.push('contributor');
  if (r.includes(PLANNER_ROLE)) out.push('planner');
  return out.length ? out : ['dev'];
}

/**
 * The team: devs (maintainers wear the Dev hat too) and planners. They see a
 * collision's shared files (src/widgets/my-work.ts) and everyone's lanes on
 * the Agents page (src/work/lanes.ts); anyone else, their own.
 */
export function onTeam(roles: readonly string[] | undefined): boolean {
  return workRoles(roles).some((h) => h === 'dev' || h === 'maintainer' || h === 'planner');
}

/** Every hat, in the role selector's order. */
export const HATS: readonly Hat[] = ['dev', 'maintainer', 'qa', 'community', 'contributor', 'planner'];

/**
 * Which role view an item of `role` shows in, for someone wearing `hats`:
 * its own, or, for a hat they don't wear (an issue to test given to a dev
 * planner who isn't on the QA team), the Dev view, else their first. The
 * web app's role selector and the agents' Today (`/api/v1/today?role=`)
 * both narrow by it.
 */
export function viewOfRole(role: Hat, hats: readonly Hat[]): Hat | undefined {
  return hats.includes(role) ? role : hats.includes('dev') ? 'dev' : hats[0];
}

/** Whether a maintainer's moves on the team's PRs are someone's work: every check goes through this. */
export const isMaintainer = (access: Pick<Access, 'roles'>) => !!access.roles?.includes(MAINTAINER_ROLE);

/**
 * The issues offered to `login` in a snapshot: a planner's picks, and for a
 * contributor (`roles`) their Areas' labels and epics.
 */
export function offeredIn(
  login: string,
  roles: readonly string[] | undefined,
  snap: Pick<Snapshot, 'board' | 'offers' | 'priorities'>,
) {
  const p = snap.priorities ?? NO_PRIORITIES;
  const contributor = isContributor(roles);
  return offeredTo(
    login,
    snap.board,
    snap.offers ?? [],
    contributor ? areasOf(p, login) : [],
    contributor ? areaEpicsOf(p, login) : [],
  );
}

/**
 * With the team's switch on (`devOffers`), the open issues of a dev's Areas
 * for them to claim: in Todo, nobody assigned or claiming them, carrying a
 * label of their Areas or under one of their epics; none for anyone without
 * the `dev` or `maintainer` role, or with the switch off. Unlike `offeredIn`,
 * it grants no access: pass the snapshot as the dev's rule scopes it, so
 * only what they may already see is offered.
 */
export function areaOpenIn(
  login: string,
  roles: readonly string[] | undefined,
  snap: Pick<Snapshot, 'board' | 'priorities'>,
) {
  const p = snap.priorities ?? NO_PRIORITIES;
  // A maintainer wears the Dev hat too (workRoles), whatever else their teams give them.
  if (!p.devOffers || !roles?.some((r) => r === 'dev' || r === MAINTAINER_ROLE)) return new Map<number, Offered>();
  return offeredTo(login, snap.board, [], areasOf(p, login), areaEpicsOf(p, login));
}

/** The board Statuses an epic's sub-issue nobody holds can be claimed in from the epic's page (the owner's choice). */
export const EPIC_CLAIM_STATUSES: readonly string[] = ['Todo', 'In progress'];

/**
 * The open sub-issues someone with `roles` may claim from their epic's page:
 * for a dev, a maintainer or a contributor (the owner's choice), each issue
 * under an epic, in Todo or In progress, with nobody assigned or claiming
 * it. Like `areaOpenIn`, it grants no access: pass the snapshot as their
 * rule scopes it, so the epic and the issue are both theirs to see.
 */
export function epicOpenIn(roles: readonly string[] | undefined, snap: Pick<Snapshot, 'board'>): Set<number> {
  const out = new Set<number>();
  if (!roles?.some((r) => r === 'dev' || r === MAINTAINER_ROLE || r === LOGIN_ROLE)) return out;
  const epics = new Set(snap.board.filter(isEpic).map((e) => e.number));
  for (const i of snap.board)
    if (
      i.parentNumber != null &&
      epics.has(i.parentNumber) &&
      !isEpic(i) &&
      !i.assignees.length &&
      i.boardStatus != null &&
      EPIC_CLAIM_STATUSES.includes(i.boardStatus)
    )
      out.add(i.number);
  return out;
}

/** The issues `login` claimed: theirs whatever their rule, as what is offered is. */
export function claimedIn(login: string, snap: Pick<Snapshot, 'claims'>): Set<number> {
  return new Set((snap.claims ?? []).filter((c) => same(c.login, login)).map((c) => c.number));
}

/** Whether `login` has issues offered or claimed: a view of their own (accessKey). */
export function hasOffers(
  login: string,
  roles: readonly string[] | undefined,
  snap: Pick<Snapshot, 'board' | 'offers' | 'priorities' | 'claims'>,
): boolean {
  return claimedIn(login, snap).size > 0 || offeredIn(login, roles, snap).size > 0;
}

/** The rule's view of a snapshot: the labels of its open issues, the reviews they posted, what is offered to them. */
export function visibilityFor(
  access: Access,
  snap: Pick<
    Snapshot,
    | 'issues'
    | 'board'
    | 'reviewsPosted'
    | 'offers'
    | 'priorities'
    | 'claims'
    | 'linkedIssues'
    | 'milestones'
    | 'computedAt'
    | 'founders'
  > &
    Partial<Pick<Snapshot, 'prs'>>,
): Visibility {
  const labels = new Map<number, string[]>();
  for (const i of snap.issues) labels.set(i.number, i.labels);
  for (const b of snap.board) if (!labels.has(b.number)) labels.set(b.number, b.labels);
  const known = new Map<number, KnownIssue>();
  // Bots' issues too (linkedIssues): a PR for one is in the Areas its labels name.
  for (const l of snap.linkedIssues ?? []) known.set(l.number, l);
  for (const i of snap.issues) known.set(i.number, { ...known.get(i.number), ...i });
  const priorities = snap.priorities ?? NO_PRIORITIES;
  const reviewed = new Set((snap.reviewsPosted ?? []).filter((r) => same(r.author, access.login)).map((r) => r.pr));
  const offered = offeredIn(access.login, access.roles, snap);
  const claimed = claimedIn(access.login, snap);
  const waiting = new Set((snap.prs ?? []).filter((p) => p.founderReview === 'waiting').map((p) => p.number));
  return new Visibility(access, {
    issueLabels: (n) => labels.get(n),
    issueOf: (n) => known.get(n),
    reviewed: (n) => reviewed.has(n),
    // From the snapshot, not the PR's facts: a PR's panel, search and the Showcase check a database row.
    foundersWait: (snap.founders ?? []).some((f) => same(f, access.login)) ? (n) => waiting.has(n) : undefined,
    offered: (n) => offered.has(n) || claimed.has(n),
    areas: areasOf(priorities, access.login),
    areaEpics: areaEpicsOf(priorities, access.login),
    focus: focusItems(priorities.focus, snap.milestones ?? [], snap.computedAt),
  });
}

/**
 * The snapshot as the rule lets them see it: every widget built from it
 * holds only what they may see. Releases, milestones' counts, CI, the
 * Viewer's tasks (It's a Plan) and the reporters' tasks stay: they are neither PRs, issues nor QA work.
 */
export function scopeSnapshot(snap: Snapshot, v: Visibility): Snapshot {
  if (v.full) return snap;
  const qaOf = new Map(snap.board.map((b) => [b.number, b.qa ?? null]));
  const issues = snap.issues.filter((i) => v.issue({ ...i, qa: qaOf.get(i.number) }));
  // Their QA field only where their QA work shows: To test and the QA page follow it.
  const board = snap.board
    .filter((b) => v.issue(b))
    .map((b) => (b.qa && !v.qa(b) ? { ...b, qa: null, qaCommentedAt: null } : b));
  const seenIssues = new Set([...issues.map((i) => i.number), ...board.map((b) => b.number)]);
  const issueShows = (n: number) => v.access.issues.level === 'all' || seenIssues.has(n);
  const prs = snap.prs
    .filter((p) => v.pr(p))
    // The issues it closes or refers to, only those they see.
    .map((p) => ({
      ...p,
      closesIssues: p.closesIssues.filter(issueShows),
      ...(p.refsIssues ? { refsIssues: p.refsIssues.filter(issueShows) } : {}),
    }));
  const seenPrs = new Set(prs.map((p) => p.number));
  // A session's Hub calls name an issue or a PR only where the reader sees it; its status
  // shows only where its live marker would (on a PR or an issue of the task that they see).
  const calls = (list: SnapshotSession[] | undefined, statusShows: boolean) =>
    list?.map((x) => {
      const { status, ...rest } = x;
      const kept: SnapshotSession = statusShows && status ? { ...rest, status } : rest;
      return x.hub
        ? {
            ...kept,
            hub: x.hub.map((c) =>
              c.number == null || (c.tool === 'pull_request' ? seenPrs.has(c.number) : issueShows(c.number))
                ? c
                : { ...c, number: null },
            ),
          }
        : kept;
    });
  const open = snap.prs.filter((p) => !p.isBot);
  const issueNumbers = new Set(snap.issues.map((i) => i.number));
  const held = heldIssues(snap.issues, snap.claims);
  const taskShows = (r: NonNullable<Snapshot['agents']>[number]) => {
    if (!r.task) return false;
    const on = taskTargets(r.task, r.login, open, issueNumbers, held);
    return (on.pr != null && seenPrs.has(on.pr)) || on.issues.some(issueShows);
  };
  return {
    ...snap,
    agents: snap.agents?.map((r) => ({
      ...r,
      // A main checkout session is on no card: its status is for full access only.
      sessions: calls(r.sessions, false),
      task: r.task ? { ...r.task, sessions: calls(r.task.sessions, taskShows(r)) } : null,
    })),
    prs,
    issues,
    board,
    linkedIssues: snap.linkedIssues?.filter((l) => issueShows(l.number)),
    crashes: snap.crashes?.filter((c) => issueShows(c.number)),
    claims: snap.claims?.filter((c) => seenIssues.has(c.number)),
    // A collision names the other's PRs and the shared issues they see; their login, branch and the
    // shared files always (the owner's choice): one with nothing left goes.
    collisions: snap.collisions
      ?.map((c) => ({
        ...c,
        prs: c.prs.filter((n) => seenPrs.has(n)),
        issuePrs: c.issuePrs.filter((n) => seenPrs.has(n)),
        issues: c.issues.filter(issueShows),
      }))
      .filter((c) => c.prs.length || c.issues.length || c.pathCount),
    // An issue's live agents with the issue; a PR's travel with the PR.
    issueAgents: snap.issueAgents
      ? Object.fromEntries(Object.entries(snap.issueAgents).filter(([n]) => issueShows(Number(n))))
      : undefined,
    reviewsPosted: snap.reviewsPosted?.filter((r) => seenPrs.has(r.pr)),
    // A contributor's next issue reads the merges (./widgets/my-work.ts): those they see, with
    // the issues they see. The rest of the history is the Control room's, on the full snapshot.
    mergedRecent: snap.mergedRecent
      ?.filter((p) => v.pr({ number: p.number, author: p.author, labels: p.labels, closesIssues: p.issues }))
      .map((p) => ({ ...p, issues: p.issues.filter(issueShows) })),
    // As the merges above: the PR they may see, for the held issues they see.
    assignedMerged: snap.assignedMerged
      ?.filter((p) => v.pr({ number: p.number, author: p.author, labels: p.labels, closesIssues: p.issues }))
      .map((p) => ({ ...p, issues: p.issues.filter(issueShows) }))
      .filter((p) => p.issues.length),
    // A QA's report on an issue they see: its verdict and the tester, as the issue's comment shows.
    qaReports: snap.qaReports?.filter((r) => issueShows(r.number)),
    // Agents' drafts on the issues they see: what and where, never the text. Each person's Today
    // takes their own (./widgets/my-work.ts); this scoped snapshot is shared by everyone with the
    // same rule, so it never keeps one person's alone. A planner's View as sees that one waits.
    drafts: snap.drafts?.filter((d) => issueShows(d.number)),
    qaIssues: [],
    // The closing queue is the planners', on the full snapshot.
    closing: [],
    recentBugs: [],
    // Merge queue runs are PRs' runs: their branches name the PRs.
    queueRuns: v.access.prs.level === 'all' ? snap.queueRuns : [],
    activity: {
      merged: snap.activity.merged.filter((m) => v.pr({ number: m.number, author: m.author, labels: [] })),
      opened: snap.activity.opened.filter((o) => issueShows(o.number)),
    },
  };
}

/**
 * The issues given to `login` to test: the board's QA field naming them and
 * the QA label (src/domain/qa.ts), whatever their QA level (a lead who sees
 * all QA work is given only their own).
 */
export function givenToTest(
  login: string,
  board: readonly { number: number; qa?: string | null; labels: string[] }[],
): Set<number> {
  return new Set(board.filter((b) => same(b.qa, login) && hasQaLabel(b.labels)).map((b) => b.number));
}

/**
 * Whether a PR is the fix of an issue given to them to test. It is shown to
 * them on their Test bench, whatever their PR level, but only as what the
 * bench needs (number, title, state, merged at, and its How to test steps,
 * written for the testers: the owner's choice): not through `Visibility.pr`,
 * so the rest of its description, CI, reviews and comments stay behind their
 * PR level.
 */
export function fixesGiven(p: { closesIssues?: number[]; refsIssues?: number[] }, given: ReadonlySet<number>): boolean {
  return linkedIssues(p).some((n) => given.has(n));
}
