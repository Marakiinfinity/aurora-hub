// Raw GitHub entities, the derived PR state and the webhook queue.
// Migrations in drizzle/ are generated from this file (npm run db:generate)
// and run on startup.

import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { Exceptions, Rule } from '../access/access.js';
import type { TestStep } from '../domain/pr-description.js';
import type { Focus } from '../domain/priorities.js';
import type { StepOutcome } from '../domain/qa-runs.js';
import type { ClaimItem } from '../domain/review-claims.js';
import type { QueueEvent } from '../domain/review-queue.js';
import type { TeamReview } from '../domain/team-reviews.js';
import type { ReleasePlan } from '../widgets/showcase.js';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'string' });

/** Every delivery received; doubles as the work queue (status pending → done). */
export const webhookDeliveries = pgTable(
  'webhook_deliveries',
  {
    id: text('id').primaryKey(), // X-GitHub-Delivery
    event: text('event').notNull(),
    action: text('action'),
    payload: jsonb('payload'),
    status: text('status', { enum: ['pending', 'processing', 'done', 'failed'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    error: text('error'),
    receivedAt: ts('received_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
  },
  (t) => [index('webhook_deliveries_status_idx').on(t.status, t.receivedAt)],
);

export const repos = pgTable('repos', {
  id: bigint('id', { mode: 'number' }).primaryKey(),
  owner: text('owner').notNull(),
  name: text('name').notNull(),
  defaultBranch: text('default_branch').notNull().default('main'),
  /** The default branch's head commit: its CI is the Build health widget's `main`. */
  headSha: text('head_sha'),
  headCommittedAt: ts('head_committed_at'),
  headMessage: text('head_message'),
  /** A check on the head commit changed: the main refresh reads GitHub's own rollup. */
  headRefreshRequestedAt: ts('head_refresh_requested_at'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export interface AwaitingRun {
  id: number | null;
  name: string | null;
  url: string | null;
  createdAt: string | null;
}

export const pullRequests = pgTable(
  'pull_requests',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    number: integer('number').notNull(),
    githubId: bigint('github_id', { mode: 'number' }),
    title: text('title').notNull(),
    url: text('url').notNull(),
    /** The description, for the description check's rules (src/domain/pr-description.ts); null until read. */
    body: text('body'),
    authorLogin: text('author_login'),
    authorType: text('author_type'),
    /** OWNER, MEMBER or COLLABORATOR is the team (pr-slots.ps1); anything else is an outside contributor. */
    authorAssociation: text('author_association'),
    state: text('state', { enum: ['open', 'closed', 'merged'] }).notNull(),
    isDraft: boolean('is_draft').notNull().default(false),
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    headSha: text('head_sha'),
    headCommittedAt: ts('head_committed_at'),
    headRef: text('head_ref'),
    headRepoFullName: text('head_repo_full_name'),
    baseRef: text('base_ref'),
    autoMerge: boolean('auto_merge').notNull().default(false),
    /** Issues the PR closes on merge (`Closes #n`), linking In progress issues to their PR. */
    closesIssues: jsonb('closes_issues').$type<number[]>().notNull().default([]),
    /** Issues its description refers to (`Refs #n`), read from the body (src/domain/issue-refs.ts). */
    refsIssues: jsonb('refs_issues').$type<number[]>().notNull().default([]),
    /** Workflow runs on the head commit waiting for a maintainer's approval (fork PRs). */
    awaitingApproval: jsonb('awaiting_approval').$type<AwaitingRun[]>().notNull().default([]),
    reviewDecision: text('review_decision'),
    /** MERGEABLE, CONFLICTING or UNKNOWN: CONFLICTING needs a rebase. */
    mergeable: text('mergeable'),
    additions: integer('additions'),
    deletions: integer('deletions'),
    /**
     * A PR's changed files that were there before it (not added or copied
     * ones), the first 100 GitHub lists, read with its claims: a task
     * changing one collides with it while it is open
     * (src/widgets/collisions.ts). Null until read; a closed PR keeps its last.
     */
    files: jsonb('files').$type<string[]>(),
    /**
     * The teams asked to review it and whether each approved
     * (src/domain/team-reviews.ts): the founders' review the pipeline reads.
     * Read with its claims; null until read.
     */
    teamReviews: jsonb('team_reviews').$type<TeamReview[]>(),
    createdAt: ts('created_at'),
    updatedAt: ts('updated_at').notNull(),
    closedAt: ts('closed_at'),
    mergedAt: ts('merged_at'),
    /** Who merged it; null while open or closed, or for one merged before the Hub read it. */
    mergedBy: text('merged_by'),
    /**
     * What the review claims read of it (src/domain/review-claims.ts): its claims,
     * who said something when, its reviews and its author's answers. Null until an
     * open PR's read brings them.
     */
    reviewClaim: jsonb('review_claim').$type<ClaimItem>(),
    /** Its reviews and its author's answers by the review queue's kinds (src/domain/review-queue.ts), read with the claims. */
    reviewEvents: jsonb('review_events').$type<QueueEvent[]>(),
    /** Set when a webhook changed something only a GraphQL refresh can complete. */
    refreshRequestedAt: ts('refresh_requested_at'),
    refreshedAt: ts('refreshed_at'),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.number] }), index('pull_requests_head_sha_idx').on(t.headSha)],
);

/**
 * Issue comments on PRs. prs.ps1 reads the last 10 comments of any kind, so
 * every comment keeps its id and time; only review-relevant ones keep a body.
 */
export const prComments = pgTable(
  'pr_comments',
  {
    id: bigint('id', { mode: 'number' }).primaryKey(),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    prNumber: integer('pr_number').notNull(),
    authorLogin: text('author_login'),
    body: text('body'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at'),
  },
  (t) => [index('pr_comments_pr_idx').on(t.repoId, t.prNumber, t.createdAt)],
);

/** The last 20 commits of each open PR, with parent counts. */
export const prCommits = pgTable(
  'pr_commits',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    prNumber: integer('pr_number').notNull(),
    sha: text('sha').notNull(),
    committedAt: ts('committed_at').notNull(),
    parentCount: integer('parent_count').notNull(),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.prNumber, t.sha] })],
);

export type StoredContext =
  | {
      kind: 'CheckRun';
      name: string;
      status: string | null;
      conclusion: string | null;
      startedAt: string | null;
      /** Its page on GitHub (the run's log). */
      url?: string | null;
    }
  | { kind: 'StatusContext'; context: string; state: string; url?: string | null };

/** Combined CI of a commit: its contexts, and the rollup state. */
export const checkRollups = pgTable(
  'check_rollups',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    sha: text('sha').notNull(),
    state: text('state'),
    contexts: jsonb('contexts').$type<StoredContext[]>().notNull().default([]),
    /** 'graphql' when the state came from GitHub's own rollup, 'webhook' when computed here. */
    source: text('source').notNull().default('webhook'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.sha] })],
);

