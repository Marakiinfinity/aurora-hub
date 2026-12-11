// Configuration: hub.config.yaml (team settings, mounted into the container)
// plus environment variables. Secrets come from VAR or VAR_FILE (a Docker
// secret or a file on the host), never from the YAML or the repo.

import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

/** The Aurora Viewer's area labels (its AGENTS.md, section 9): what an idea picks from by default. */
/** Files nearly every task edits: sharing one is no collision (src/widgets/collisions.ts). */
export const COLLISION_IGNORE = ['TASKS.md', 'CHANGELOG.md'];

export const IDEA_AREAS = [
  'render',
  'avatar',
  'world',
  'network',
  'audio-voice',
  'ui',
  'chat',
  'nameplate',
  'contact-group',
  'inventory',
  'build-tools',
  'tooling',
  'macos',
] as const;

const NotificationRule = z.enum([
  'verdict-warn-fail',
  'main-ci-red',
  'main-ci-recovered',
  'queue-unmergeable',
  'release-published',
  'fork-run-awaiting-approval',
]);

export type NotificationRule = z.infer<typeof NotificationRule>;

/**
 * One of the fixed roles (src/access/access.ts `ROLES`); any other name, from
 * before they were fixed, is added as `contributor` (src/auth/sign-in-teams.ts).
 */
const Role = z.string().regex(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, 'a role is lower-case words joined by dashes');

/**
 * Who may sign in: the members of the teams of `org` the planners list on
 * the Team page. `teams` here are added to that list at the first start
 * that sees each of them (src/auth/sign-in-teams.ts), then edited there like
 * any other. The older `team:` form (one team) is its members as `dev`.
 */
const SignIn = z.union([
  // Strict: `team` and `teams` together is a mistake, not one of them ignored.
  z
    .object({
      org: z.string(),
      teams: z.array(z.object({ team: z.string(), role: Role })).default([]),
    })
    .strict(),
  z
    .object({ org: z.string(), team: z.string() })
    .strict()
    .transform(({ org, team }) => ({
      org,
      teams: [{ team, role: 'dev' }],
    })),
]);

const FileConfigShape = z.object({
  repo: z.object({ owner: z.string(), name: z.string() }),
  signIn: SignIn,
  /** Logins to ignore besides any author of type Bot or ending in [bot]. */
  bots: z.array(z.string()).default([]),
  hiddenLabels: z.array(z.string()).default(['on-hold', 'waiting-for-slot']),
  /**
   * Planners nobody can take off in the Hub: always let in, with the
   * planner role, whatever the teams (src/auth/roster.ts). The way in when
   * the Team page has locked everyone out.
   */
  owners: z.array(z.string()).default([]),
  /** The older name of `owners`, read as owners too. */
  planners: z.array(z.string()).optional(),
  project: z.object({ name: z.string() }).default({ name: 'Aurora Team Planning' }),
  staleDays: z.number().int().positive().default(7),
  /** Days after its last commit before a task with commits and no PR asks "Open a PR?" (a person's work). */
  openPrDays: z.number().int().positive().default(3),
  /**
   * Collisions (docs/reporter.md): `ignore`, files nearly every task edits,
   * which collide with nothing: a name alone (`TASKS.md`) is that file
   * anywhere, a path (`docs/index.md`) that one file.
   */
  collisions: z
    .object({
      ignore: z
        .array(
          z
            .string()
            .regex(
              /^(?!\.?\/)[^/].*[^/]$|^[^/]$/,
              'a file name or a repository path, with no leading ./ or / and no trailing /',
            ),
        )
        .default([...COLLISION_IGNORE]),
    })
    .default({ ignore: [...COLLISION_IGNORE] }),
  calendar: z.object({ includeNightlies: z.boolean().default(false) }).default({ includeNightlies: false }),
  notifications: z
    .object({ rules: z.array(NotificationRule).default(NotificationRule.options) })
    .default({ rules: NotificationRule.options }),
  /**
   * The team's feature ideas (docs/ideas.md), and the issue an approved one
   * gets, as the repository's own issue rules want it: `areas`, the area
   * labels an idea picks from (at least one; the Hub never creates a
   * label), and `issueType`, the organisation's issue type it is given.
   */
  ideas: z
    .object({
      areas: z
        .array(z.string().min(1))
        .min(1)
        .default([...IDEA_AREAS]),
      issueType: z.string().min(1).nullable().default('Feature'),
    })
    .default({ areas: [...IDEA_AREAS], issueType: 'Feature' }),
  /**
   * The writes to GitHub (docs/writes.md), each kind off until the App's
   * permission for it is accepted. `claims`: a claim assigns its claimer,
   * and a claim quiet for 14 days is released (Issues: Read and write).
   * `status`: a claim moves its issue's board Status to In progress, and
   * letting it go back to Todo (Projects: Read and write). `ideas`: an
   * approved feature idea gets its issue opened (docs/ideas.md; Issues).
   */
  writes: z
    .object({
      claims: z.boolean().default(false),
      status: z.boolean().default(false),
      ideas: z.boolean().default(false),
      issues: z.boolean().default(false),
    })
    .default({ claims: false, status: false, ideas: false, issues: false }),
});

