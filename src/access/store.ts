// The access rules (./access.ts) in the database, with a line in the Access
// window's history for every change.

import { asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { accessLog, accessRules } from '../db/schema.js';
import { iso } from '../state/pr-state-store.js';
import { type AccessRules, LEVEL_WORDS, LEVELS, type Level, type Rule, type Scope } from './access.js';

const ROLE = 'role:';
const MAX_LABELS = 30;
const MAX_LABEL = 50;

/** Whose rule: a role's, or a person's (their login, any case). */
export type RuleOwner = { role: string } | { login: string };

const scopeOf = (o: RuleOwner) => ('role' in o ? `${ROLE}${o.role}` : o.login.toLowerCase());

const isLevel = (v: unknown): v is Level => (LEVELS as readonly unknown[]).includes(v);

function cleanScope(raw: unknown, what: string): Scope | string {
  const s = raw as { level?: unknown; labels?: unknown } | null;
  if (!s || typeof s !== 'object') return `${what}: {level, labels}`;
  if (!isLevel(s.level)) return `${what}: the level is all, mine or none`;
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
  // With everything shown, a label adds nothing.
  return { level: s.level, labels: s.level === 'all' ? [] : labels };
}

/** A rule as sent by the page, checked and tidied; a string says what is wrong. */
export function cleanRule(raw: unknown): Rule | string {
  const r = raw as { prs?: unknown; issues?: unknown; qa?: unknown } | null;
  if (!r || typeof r !== 'object') return 'a rule is {prs, issues, qa}';
  const prs = cleanScope(r.prs, 'PRs');
  if (typeof prs === 'string') return prs;
  const issues = cleanScope(r.issues, 'issues');
  if (typeof issues === 'string') return issues;
  if (!isLevel(r.qa)) return 'QA: the level is all, mine or none';
  return { prs, issues, qa: r.qa };
}

const levelText = (l: Level) => LEVEL_WORDS[l];
const scopeText = (s: Scope) => `${levelText(s.level)}${s.labels.length ? ` + ${s.labels.join(', ')}` : ''}`;

/** "PRs all, issues none + mac, QA their own": the history's words for a rule. */
export function describeRule(r: Rule): string {
  return `PRs ${scopeText(r.prs)}, issues ${scopeText(r.issues)}, QA ${levelText(r.qa)}`;
}

export async function loadAccessRules(db: Db): Promise<AccessRules> {
  const rules: AccessRules = { roles: {}, people: {} };
  // In order: the rules' key (src/widgets/service.ts) changes only when they do.
  for (const row of await db.select().from(accessRules).orderBy(asc(accessRules.scope))) {
    if (row.scope.startsWith(ROLE)) rules.roles[row.scope.slice(ROLE.length)] = row.rule;
    else rules.people[row.scope] = row.rule;
  }
  return rules;
}

/** Sets (or, with null, removes) a role's or a person's rule; false when there was none to remove. */
export async function setAccessRule(db: Db, owner: RuleOwner, rule: Rule | null, by: string): Promise<boolean> {
  const scope = scopeOf(owner);
  const whose =
    'role' in owner ? `the ${owner.role} role's` : by.toLowerCase() === scope ? 'their own' : `${owner.login}'s`;
  return db.transaction(async (tx) => {
    if (!rule) {
      const gone = await tx.delete(accessRules).where(eq(accessRules.scope, scope)).returning();
      if (!gone.length) return false;
      const after = 'role' in owner ? 'its members see only their own' : 'they follow their roles';
      await tx.insert(accessLog).values({ by, text: `removed ${whose} rule: ${after}` });
      return true;
    }
    const at = new Date().toISOString();
    await tx
      .insert(accessRules)
      .values({ scope, rule, setBy: by, setAt: at })
      .onConflictDoUpdate({ target: accessRules.scope, set: { rule, setBy: by, setAt: at } });
    await tx.insert(accessLog).values({ by, text: `set ${whose} rule: ${describeRule(rule)}` });
    return true;
  });
}

export async function recentAccessLog(db: Db, limit = 30) {
  const rows = await db.select().from(accessLog).orderBy(desc(accessLog.at), desc(accessLog.id)).limit(limit);
  return rows.map((r) => ({ at: iso(r.at), by: r.by, text: r.text }));
}
