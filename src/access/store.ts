// The access rules (./access.ts) in the database: each role's rule and each
// person's exceptions, with a line in the Team page's history for every
// change.

import { asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, accessRules } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import {
  type AccessRules,
  type Exceptions,
  LEVEL_WORDS,
  LEVELS,
  type Level,
  noExceptions,
  QA_LEVELS,
  type QaLevel,
  type Rule,
  type Scope,
  type ScopeException,
} from './access.js';

const ROLE = 'role:';
const MAX_LABELS = 30;
const MAX_LABEL = 50;

/** Whose rule: a role's, or a person's (their login, any case). */
export type RuleOwner = { role: string } | { login: string };

const scopeOf = (o: RuleOwner) => ('role' in o ? `${ROLE}${o.role}` : o.login.toLowerCase());

const isLevel = (v: unknown): v is Level => (LEVELS as readonly unknown[]).includes(v);
const isQaLevel = (v: unknown): v is QaLevel => (QA_LEVELS as readonly unknown[]).includes(v);
const LEVEL_LIST = LEVELS.join(', ');

function cleanLabels(s: { labels?: unknown }, what: string): string[] | string {
  const labels: string[] = [];
  if (s.labels !== undefined) {
    if (!Array.isArray(s.labels)) return `${what}: the labels are a list`;
    for (const l of s.labels) {
      if (typeof l !== 'string' || !l.trim() || l.trim().length > MAX_LABEL)
        return `${what}: a label is a name of at most ${MAX_LABEL} characters`;
      const name = l.trim();
      if (!labels.some((x) => x.toLowerCase() === name.toLowerCase())) labels.push(name);
    }
  }
  if (labels.length > MAX_LABELS) return `${what}: at most ${MAX_LABELS} labels`;
  return labels;
}

function cleanScope(raw: unknown, what: string): Scope | string {
  const s = raw as { level?: unknown; labels?: unknown } | null;
  if (!s || typeof s !== 'object') return `${what}: {level, labels}`;
  if (!isLevel(s.level)) return `${what}: the level is one of ${LEVEL_LIST}`;
  const labels = cleanLabels(s, what);
  if (typeof labels === 'string') return labels;
  // With everything shown, a label adds nothing.
  return { level: s.level, labels: s.level === 'all' ? [] : labels };
}

/** An exception's level: none (null or left out) keeps their roles'. */
function cleanScopeException(raw: unknown, what: string): ScopeException | string {
  if (raw === undefined || raw === null) return { labels: [] };
  const s = raw as { level?: unknown; labels?: unknown };
  if (typeof s !== 'object') return `${what}: {level, labels}`;
  if (s.level !== undefined && s.level !== null && !isLevel(s.level))
    return `${what}: the level is one of ${LEVEL_LIST}, or null for their roles'`;
  const labels = cleanLabels(s, what);
  if (typeof labels === 'string') return labels;
  const level = (s.level ?? undefined) as Level | undefined;
  return level ? { level, labels: level === 'all' ? [] : labels } : { labels };
}

/** A person's exceptions as sent by the page, checked and tidied; a string says what is wrong. */
export function cleanExceptions(raw: unknown): Exceptions | string {
  const r = raw as { prs?: unknown; issues?: unknown; qa?: unknown } | null;
  if (!r || typeof r !== 'object') return 'exceptions are {prs, issues, qa}';
  const prs = cleanScopeException(r.prs, 'PRs');
  if (typeof prs === 'string') return prs;
  const issues = cleanScopeException(r.issues, 'issues');
  if (typeof issues === 'string') return issues;
  if (r.qa !== undefined && r.qa !== null && !isQaLevel(r.qa))
    return "QA: the level is all, mine, none, or null for their roles'";
  return { prs, issues, ...(r.qa ? { qa: r.qa } : {}) };
}