export const mergeQueueEntries = pgTable(
  'merge_queue_entries',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    prNumber: integer('pr_number').notNull(),
    position: integer('position'),
    state: text('state'),
    enqueuedAt: ts('enqueued_at'),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.prNumber] })],
);

/** Output of src/domain/pr-state.ts per open PR. */
export const prState = pgTable(
  'pr_state',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    prNumber: integer('pr_number').notNull(),
    state: jsonb('state').notNull(),
    computedAt: ts('computed_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.prNumber] })],
);

export const issues = pgTable(
  'issues',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    number: integer('number').notNull(),
    githubId: bigint('github_id', { mode: 'number' }),
    title: text('title').notNull(),
    url: text('url').notNull(),
    state: text('state', { enum: ['open', 'closed'] }).notNull(),
    /** GitHub's close reason, lower case: completed, not_planned, duplicate, reopened. */
    stateReason: text('state_reason'),
    authorLogin: text('author_login'),
    authorType: text('author_type'),
    assignees: jsonb('assignees').$type<string[]>().notNull().default([]),
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    milestoneNumber: integer('milestone_number'),
    createdAt: ts('created_at'),
    updatedAt: ts('updated_at').notNull(),
    closedAt: ts('closed_at'),
    nodeId: text('node_id'),
    /** Status on the configured project board (Projects v2), null when not on it. */
    boardStatus: text('board_status'),
    boardAddedAt: ts('board_added_at'),
    /** The board's QA field: the login of the QA who tests it, null when none is named. */
    qa: text('qa'),
    /**
     * When its board Status last changed, as GitHub's timeline has it (or
     * when it was added to the board): read with the QA issues and the
     * refresh by node id, not the open issues list.
     */
    statusSince: ts('status_since'),
    /** Its QA's latest comment, read as statusSince is: a QA in Waiting Review has had their say after it. */
    qaCommentedAt: ts('qa_commented_at'),
    /**
     * Its reporter's (author's) latest comment, read as statusSince is: an
     * issue waiting for the reporter's answer (src/domain/reporter.ts) has it
     * once they comment after it got there.
     */
    reporterCommentedAt: ts('reporter_commented_at'),
    /**
     * A board change (projects_v2_item), a comment on a QA's issue or by the
     * reporter of one waiting for them, or its change asked for it to be read again.
     */
    refreshRequestedAt: ts('refresh_requested_at'),
    /** The organisation's issue type: Bug, Feature, Task, Epic. */
    issueType: text('issue_type'),
    /** The organisation's Priority field (Urgent, High, Medium, Low) and its rank, 0 most urgent. */
    priority: text('priority'),
    priorityRank: integer('priority_rank'),
    /** The epic it belongs to. */
    parentNumber: integer('parent_number'),
    /** Sub-issues, for an epic's progress. */
    subTotal: integer('sub_total'),
    subDone: integer('sub_done'),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.number] }), index('issues_node_idx').on(t.nodeId)],
);

/**
 * Crash report issues (src/domain/crash-report.ts): what the Hub reads of
 * their body, never the body itself. An issue the crash triage labelled, or
 * one whose body is a crash report. Closed ones stay: a crash's duplicates
 * are its count.
 */
export const crashReports = pgTable(
  'crash_reports',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    url: text('url').notNull(),
    state: text('state', { enum: ['open', 'closed'] }).notNull(),
    /** GitHub's reason for a closed issue, lower case: completed, not_planned, duplicate. */
    stateReason: text('state_reason'),
    /** Carries `crash-triaged`, which only a maintainer or the triage can set. */
    triaged: boolean('triaged').notNull().default(false),
    /** The signature the triage wrote, as written; null before the triage, or for a module without an id. */
    signature: text('signature'),
    /** The report's rows, validated: null when the body is no crash report. */
    version: text('version'),
    kind: text('kind'),
    /** The system's family (Windows, macOS, Linux…), not the system row. */
    os: text('os'),
    createdAt: ts('created_at'),
    updatedAt: ts('updated_at').notNull(),
    closedAt: ts('closed_at'),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.number] })],
);