/** `planners`, the older name, joins `owners`: they were the planners, and keep their way in. */
export const FileConfig = FileConfigShape.transform(({ planners, ...c }) => {
  const owners = [...c.owners];
  for (const p of planners ?? []) if (!owners.some((o) => o.toLowerCase() === p.toLowerCase())) owners.push(p);
  return { ...c, owners };
});
export type FileConfig = z.infer<typeof FileConfig>;

export interface Config extends FileConfig {
  port: number;
  publicUrl: string;
  databaseUrl: string;
  redisUrl: string;
  github: {
    appId: string | null;
    privateKey: string | null;
    webhookSecret: string;
    /** A read-only personal access token: used only when the App isn't configured. */
    token: string | null;
    clientId: string | null;
    clientSecret: string | null;
  };
  sessionSecret: string | null;
  /** Encrypts the GitHub authorizations people let the Hub keep, to comment as them (src/auth/user-grants.ts). */
  userTokenKey: string | null;
  calendarToken: string | null;
  /** The Claude API key the Showcase's drafts are written with (src/showcase/drafter.ts); none: no drafts. */
  anthropicApiKey: string | null;
  /** Discord (or Slack-compatible) incoming webhook URLs. */
  notifyWebhookUrls: string[];
}

type Env = Record<string, string | undefined>;

/** VAR, or the contents of the file named by VAR_FILE. */
export function secret(env: Env, name: string): string | null {
  if (env[name]) return env[name] as string;
  const file = env[`${name}_FILE`];
  if (file) return readFileSync(file, 'utf8').trim();
  return null;
}

function required(env: Env, name: string): string {
  const v = secret(env, name);
  if (!v) throw new Error(`missing ${name} (or ${name}_FILE)`);
  return v;
}

export function loadConfig(env: Env = process.env): Config {
  const path = env.HUB_CONFIG ?? 'hub.config.yaml';
  let raw: unknown;
  try {
    raw = parse(readFileSync(path, 'utf8'));
  } catch (e) {
    throw new Error(`reading ${path}: ${(e as Error).message}`);
  }
  const file = FileConfig.parse(raw);
  return {
    ...file,
    port: Number(env.PORT ?? 8080),
    publicUrl: (env.PUBLIC_URL ?? 'http://localhost:8080').replace(/\/$/, ''),
    databaseUrl: required(env, 'DATABASE_URL'),
    redisUrl: env.REDIS_URL ?? 'redis://redis:6379',
    github: {
      appId: env.GITHUB_APP_ID ?? null,
      privateKey: secret(env, 'GITHUB_APP_PRIVATE_KEY'),
      webhookSecret: required(env, 'GITHUB_WEBHOOK_SECRET'),
      token: secret(env, 'GITHUB_TOKEN') || null,
      clientId: env.GITHUB_CLIENT_ID ?? null,
      clientSecret: secret(env, 'GITHUB_CLIENT_SECRET'),
    },
    sessionSecret: secret(env, 'SESSION_SECRET'),
    userTokenKey: secret(env, 'USER_TOKEN_KEY'),
    calendarToken: secret(env, 'CALENDAR_TOKEN'),
    anthropicApiKey: secret(env, 'ANTHROPIC_API_KEY') || null,
    notifyWebhookUrls: (secret(env, 'NOTIFY_WEBHOOK_URLS') ?? '').split(/[\s,]+/).filter(Boolean),
  };
}

/** How the Hub reads GitHub: the App when it is configured, else a token, else not at all. */
export function githubAccess(config: Pick<Config, 'github'>): 'app' | 'token' | 'none' {
  if (config.github.appId && config.github.privateKey) return 'app';
  if (config.github.token) return 'token';
  return 'none';
}

/** Bots are excluded everywhere: type Bot, a [bot] login, or a configured login. */
export function isBot(config: Pick<FileConfig, 'bots'>, login: string | null | undefined, type?: string | null) {
  if (type === 'Bot') return true;
  if (!login) return false;
  const l = login.toLowerCase();
  return l.endsWith('[bot]') || config.bots.some((b) => b.toLowerCase() === l);
}