/** A rule as sent by the page, checked and tidied; a string says what is wrong. */
export function cleanRule(raw: unknown): Rule | string {
  const r = raw as { prs?: unknown; issues?: unknown; qa?: unknown } | null;
  if (!r || typeof r !== 'object') return 'a rule is {prs, issues, qa}';
  const prs = cleanScope(r.prs, 'PRs');
  if (typeof prs === 'string') return prs;
  const issues = cleanScope(r.issues, 'issues');
  if (typeof issues === 'string') return issues;
  if (!isQaLevel(r.qa)) return 'QA: the level is all, mine or none';
  return { prs, issues, qa: r.qa };
}

const levelText = (l: Level) => LEVEL_WORDS[l];
const scopeText = (s: Scope) => `${levelText(s.level)}${s.labels.length ? ` + ${s.labels.join(', ')}` : ''}`;

/** "PRs all, issues none + mac, QA their own": the history's words for a rule. */
export function describeRule(r: Rule): string {
  return `PRs ${scopeText(r.prs)}, issues ${scopeText(r.issues)}, QA ${levelText(r.qa)}`;
}

/** "PRs all, issues + mac": the history's words for exceptions, only what they change. */
export function describeExceptions(ex: Exceptions): string {
  const scope = (name: string, s: ScopeException | undefined) => {
    const labels = s?.labels ?? [];
    if (!s?.level && !labels.length) return null;
    return `${name} ${[s?.level ? levelText(s.level) : '', labels.length ? `+ ${labels.join(', ')}` : ''].filter(Boolean).join(' ')}`;
  };
  return [scope('PRs', ex.prs), scope('issues', ex.issues), ex.qa ? `QA ${levelText(ex.qa)}` : null]
    .filter(Boolean)
    .join(', ');
}

export async function loadAccessRules(db: Db): Promise<AccessRules> {
  const rules: AccessRules = { roles: {}, people: {} };
  // In order: the rules' key (src/widgets/service.ts) changes only when they do.
  for (const row of await db.select().from(accessRules).orderBy(asc(accessRules.scope))) {
    if (row.scope.startsWith(ROLE)) rules.roles[row.scope.slice(ROLE.length)] = row.rule as Rule;
    else rules.people[row.scope] = row.rule as Exceptions;
  }
  return rules;
}

/**
 * Sets (or, with null, removes) a role's rule or a person's exceptions;
 * false when there was none to remove. Exceptions that change nothing
 * remove theirs (true, with none to remove).
 */
export async function setAccessRule(db: Db, owner: { role: string }, rule: Rule | null, by: string): Promise<boolean>;
export async function setAccessRule(
  db: Db,
  owner: { login: string },
  rule: Exceptions | null,
  by: string,
): Promise<boolean>;
export async function setAccessRule(
  db: Db,
  owner: RuleOwner,
  given: Rule | Exceptions | null,
  by: string,
): Promise<boolean> {
  const scope = scopeOf(owner);
  const role = 'role' in owner;
  const rule = !role && given && noExceptions(given as Exceptions) ? null : given;
  const whose = role
    ? `the ${owner.role} role's rule`
    : `${by.toLowerCase() === scope ? 'their own' : `${owner.login}'s`} exceptions`;
  return db.transaction(async (tx) => {
    if (!rule) {
      const gone = await tx.delete(accessRules).where(eq(accessRules.scope, scope)).returning();
      // Exceptions that change nothing, for someone with none: done, nothing to say.
      if (!gone.length) return given !== null;
      const after = role ? 'its members see only their own' : 'they follow their roles';
      await tx.insert(accessLog).values({ by, text: `removed ${whose}: ${after}` });
      return true;
    }
    const at = new Date().toISOString();
    await tx
      .insert(accessRules)
      .values({ scope, rule, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: accessRules.scope, set: { rule, setBy: by, setAt: at } });
    const words = role ? describeRule(rule as Rule) : describeExceptions(rule as Exceptions);
    await tx.insert(accessLog).values({ by, text: `set ${whose}: ${words}` });
    return true;
  });
}

export async function recentAccessLog(db: Db, limit = 30) {
  const rows = await db.select().from(accessLog).orderBy(desc(accessLog.at), desc(accessLog.id)).limit(limit);
  return rows.map((r) => ({ at: iso(r.at), by: r.by, text: r.text }));
}