export const milestones = pgTable(
  'milestones',
  {
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    state: text('state', { enum: ['open', 'closed'] }).notNull(),
    url: text('url'),
    dueOn: ts('due_on'),
    openIssues: integer('open_issues').notNull().default(0),
    closedIssues: integer('closed_issues').notNull().default(0),
    closedAt: ts('closed_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.repoId, t.number] })],
);

export interface ReleaseAsset {
  name: string;
  size: number | null;
  downloads: number | null;
  url: string | null;
}

export const releases = pgTable(
  'releases',
  {
    id: bigint('id', { mode: 'number' }).primaryKey(),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    tag: text('tag').notNull(),
    name: text('name'),
    prerelease: boolean('prerelease').notNull().default(false),
    draft: boolean('draft').notNull().default(false),
    url: text('url'),
    publishedAt: ts('published_at'),
    assets: jsonb('assets').$type<ReleaseAsset[]>().notNull().default([]),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('releases_published_idx').on(t.repoId, t.publishedAt)],
);

/** Recent merge-queue workflow runs, for the Build health widget. */
export const workflowRuns = pgTable(
  'workflow_runs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey(),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    name: text('name'),
    event: text('event').notNull(),
    status: text('status'),
    conclusion: text('conclusion'),
    headSha: text('head_sha'),
    headBranch: text('head_branch'),
    url: text('url'),
    createdAt: ts('created_at'),
    updatedAt: ts('updated_at'),
  },
  (t) => [index('workflow_runs_event_idx').on(t.repoId, t.event, t.createdAt)],
);

/**
 * CI jobs that asked for a self-hosted runner, from `workflow_job` webhooks:
 * the Build health card shows each runner's last job and the jobs waiting
 * for one. Runner status itself needs Administration read, not granted.
 */
export const runnerJobs = pgTable(
  'runner_jobs',
  {
    id: bigint('id', { mode: 'number' }).primaryKey(),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    runId: bigint('run_id', { mode: 'number' }),
    name: text('name').notNull(),
    workflow: text('workflow'),
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    runnerName: text('runner_name'),
    /** queued, waiting, in_progress or completed. */
    status: text('status').notNull(),
    conclusion: text('conclusion'),
    url: text('url'),
    createdAt: ts('created_at').notNull(),
    startedAt: ts('started_at'),
    completedAt: ts('completed_at'),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [index('runner_jobs_status_idx').on(t.repoId, t.status)],
);

/**
 * The last state each notification rule saw, per key ("pr:42:verdict",
 * "main-ci", "release:123"): a message goes out only when it changes.
 */
export const notifications = pgTable('notifications', {
  key: text('key').primaryKey(),
  state: text('state').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** Small key/value facts about syncing: when the backfill ran, the last reconcile. */
export const syncMeta = pgTable('sync_meta', {
  key: text('key').primaryKey(),
  value: jsonb('value'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** People who signed in: members of a sign-in team when they did. */
export const users = pgTable('users', {
  githubId: bigint('github_id', { mode: 'number' }).primaryKey(),
  login: text('login').notNull(),
  name: text('name'),
  avatarUrl: text('avatar_url'),
  /**
   * Their roles on the roster (src/auth/roster.ts: the sign-in teams they
   * are on, their login's; an owner's planner role is added on read, never
   * kept here), as GitHub answered at sign-in or the hourly recheck.
   */
  roles: jsonb('roles').$type<string[]>().notNull().default([]),
  createdAt: ts('created_at').notNull().defaultNow(),
  lastSignInAt: ts('last_sign_in_at').notNull().defaultNow(),
  /**
   * What their devices notify them of: Act now reasons they picked in
   * Settings (src/push/reasons.ts). Null until they choose: a waiting session.
   */
  pushReasons: jsonb('push_reasons').$type<string[]>(),
});

/**
 * Sign-in sessions. The cookie holds a random token; only its SHA-256 is
 * stored, so a database dump can't be replayed as a cookie. The GitHub user
 * token is never kept: team membership is rechecked with the App's
 * installation token.
 */
export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.githubId, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    /** Last time team membership was confirmed. */
    checkedAt: ts('checked_at').notNull(),
  },
  (t) => [index('sessions_user_idx').on(t.userId)],
);

/**
 * Personal API tokens, for scripts, tools and agents reading the API (the
 * aurora-tools panel, a task-manager sync, someone's coding agent). Like
 * sessions, only the SHA-256 is stored; the token is shown once, when
 * created. A token acts as its owner, read-only, and stops working when they
 * leave the team or when it expires.
 */
export const apiTokens = pgTable(
  'api_tokens',
  {
    id: serial('id').primaryKey(),
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.githubId, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    /** The token's first characters, so its owner can tell their tokens apart. */
    prefix: text('prefix').notNull(),
    /**
     * `read`: the read API. `report`: only sends its owner's agent tasks (the
     * reporter on their PC), and reads nothing.
     */
    scope: text('scope', { enum: ['read', 'report'] })
      .notNull()
      .default('read'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at'),
    /** The request it made at `last_used_at` (`GET /api/me/work`): the route, never its query. */
    lastRoute: text('last_route'),
    /** Null: it doesn't expire (every token made before expiry existed). */
    expiresAt: ts('expires_at'),
    /** Last time the owner's team membership was confirmed. */
    checkedAt: ts('checked_at').notNull(),
    /**
     * An app signed in through OAuth (src/auth/oauth.ts): its client id. The
     * token is then a one-hour access token, `expires_at` its end, renewed
     * with the refresh token below. Null: a token made in Settings.
     */
    clientId: text('client_id'),
    refreshHash: text('refresh_hash').unique(),
    /**
     * The refresh token it replaced: shown again, it was copied, and the
     * connection ends (RFC 9700 §4.14.2).
     */
    previousRefreshHash: text('previous_refresh_hash').unique(),
    /** The connection ends here unless the app renews it before (90 days without use). */
    refreshExpiresAt: ts('refresh_expires_at'),
  },
  (t) => [index('api_tokens_user_idx').on(t.userId)],
);

/**
 * The apps that registered themselves for OAuth sign-in (Dynamic Client
 * Registration). Apps known by a metadata document's URL aren't kept here.
 */
export const oauthClients = pgTable('oauth_clients', {
  id: text('id').primaryKey(),
  /** As the app named itself: shown on the Allow page as its own claim. */
  name: text('name').notNull(),
  redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  /** When the person last saw its Allow page or it last got tokens: one unused for long is forgotten. */
  lastUsedAt: ts('last_used_at'),
});

/** An authorization code, from the Allow page to the app's token request: one use, five minutes. */
export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull(),
  clientName: text('client_name').notNull(),
  userId: bigint('user_id', { mode: 'number' })
    .notNull()
    .references(() => users.githubId, { onDelete: 'cascade' }),
  redirectUri: text('redirect_uri').notNull(),
  /** Whether the app named `redirect_uri` itself: its token request must then name it too. */
  redirectGiven: boolean('redirect_given').notNull().default(true),
  codeChallenge: text('code_challenge').notNull(),
  /** When GitHub last confirmed the person's membership, carried to the token. */
  checkedAt: ts('checked_at').notNull(),
  expiresAt: ts('expires_at').notNull(),
  /**
   * The token it was traded for. A code is kept until it expires, so one
   * shown again (copied on its way) ends that token too (RFC 6749 §4.1.2).
   */
  tokenId: integer('token_id'),
});

/** A Claude Code session as the reporter sends it: no prompt, no transcript. */
export interface AgentSession {
  /** A short hash of the session id: tells sessions apart, nothing more. */
  id: string;
  /** working: a turn is running; waiting: it needs its human; idle: the turn ended. */
  state: 'working' | 'waiting' | 'idle';
  startedAt: string | null;
  lastAt: string | null;
  /** The PR it last ran `gh pr <command> <number>` on: a review, most of the time. */
  pr?: number | null;
  /** While waiting: a tool use to approve, a question, or a reply (its turn ended); null when the reporter can't tell. */
  waitingFor?: WaitingFor | null;
  /** Its latest calls to the Hub's MCP tools (the reporter's hook): the tool, and the issue or PR it named. */
  hub?: HubCall[];
  /** The status line its agent last set with the Hub's `set_status` tool (the reporter's hook). */
  status?: AgentStatus | null;
  /**
   * Its Remote Control session id (`session_…`) while connected (the desktop
   * app's hook): opens it at claude.ai/code for its owner alone. Never in the
   * snapshot (src/widgets/snapshot.ts loadAgentRows); GET /api/work/links
   * serves it.
   */
  remote?: string | null;
}

/** What an agent says it is doing, in its own words: one line, STATUS_MAX characters at most. */
export interface AgentStatus {
  text: string;
  at: string;
}

/** A session's call to one of the Hub's MCP tools; never what else it was asked. */
export interface HubCall {
  tool: string;
  number?: number | null;
  at: string;
}

export type WaitingFor = 'permission' | 'question' | 'reply';

/**
 * The reporters on team members' PCs (web/public/reporter/hub-reporter.ps1):
 * one per person and machine, with the last time it reported.
 */
export const agentReporters = pgTable(
  'agent_reporters',
  {
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.githubId, { onDelete: 'cascade' }),
    machine: text('machine').notNull(),
    version: text('version'),
    /** Claude Code sessions in the main checkout (not in a task's worktree). */
    sessions: jsonb('sessions').$type<AgentSession[]>().notNull().default([]),
    /** Claude Code's hook on that PC (null: not told, as by a script before version 10). */
    hook: text('hook', { enum: ['on', 'partial', 'off'] }),
    /** The agent rule files main changed since the main checkout left it (null: not told). */
    rulesBehind: jsonb('rules_behind').$type<string[]>(),
    firstSeenAt: ts('first_seen_at').notNull(),
    reportedAt: ts('reported_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.machine] })],
);

/**
 * The tasks a reporter last saw: the Aurora worktrees on that PC, each
 * replaced by the next report, gone with its worktree. Only names, branches,
 * times, counts, the last commit's subject and the agent rule files behind
 * main: no other path, no code.
 */
export const agentTasks = pgTable(
  'agent_tasks',
  {
    userId: bigint('user_id', { mode: 'number' }).notNull(),
    machine: text('machine').notNull(),
    /** The worktree's folder name, as new-task.ps1 made it. */
    name: text('name').notNull(),
    branch: text('branch'),
    lastCommitAt: ts('last_commit_at'),
    lastCommit: text('last_commit'),
    /** Newest change among the worktree's uncommitted files. */
    lastChangeAt: ts('last_change_at'),
    /** Last Claude Code event in the worktree, when the person installed the hook. */
    agentAt: ts('agent_at'),
    changedFiles: integer('changed_files'),
    /** Commits on the branch not on origin/main. */
    ahead: integer('ahead'),
    /** Its checked-out commit and that commit's parents: a review checkout holds the PR's head. */
    head: text('head'),
    parents: jsonb('parents').$type<string[]>().notNull().default([]),
    /** Claude Code sessions working in this worktree, from the person's hook. */
    sessions: jsonb('sessions').$type<AgentSession[]>().notNull().default([]),
    /** Its remote branch: set, gone (deleted there) or none (never pushed); null: not told. */
    upstream: text('upstream', { enum: ['set', 'gone', 'none'] }),
    /** Commits on no remote-tracking branch, unless its remote branch is gone. */
    unpushed: integer('unpushed'),
    /** The agent rule files main changed since the worktree left it (null: not told). */
    rulesBehind: jsonb('rules_behind').$type<string[]>(),
    /**
     * The files it changes that exist on main (the desktop app's; null: not
     * told), for collisions only (src/widgets/collisions.ts): never in the
     * snapshot's rows, never shown but where two people change the same one.
     */
    paths: jsonb('paths').$type<string[]>(),
    firstSeenAt: ts('first_seen_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.machine, t.name] }),
    foreignKey({
      columns: [t.userId, t.machine],
      foreignColumns: [agentReporters.userId, agentReporters.machine],
    }).onDelete('cascade'),
  ],
);

/** Where a PC's Claude sessions ran during a span: a task (its folder name), or "" for the main checkout. */
export interface SpanPlace {
  name: string;
  branch: string | null;
  /** The most urgent of its sessions' states. */
  state: 'working' | 'waiting' | 'idle';
  sessions: number;
}

/**
 * Each PC's Claude sessions over time, for the Agents page's lanes
 * (src/work/lanes.ts): one row per stretch the PC stayed in one state, its
 * sessions in the same places, from its reports. Kept 14 days.
 */
export const agentSpans = pgTable(
  'agent_spans',
  {
    id: serial('id').primaryKey(),
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.githubId, { onDelete: 'cascade' }),
    machine: text('machine').notNull(),
    /** The most urgent of its sessions' states; none: the PC reported, with no session shown. */
    state: text('state', { enum: ['working', 'waiting', 'idle', 'none'] }).notNull(),
    places: jsonb('places').$type<SpanPlace[]>().notNull().default([]),
    fromAt: ts('from_at').notNull(),
    /** Its last report in that state. */
    untilAt: ts('until_at').notNull(),
  },
  (t) => [index('agent_spans_pc_idx').on(t.userId, t.machine, t.untilAt), index('agent_spans_until_idx').on(t.untilAt)],
);

/**
 * The Aurora Viewer's tasks, from its It's a Plan project (src/plan/sync.ts):
 * every issue but the archived ones, replaced at each read that saw a
 * change. Thousands of them: kept here for the Tasks page and the search,
 * rather than in the widgets' snapshot.
 */
export const planTasks = pgTable(
  'plan_tasks',
  {
    /** The issue's id in It's a Plan. */
    id: integer('id').primaryKey(),
    /** AV-123. */
    identifier: text('identifier').notNull(),
    /** 123: its place in the web app's address. */
    number: integer('number').notNull(),
    title: text('title').notNull(),
    /** The description, plain: links to their text, no bold. */
    text: text('text').notNull(),
    state: text('state', { enum: ['todo', 'inProgress', 'gridCheck', 'done', 'canceled'] }).notNull(),
    /** The column's own name. */
    column: text('column').notNull(),
    section: text('section').notNull(),
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    priority: text('priority'),
    initiative: text('initiative'),
    parentId: integer('parent_id'),
    /** 0 for a task, 1 and more for its subtasks. */
    depth: integer('depth').notNull(),
    /** The board's order. */
    rank: integer('rank').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('plan_tasks_section_idx').on(t.section, t.rank)],
);

/**
 * Browsers and installed apps where a person turned on notifications
 * (Settings): Web Push subscriptions. The push service's endpoint is the
 * address to call; it carries no data of ours.
 */
export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: serial('id').primaryKey(),
    userId: bigint('user_id', { mode: 'number' })
      .notNull()
      .references(() => users.githubId, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull().unique(),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSentAt: ts('last_sent_at'),
  },
  (t) => [index('push_subscriptions_user_idx').on(t.userId)],
);

/** Waiting sessions already notified, so each wait is announced once. */
export const pushSent = pgTable('push_sent', {
  key: text('key').primaryKey(),
  sentAt: ts('sent_at').notNull().defaultNow(),
});

/**
 * The planners' steering (src/domain/priorities.ts): one row (`id` 1), the
 * team's Focus (null: none), whether the PRs to review come before new
 * work, and whether devs are offered the open issues of their Areas. Set on
 * the Team page.
 */
export const teamPriorities = pgTable('team_priorities', {
  id: integer('id').primaryKey(),
  focus: jsonb('focus').$type<Focus>(),
  reviewsFirst: boolean('reviews_first').notNull().default(false),
  devOffers: boolean('dev_offers').notNull().default(false),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
});

/**
 * Each person's Areas: the labels they own, in order, and the epics they own,
 * in order (`login` lower case). Two people may share one.
 */
export const personAreas = pgTable('person_areas', {
  login: text('login').primaryKey(),
  labels: jsonb('labels').$type<string[]>().notNull(),
  /** Epics: an issue under one is in their Areas, as one with a label of theirs is. */
  epics: jsonb('epics').$type<number[]>().notNull().default([]),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
});

/**
 * Who reviews PRs (`login` lower case), the contributors each is the
 * reviewer of record for (lower case; a contributor has one at most), and
 * their weekly review duty. With no row, everyone gets PRs to review, as
 * before.
 */
export const reviewers = pgTable('reviewers', {
  login: text('login').primaryKey(),
  contributors: jsonb('contributors').$type<string[]>().notNull().default([]),
  /**
   * Their weekly review duty (src/domain/priorities.ts `ReviewDuty`): `most`,
   * `atLeast` or `upTo`, with `duty_count` for the last two. None: the team's
   * order, as before.
   */
  duty: text('duty'),
  dutyCount: integer('duty_count'),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
});

/**
 * The issues and PRs the planners highlight (`number`: the Hub follows one
 * repository): each goes to the top of its Priority, for everyone (`for`
 * empty) or only the people it names (lower case). Removed when its issue
 * closes or its PR merges or closes (src/priorities/highlights.ts).
 */
export const highlights = pgTable('highlights', {
  number: integer('number').primaryKey(),
  note: text('note'),
  for: jsonb('for').$type<string[]>().notNull().default([]),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
});

/**
 * A task's collisions someone marked seen (src/widgets/collisions.ts), by
 * their login in lower case and the item's key (one per task): what they held
 * then, so that it comes back to Act now once it grows (a new person, shared
 * issue, PR or file). Hub only.
 */
export const collisionsSeen = pgTable(
  'collisions_seen',
  {
    login: text('login').notNull(),
    key: text('key').notNull(),
    /** The people the task ran into, in lower case: one more brings it back. */
    logins: jsonb('logins').$type<string[]>().notNull().default([]),
    issues: jsonb('issues').$type<number[]>().notNull().default([]),
    prs: jsonb('prs').$type<number[]>().notNull().default([]),
    paths: jsonb('paths').$type<string[]>().notNull().default([]),
    pathCount: integer('path_count').notNull().default(0),
    seenAt: ts('seen_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.login, t.key] })],
);

/**
 * Someone's Hub name and custom role (src/domain/people.ts), by their login
 * in lower case: a nickname the Hub shows in place of their login, set by
 * them or a planner, and one custom role (its words and icon), set by a
 * planner. Hub only: nothing goes to GitHub. A row with neither is removed.
 */
export const personProfiles = pgTable('person_profiles', {
  login: text('login').primaryKey(),
  nickname: text('nickname'),
  customRoleText: text('custom_role_text'),
  customRoleIcon: text('custom_role_icon'),
  updatedBy: text('updated_by').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/**
 * Every team review comment the Hub has seen (`## Review`, `## Maintainer
 * review`, `## Changes requested`), by its GitHub id: `pr_comments` keeps
 * only a PR's last 10 comments, so a review could drop out of it mid-week.
 * A review duty counts the week from here (src/widgets/snapshot.ts). Written
 * by the sync and the webhooks, never rewritten by a refresh; kept 14 days
 * (pruneSyncData).
 */
export const reviewLog = pgTable(
  'review_log',
  {
    commentId: bigint('comment_id', { mode: 'number' }).primaryKey(),
    repoId: bigint('repo_id', { mode: 'number' }).notNull(),
    prNumber: integer('pr_number').notNull(),
    authorLogin: text('author_login').notNull(),
    postedAt: ts('posted_at').notNull(),
  },
  (t) => [index('review_log_posted_idx').on(t.repoId, t.postedAt)],
);

/**
 * The priority profiles from before the Focus and Areas (drizzle/0031 read
 * them into `team_priorities` and `person_areas`): no longer read or
 * written, kept for one release so rolling back finds them. Dropped in a
 * later migration, with `queue_choices`.
 */
export const queueProfiles = pgTable(
  'queue_profiles',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull().unique(),
    description: text('description').notNull().default(''),
    // The entries of before the Focus: labels or PR review, each hard or soft.
    entries: jsonb('entries').$type<unknown[]>().notNull().default([]),
    // The labels of `entries`, written with them for one release: the image
    // before entries reads this column, so rolling back keeps working (its
    // labels only order). Dropped in a later migration.
    labels: jsonb('labels').$type<string[]>().notNull().default([]),
    owner: text('owner'),
    updatedBy: text('updated_by').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('queue_profiles_owner_idx').on(t.owner)],
);

/**
 * Which profile ordered whose queue, before the Focus and Areas (`*team` the
 * team focus, or a lower-case login): kept for one release, as `queue_profiles`.
 */
export const queueChoices = pgTable('queue_choices', {
  scope: text('scope').primaryKey(),
  profileId: integer('profile_id')
    .notNull()
    .references(() => queueProfiles.id, { onDelete: 'cascade' }),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
});

/** Who changed the Focus, reviews first or someone's Areas (the profiles before them), and when: the Team page's history. */
export const queueLog = pgTable(
  'queue_log',
  {
    id: serial('id').primaryKey(),
    at: ts('at').notNull().defaultNow(),
    by: text('by').notNull(),
    text: text('text').notNull(),
  },
  (t) => [index('queue_log_at_idx').on(t.at)],
);

/**
 * Who sees what (src/access/): the rule of a role (`scope` `role:<name>`,
 * one of the fixed roles but the planner's) or the exceptions of one person
 * (`scope` their lower-case login; a full rule from before exceptions reads
 * as exceptions setting every level), set by the planners.
 */
export const accessRules = pgTable('access_rules', {
  scope: text('scope').primaryKey(),
  rule: jsonb('rule').$type<Rule | Exceptions>().notNull(),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
});

/** Who changed a rule, and when: the Team page's history. */
export const accessLog = pgTable(
  'access_log',
  {
    id: serial('id').primaryKey(),
    at: ts('at').notNull().defaultNow(),
    by: text('by').notNull(),
    text: text('text').notNull(),
  },
  (t) => [index('access_log_at_idx').on(t.at)],
);

/**
 * The sign-in teams, as the planners list them in the Team page;
 * hub.config.yaml `signIn.teams` are added once each at start
 * (`added_by` hub.config.yaml), then changed like any other. `team` is the
 * GitHub team's slug, `name` its name when it was added.
 */
export const signInTeams = pgTable('sign_in_teams', {
  team: text('team').primaryKey(),
  name: text('name').notNull(),
  role: text('role').notNull(),
  addedBy: text('added_by').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
});

/**
 * People the planners let sign in by their GitHub login, outside the
 * sign-in teams (contributors outside the organisation, say), each with a
 * role. Kept by GitHub user id, which a rename doesn't change: someone who
 * takes up a freed login is not let in. `login` is the one GitHub last gave
 * (when added, then at each sign-in).
 */
export const signInPeople = pgTable('sign_in_people', {
  githubId: bigint('github_id', { mode: 'number' }).primaryKey(),
  login: text('login').notNull(),
  role: text('role').notNull(),
  addedBy: text('added_by').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
});

/**
 * Issues a planner offers someone to take (the contributor view, /contribute):
 * `login` lower case. Kept by issue number, the Hub's one repository's.
 */
export const issueOffers = pgTable(
  'issue_offers',
  {
    number: integer('number').notNull(),
    login: text('login').notNull(),
    offeredBy: text('offered_by').notNull(),
    offeredAt: ts('offered_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.number, t.login] })],
);

/**
 * A contributor's claim of an issue offered to them: one per issue, the
 * first wins. It counts as the assignment in the Hub (src/domain/contribute.ts),
 * and, with `writes.claims` on, is made their GitHub assignment too
 * (docs/writes.md). `login` as they signed in.
 */
export const issueClaims = pgTable('issue_claims', {
  number: integer('number').primaryKey(),
  login: text('login').notNull(),
  claimedAt: ts('claimed_at').notNull().defaultNow(),
  /**
   * Its GitHub assignment: `queued` until the write is made, `assigned` once
   * GitHub has them, `hub-only` when GitHub can't assign them yet,
   * `failed` when the write failed; null when the Hub wasn't to write it
   * (the switch off, or a claim from before the write path).
   */
  github: text('github', { enum: ['queued', 'assigned', 'hub-only', 'failed'] }),
});

/** What a held release puts back when undone (github_writes.restores). */
export interface HeldRelease {
  claimedAt: string;
  github: 'queued' | 'assigned' | 'hub-only' | 'failed' | null;
  /** The ids of the claim's writes the release cancelled before they were sent. */
  requeue: number[];
}

/**
 * The Hub's writes to GitHub (src/github/write-queue.ts, docs/writes.md):
 * each a row before it is made, sent in order by a worker, kept as the
 * record of what the Hub wrote, for whom, at whose asking.
 */
export const githubWrites = pgTable(
  'github_writes',
  {
    id: serial('id').primaryKey(),
    createdAt: ts('created_at').notNull().defaultNow(),
    kind: text('kind', {
      enum: [
        'assign',
        'unassign',
        'status',
        'comment',
        'open-issue',
        'reply',
        'close',
        'reopen',
        'review-claim',
        'review-release',
        'qa',
      ],
    }).notNull(),
    /** The issue's number; an `open-issue` has one once GitHub made the issue. */
    number: integer('number'),
    /** Whom it is about: the person assigned or unassigned, the claimer whose work moves the Status or is released, an idea's author. */
    login: text('login').notNull(),
    /** A `status`'s board Status (In progress, Todo); a `comment`'s text; a `qa`'s QA, to and from (JSON). */
    value: text('value'),
    /** The feature idea an `open-issue` opens the issue of. */
    ideaId: integer('idea_id'),
    /** Who asked: the claimer, a planner, or `aurora-hub` for the Hub's own. */
    askedBy: text('asked_by').notNull(),
    /**
     * `sending` while the worker makes it (back to `queued` after a crash);
     * `cancelled` when it was never sent (a claim let go or ended first).
     */
    state: text('state', { enum: ['queued', 'sending', 'done', 'skipped', 'failed', 'cancelled'] })
      .notNull()
      .default('queued'),
    attempts: integer('attempts').notNull().default(0),
    /** When a queued one may be tried (again). */
    nextAt: ts('next_at').notNull().defaultNow(),
    /** Why it was skipped, or its last error. */
    error: text('error'),
    /** What it made on GitHub, when that has a page of its own: a comment's URL. */
    url: text('url'),
    /** A `comment` written as this person, with their authorization (user_grants); null: as the App. */
    asLogin: text('as_login'),
    /**
     * The write this one goes after, and only once it is done: a QA's Fail
     * moves the board back to Todo only after their report is posted.
     */
    follows: integer('follows'),
    /**
     * A claim's release held for its Undo (`nextAt` its end): the claim it
     * ended, put back as it was if its claimer undoes the release before it
     * is sent, and the claim's writes the release cancelled, queued again.
     */
    restores: jsonb('restores').$type<HeldRelease>(),
    doneAt: ts('done_at'),
  },
  (t) => [index('github_writes_queue_idx').on(t.state, t.nextAt), index('github_writes_created_idx').on(t.createdAt)],
);

/**
 * Someone's leave for the Hub to comment on GitHub as them
 * (src/auth/user-grants.ts): their App user authorization's tokens, given
 * from Settings, encrypted with the deployment's USER_TOKEN_KEY (AES-256-GCM,
 * bound to their account's id). Ends when they stop it, when GitHub refuses
 * its refresh, or when they leave the team.
 */
export const userGrants = pgTable('user_grants', {
  userId: bigint('user_id', { mode: 'number' })
    .primaryKey()
    .references(() => users.githubId, { onDelete: 'cascade' }),
  access: text('access').notNull(),
  accessExpiresAt: ts('access_expires_at'),
  refresh: text('refresh'),
  refreshExpiresAt: ts('refresh_expires_at'),
  grantedAt: ts('granted_at').notNull().defaultNow(),
  refreshedAt: ts('refreshed_at'),
});

/**
 * The team's feature ideas (src/ideas/store.ts, docs/ideas.md): proposed and
 * voted on by the team; one a planner approves gets its feature request
 * issue opened on GitHub by the Hub.
 */
export const featureIdeas = pgTable(
  'feature_ideas',
  {
    id: serial('id').primaryKey(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    title: text('title').notNull(),
    body: text('body').notNull().default(''),
    author: text('author').notNull(),
    /** The repository's area labels it picked (hub.config.yaml `ideas.areas`): its issue's labels. */
    areas: jsonb('areas').$type<string[]>().notNull().default([]),
    /** Proposed on the page, or by the author's agent (a token): an agent's idea starts with no vote. */
    via: text('via', { enum: ['page', 'agent'] })
      .notNull()
      .default('page'),
    /**
     * `voting` until a planner approves it; `approved` then, its
     * issue queued (or the writes switched off); `issued` once GitHub made
     * it; `declined` by a planner, with why.
     */
    state: text('state', { enum: ['voting', 'approved', 'issued', 'declined'] })
      .notNull()
      .default('voting'),
    approvedAt: ts('approved_at'),
    /** The planner who approved it; null for one approved by the votes, before the planners approved by hand. */
    approvedBy: text('approved_by'),
    /** Its feature request issue, once opened. */
    issueNumber: integer('issue_number'),
    declinedBy: text('declined_by'),
    declineReason: text('decline_reason'),
  },
  (t) => [index('feature_ideas_state_idx').on(t.state)],
);

/** One vote per person per idea: +1 or -1. Logins in lower case. */
export const ideaVotes = pgTable(
  'idea_votes',
  {
    ideaId: integer('idea_id')
      .notNull()
      .references(() => featureIdeas.id, { onDelete: 'cascade' }),
    login: text('login').notNull(),
    value: integer('value').notNull(),
    at: ts('at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ideaId, t.login] })],
);

/**
 * A QA's test run of an issue (#101, PR 8; src/qa/runs.ts): the fix PR's How
 * to test steps copied when it starts, an outcome for each, the build and the
 * environment, saved as the tester goes. One `open` run per tester and issue
 * (the owner's choice); a dropped one stays as history, and a retest starts
 * a new run. `login` in lower case.
 */
export const qaRuns = pgTable(
  'qa_runs',
  {
    id: serial('id').primaryKey(),
    issueNumber: integer('issue_number').notNull(),
    login: text('login').notNull(),
    /** `reported`: its report was posted (queued) with a verdict; `dropped`: ended without one. */
    state: text('state', { enum: ['open', 'dropped', 'reported'] })
      .notNull()
      .default('open'),
    /** A reported run's verdict. */
    verdict: text('verdict', { enum: ['pass', 'fail'] }),
    /** A reported run's comment: the `reply` write that posts it (github_writes). */
    reportWrite: integer('report_write'),
    /** Its comment on GitHub, once the issue_comment webhook brought it back (PR 9b): its id and address. */
    commentId: bigint('comment_id', { mode: 'number' }),
    commentUrl: text('comment_url'),
    /** The comment's last update the Hub read: an older delivery, come late, is ignored. */
    commentUpdatedAt: ts('comment_updated_at'),
    /** When its comment was deleted on GitHub, or its verdict edited out: the report no longer stands. */
    withdrawnAt: ts('withdrawn_at'),
    /** The fix PR the steps came from; null when the issue had none. */
    prNumber: integer('pr_number'),
    steps: jsonb('steps').$type<TestStep[]>().notNull().default([]),
    /** Whether the steps are the Hub's draft (qa_drafted_steps), the fix PR giving none: its report says so. */
    stepsDrafted: boolean('steps_drafted').notNull().default(false),
    /** One per step, in their order. */
    outcomes: jsonb('outcomes').$type<StepOutcome[]>().notNull().default([]),
    build: text('build').notNull().default(''),
    environment: text('environment').notNull().default(''),
    notes: text('notes').notNull().default(''),
    startedAt: ts('started_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    endedAt: ts('ended_at'),
    /** One more at each change: the page keeps the latest answer, whatever order they come back in. */
    revision: integer('revision').notNull().default(0),
    /**
     * A planner's word on a Pass in the closing queue (#183): `accepted` (closed, or Done on the
     * board), `retest` (back on the QA's To test) or `back` (back to the dev, as a Fail); null
     * while it waits. Who, when, and the write it queued (the close or Done, or the reason's comment).
     */
    closing: text('closing', { enum: ['accepted', 'retest', 'back'] }),
    closingBy: text('closing_by'),
    closingAt: ts('closing_at'),
    closingWrite: integer('closing_write'),
  },
  (t) => [
    index('qa_runs_issue_idx').on(t.issueNumber),
    index('qa_runs_comment_idx').on(t.commentId),
    uniqueIndex('qa_runs_open_idx').on(t.issueNumber, t.login).where(sql`${t.state} = 'open'`),
  ],
);

/**
 * Test steps the Hub drafted for an issue whose fix PR gives none, at its
 * QA's ask (src/qa/steps-drafter.ts): one per issue, a redraft replaces it.
 * Kept in the Hub only; a test run copies them as it copies a PR's steps.
 */
export const qaDraftedSteps = pgTable('qa_drafted_steps', {
  issueNumber: integer('issue_number').primaryKey(),
  /** The fix PR it was drafted from; null when the issue had none. */
  prNumber: integer('pr_number'),
  steps: jsonb('steps').$type<TestStep[]>().notNull(),
  /** The QA who asked, in lower case, and what they asked to focus on. */
  by: text('by').notNull(),
  hint: text('hint'),
  model: text('model').notNull(),
  at: ts('at').notNull().defaultNow(),
});

/**
 * A person's draft on an issue, written by their agent (#101, PR 10): a
 * comment, a close (its summary and reason), a reopen (why) or a QA report
 * (its verdict and text), waiting for them to read it and post it from the
 * Hub, or discard it. One per person and issue (the owner's choice): a new
 * one replaces it. Logins in lower case.
 */
export const drafts = pgTable(
  'drafts',
  {
    id: serial('id').primaryKey(),
    login: text('login').notNull(),
    issueNumber: integer('issue_number').notNull(),
    kind: text('kind', { enum: ['comment', 'close', 'reopen', 'report'] }).notNull(),
    text: text('text').notNull(),
    /** A close's reason, and the issue a duplicate repeats. */
    reason: text('reason', { enum: ['completed', 'not_planned', 'duplicate'] }),
    duplicateOf: integer('duplicate_of'),
    /** A report's verdict. */
    verdict: text('verdict', { enum: ['pass', 'fail'] }),
    /** `agent`: written with a token or the MCP sign-in; `page`: from the Hub's own page. */
    via: text('via', { enum: ['agent', 'page'] }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('drafts_person_issue_idx').on(t.login, t.issueNumber)],
);

/**
 * The Showcase's entries (#146, docs/showcase.md): what a release brings, in
 * words a user reads, written in the Hub by a community manager or a
 * planner. One entry tells of one or more merged PRs (showcaseEntryPrs) and
 * shows under the release of its newest. `held`: kept from the readers until
 * that release is out (a security fix). Logins in lower case.
 */
export const showcaseEntries = pgTable('showcase_entries', {
  id: serial('id').primaryKey(),
  /** The release notes' section (src/widgets/showcase.ts KINDS). */
  kind: text('kind', { enum: ['breaking', 'new', 'fixed', 'performance', 'other'] }).notNull(),
  title: text('title').notNull(),
  blurb: text('blurb').notNull().default(''),
  held: boolean('held').notNull().default(false),
  createdBy: text('created_by').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/** The PRs an entry tells of: a PR is in one entry at most. */
export const showcaseEntryPrs = pgTable(
  'showcase_entry_prs',
  {
    prNumber: integer('pr_number').primaryKey(),
    entryId: integer('entry_id')
      .notNull()
      .references(() => showcaseEntries.id, { onDelete: 'cascade' }),
  },
  (t) => [index('showcase_entry_prs_entry_idx').on(t.entryId)],
);

/**
 * A merged PR the Showcase leaves out (`hidden`) or keeps though its type is
 * internal (`shown`: a `chore` a user notices). With no mark, its title's
 * type decides (src/widgets/showcase.ts). Logins in lower case.
 */
export const showcasePrMarks = pgTable('showcase_pr_marks', {
  prNumber: integer('pr_number').primaryKey(),
  mark: text('mark', { enum: ['hidden', 'shown'] }).notNull(),
  by: text('by').notNull(),
  at: ts('at').notNull().defaultNow(),
});

/**
 * A short title and blurb drafted for a merged PR's auto entry
 * (src/showcase/drafter.ts): the editors' to accept, never shown to the
 * readers as it is. `inputHash`: what it was drafted from (the PR's title,
 * description and issues, the model, the prompt): a change drafts it again.
 * `failed`: refused or unusable, tried again after a while, `attempts` times
 * at most for one input.
 */
export const showcaseDrafts = pgTable('showcase_drafts', {
  prNumber: integer('pr_number').primaryKey(),
  inputHash: text('input_hash').notNull(),
  state: text('state', { enum: ['drafted', 'failed'] }).notNull(),
  title: text('title').notNull().default(''),
  blurb: text('blurb').notNull().default(''),
  model: text('model').notNull(),
  error: text('error'),
  attempts: integer('attempts').notNull().default(0),
  /** The hint an editor redrafted it with, and who (lower case); null for the timer's. */
  hint: text('hint'),
  by: text('by'),
  at: ts('at').notNull().defaultNow(),
});

/**
 * A release's plan (src/showcase/plan.ts), by its tag ('' for the next
 * release): the model's suggestion an editor asked for, and the plan an
 * editor accepted, whose headline, highlights and order everyone sees.
 * Logins in lower case.
 */
export const showcaseReleasePlans = pgTable('showcase_release_plans', {
  release: text('release').primaryKey(),
  suggestion: jsonb('suggestion').$type<ReleasePlan>(),
  suggestedBy: text('suggested_by'),
  suggestedAt: ts('suggested_at'),
  accepted: jsonb('accepted').$type<Pick<ReleasePlan, 'headline' | 'highlights' | 'order'>>(),
  acceptedBy: text('accepted_by'),
  acceptedAt: ts('accepted_at'),
});

/**
 * The Showcase's roadmap (#146, docs/showcase.md): open issues a community
 * manager or a planner picked, in words a user reads. An item leaves the
 * roadmap once a PR naming its issue merges: that PR's entry takes its
 * words. Logins in lower case.
 */
export const showcaseRoadmap = pgTable('showcase_roadmap', {
  issueNumber: integer('issue_number').primaryKey(),
  /** The release notes' section it will be in (src/widgets/showcase.ts KINDS). */
  kind: text('kind', { enum: ['breaking', 'new', 'fixed', 'performance', 'other'] }).notNull(),
  title: text('title').notNull(),
  blurb: text('blurb').notNull().default(''),
  addedBy: text('added_by').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/**
 * In the works on the Showcase (docs/showcase.md, "In the works"): an open
 * PR an editor picked, in words a user reads. Once it merges, its entry in
 * the next release takes these words; closed unmerged, the editors see it
 * dropped. One row per PR.
 */
export const showcaseInTheWorks = pgTable('showcase_in_the_works', {
  prNumber: integer('pr_number').primaryKey(),
  /** The release notes' section it will be in (src/widgets/showcase.ts KINDS). */
  kind: text('kind', { enum: ['breaking', 'new', 'fixed', 'performance', 'other'] }).notNull(),
  title: text('title').notNull(),
  blurb: text('blurb').notNull().default(''),
  addedBy: text('added_by').notNull(),
  addedAt: ts('added_at').notNull().defaultNow(),
  updatedBy: text('updated_by').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

/**
 * A planner's highlight on the Showcase (docs/showcase.md, "Manually
 * Highlighted"): an entry of the next release, or an item on the
 * roadmap, the community managers are asked to write about. Kept by one
 * number: one of the entry's PRs, or the roadmap issue (issues and PRs share
 * their numbers), so a fold or a rewrite keeps it, and a roadmap item takes
 * it along to the entry it ships as. Shown until its release is out.
 * `written_by`/`written_at`: a community manager (or a planner) marked it
 * written, so it leaves their To do; a new note asks again and clears it.
 */
export const showcaseHighlights = pgTable('showcase_highlights', {
  number: integer('number').primaryKey(),
  note: text('note').notNull().default(''),
  setBy: text('set_by').notNull(),
  setAt: ts('set_at').notNull().defaultNow(),
  writtenBy: text('written_by'),
  writtenAt: ts('written_at'),
});

/**
 * The Claude API's tokens the Showcase used (docs/showcase.md, "Usage and
 * cost"), summed by day (UTC), kind and model: what Settings shows the
 * owners and the editors. The kinds: the timer's drafts, an editor's
 * redrafts, release plans, and the backfill's batches (half price).
 */
export const showcaseUsage = pgTable(
  'showcase_usage',
  {
    day: text('day').notNull(),
    kind: text('kind', { enum: ['draft', 'redraft', 'plan', 'backfill', 'steps'] }).notNull(),
    model: text('model').notNull(),
    calls: integer('calls').notNull().default(0),
    inputTokens: bigint('input_tokens', { mode: 'number' }).notNull().default(0),
    outputTokens: bigint('output_tokens', { mode: 'number' }).notNull().default(0),
    cacheReadTokens: bigint('cache_read_tokens', { mode: 'number' }).notNull().default(0),
    cacheWriteTokens: bigint('cache_write_tokens', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.kind, t.model] })],
);

/**
 * The backfills an owner started (docs/showcase.md, "Older releases"): one
 * Batch API batch each, drafting the auto entries of the releases older
 * than the timer's. One runs at a time; the drafter's timer reads its
 * results once it has ended.
 */
export const showcaseBackfills = pgTable(
  'showcase_backfills',
  {
    id: serial('id').primaryKey(),
    batchId: text('batch_id').notNull(),
    state: text('state', { enum: ['running', 'ended', 'failed'] }).notNull(),
    /**
     * The PRs sent, the drafts kept, and those the batch answered with none
     * (refused, unusable, errored, expired); the rest were dropped, written
     * or drafted otherwise since it was sent.
     */
    prs: integer('prs').notNull(),
    drafted: integer('drafted').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    error: text('error'),
    /** The owner who started it, lower case. */
    by: text('by').notNull(),
    startedAt: ts('started_at').notNull().defaultNow(),
    endedAt: ts('ended_at'),
  },
  (t) => [uniqueIndex('showcase_backfills_one_running').on(t.state).where(sql`state = 'running'`)],
);
