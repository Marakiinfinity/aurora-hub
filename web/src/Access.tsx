// Access: who sees what (src/access/). For the planners only (the planner
// role), who see everything: the sign-in teams (each giving one of the fixed
// roles), the people they let sign in by their login (with a role too), the
// access table (each role's rule, edited in place), each person's
// exceptions to their roles' rule, and the history. A rule gives PRs,
// issues and QA work a level each (all, their own, none); PRs and issues can
// also list labels shown whatever the level. A page (`/plan/access`), from
// the foot of the sidebar and the Control room.

import { IconPencilFilled, IconPlus, IconTrashFilled, IconX } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { GITHUB_LOGIN, LEVEL_WORDS, LOGIN_ROLE, type Role, widest } from '../../src/access/access';
import { api, put } from './Priorities';
import { Since } from './time';
import { setPageTitle } from './title';
import type {
  AccessAnswer,
  AccessLogin,
  AccessPerson,
  AccessRole,
  AccessTeam,
  Exceptions,
  Level,
  OrgTeam,
  Rule,
  Scope,
  ScopeException,
} from './types';

/** The Access page's address (a window before the Control room's steering pages). */
export const ACCESS_PATH = '/plan/access';

const teamPath = (team: string) => `/api/access/teams/${encodeURIComponent(team)}`;
const loginPath = (login: string) => `/api/access/logins/${encodeURIComponent(login)}`;

/** The level's words, as the history has them, starting with a capital in the menus. */
const LEVEL_NAMES = Object.fromEntries(
  (Object.entries(LEVEL_WORDS) as [Level, string][]).map(([l, w]) => [l, w[0]?.toUpperCase() + w.slice(1)]),
) as Record<Level, string>;
const KINDS = [
  { key: 'prs', name: 'PRs', mine: 'the PRs they wrote, are reviewing or reviewed lately' },
  { key: 'issues', name: 'Issues', mine: 'the issues assigned to them' },
] as const;

/** A person's exceptions in a line: "PRs all · Issues + mac". */
function ExceptionTags({ ex }: { ex: Exceptions }) {
  const scope = (name: string, s: ScopeException | undefined) =>
    s?.level || s?.labels.length ? (
      <span className="tag tone-amber">
        {name}
        {s.level ? ` ${LEVEL_WORDS[s.level]}` : ''}
        {s.labels.length ? ` + ${s.labels.join(', ')}` : ''}
      </span>
    ) : null;
  return (
    <span className="rule-tags">
      {scope('PRs', ex.prs)}
      {scope('Issues', ex.issues)}
      {ex.qa ? <span className="tag tone-amber">QA {LEVEL_WORDS[ex.qa]}</span> : null}
    </span>
  );
}

/** The role names as the page writes them. */
const ROLE_TITLES: Record<Role, string> = {
  planner: 'Planner',
  maintainer: 'Maintainer',
  dev: 'Dev',
  qa: 'QA',
  contributor: 'Contributor',
};

/** The Access page, for the planners (the server refuses anyone else). */
export function AccessPage() {
  useEffect(() => {
    setPageTitle('Access');
    return () => setPageTitle(null);
  }, []);
  return (
    <main className="page steering">
      <section className="steering-body" aria-label="Access">
        <Body />
      </section>
    </main>
  );
}

/** What is being edited: a role's or a person's rule, a team's or a listed login's role, or a new team or login. */
type Editing =
  | { role: string }
  | { login: string }
  | { team: string }
  | { adding: true }
  | { listed: string }
  | { listing: true }
  | null;

function Body() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['access'],
    queryFn: () => api<AccessAnswer>('/api/access'),
    // Refused (not a planner): no point asking again.
    retry: (n, e) => n < 2 && !/planner|^4\d\d$/.test((e as Error).message),
  });
  const [editing, setEditing] = useState<Editing>(null);
  const [failed, setFailed] = useState<Error | null>(null);
  const done = () => {
    setEditing(null);
    void qc.invalidateQueries({ queryKey: ['access'] });
    // The page's own views follow the new rules.
    void qc.invalidateQueries({ queryKey: ['me'] });
  };
  const save = useMutation({
    mutationFn: ({ path, rule }: { path: string; rule: Rule | null }) => put(path, { rule }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError: (e: Error) => setFailed(e),
  });
  const saveExceptions = useMutation({
    mutationFn: ({ login, exceptions }: { login: string; exceptions: Exceptions | null }) =>
      put(`/api/access/people/${encodeURIComponent(login)}`, { exceptions }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError: (e: Error) => setFailed(e),
  });
  const saveTeam = useMutation({
    mutationFn: ({ team, role }: { team: string; role: string | null }) =>
      role === null ? api<null>(teamPath(team), { method: 'DELETE' }) : put(teamPath(team), { role }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError: (e: Error) => setFailed(e),
  });
  const saveLogin = useMutation({
    mutationFn: ({ login, role }: { login: string; role: string | null }) =>
      role === null ? api<null>(loginPath(login), { method: 'DELETE' }) : put(loginPath(login), { role }),
    onMutate: () => setFailed(null),
    onSuccess: done,
    onError: (e: Error) => setFailed(e),
  });
  if (error) return <p className="empty">{(error as Error).message}</p>;
  if (!data) return <p className="empty">Loading…</p>;

  const rolePath = (role: string) => `/api/access/roles/${encodeURIComponent(role)}`;
  const roleNames = data.roleNames;
  const isEditing = (e: Editing) => JSON.stringify(e) === JSON.stringify(editing);
  const editor = (start: Rule, path: string) => (
    <RuleEditor
      start={start}
      known={data.labels}
      saving={save.isPending}
      onCancel={() => setEditing(null)}
      onSave={(rule) => save.mutate({ path, rule })}
    />
  );

  return (
    <div className="setting access">
      <p className="hint">
        Who sees what in the Hub: the server leaves out of every view, page and search what someone's rule doesn't show.
        A rule gives <b>PRs</b>, <b>issues</b> and <b>QA</b> work a level each: <b>all</b>, <b>their own</b> (the PRs
        they wrote, are reviewing or reviewed lately, the issues assigned to them, the QA issues the board's QA field
        gives them) or <b>none</b>. PRs and issues can also list labels, shown whatever the level. Each person follows
        the rule of their roles (the widest, with several), with their exceptions if they have some. Planners see
        everything.
      </p>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <h3>Sign-in teams</h3>
      <p className="hint">
        The members of these GitHub teams may sign in, with the team's role (Planner makes them planners). A change
        reaches those signed in at their next membership check: within a minute, while GitHub answers. The owners in
        hub.config.yaml are planners whatever the teams.
      </p>
      <ul className="rules">
        {data.teams.map((t) => (
          <li key={t.team}>
            <div className="rule-row">
              <span className="rule-who">
                <b>{t.name}</b>
                <span className="muted">
                  {' '}
                  · added by {t.addedBy}, <Since at={t.addedAt} />
                </span>
              </span>
              <span className="tag tone-violet">{ROLE_TITLES[t.role as Role] ?? t.role}</span>
              <button
                type="button"
                className="icon-button"
                title="Change the team's role"
                aria-label={`Change the ${t.name} team's role`}
                onClick={() => setEditing({ team: t.team })}
              >
                <IconPencilFilled size={16} />
              </button>
              <button
                type="button"
                className="icon-button"
                title="Remove the team"
                aria-label={`Remove the ${t.name} team`}
                onClick={() => {
                  if (
                    confirm(
                      `Remove the sign-in team ${t.name}? Its members on no other sign-in team or login are signed out, planners too: only the owners in hub.config.yaml stay in.`,
                    )
                  )
                    saveTeam.mutate({ team: t.team, role: null });
                }}
              >
                <IconTrashFilled size={16} />
              </button>
            </div>
            {isEditing({ team: t.team }) ? (
              <TeamEditor
                start={t}
                roles={roleNames}
                saving={saveTeam.isPending}
                onCancel={() => setEditing(null)}
                onSave={(role) => saveTeam.mutate({ team: t.team, role })}
              />
            ) : null}
          </li>
        ))}
      </ul>
      {data.canAddTeams ? (
        isEditing({ adding: true }) ? (
          <TeamEditor
            listed={data.teams}
            roles={roleNames}
            saving={saveTeam.isPending}
            onCancel={() => setEditing(null)}
            onSave={(role, team) => saveTeam.mutate({ team, role })}
          />
        ) : (
          <button type="button" className="button" onClick={() => setEditing({ adding: true })}>
            <IconPlus size={16} />
            Add a team
          </button>
        )
      ) : (
        <p className="muted">Adding a team needs the Hub's GitHub access.</p>
      )}

      <h3>Sign-in logins</h3>
      <p className="hint">
        People outside the teams (contributors outside the organisation, say) who may sign in, with a role. Kept by
        their GitHub account, so whoever takes up a login they give up is not let in. The sign-in page doesn't name
        them. A new role reaches them at their next request; taking them off signs them out at once.
      </p>
      {data.logins.length ? (
        <ul className="rules">
          {data.logins.map((l) => (
            <li key={l.login}>
              <div className="rule-row">
                <span className="rule-who">
                  <b>{l.login}</b>
                  <span className="muted">
                    {' '}
                    · added by {l.addedBy}, <Since at={l.addedAt} />
                  </span>
                </span>
                <span className="tag tone-violet">{ROLE_TITLES[l.role as Role] ?? l.role}</span>
                <button
                  type="button"
                  className="icon-button"
                  title="Change their role"
                  aria-label={`Change ${l.login}'s role`}
                  onClick={() => setEditing({ listed: l.login })}
                >
                  <IconPencilFilled size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  title="Take them off the list"
                  aria-label={`Take ${l.login} off the list`}
                  onClick={() => {
                    if (
                      confirm(
                        `Take ${l.login} off the list? They are signed out at once, their API tokens revoked; a sign-in team that still lets them in lets them sign in again.`,
                      )
                    )
                      saveLogin.mutate({ login: l.login, role: null });
                  }}
                >
                  <IconTrashFilled size={16} />
                </button>
              </div>
              {isEditing({ listed: l.login }) ? (
                <LoginEditor
                  start={l}
                  roles={roleNames}
                  saving={saveLogin.isPending}
                  onCancel={() => setEditing(null)}
                  onSave={(role) => saveLogin.mutate({ login: l.login, role })}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nobody yet.</p>
      )}
      {data.canAddLogins ? (
        isEditing({ listing: true }) ? (
          <LoginEditor
            roles={roleNames}
            saving={saveLogin.isPending}
            onCancel={() => setEditing(null)}
            onSave={(role, login) => saveLogin.mutate({ login, role })}
          />
        ) : (
          <button type="button" className="button" onClick={() => setEditing({ listing: true })}>
            <IconPlus size={16} />
            Add a login
          </button>
        )
      ) : (
        <p className="muted">Adding a login needs the Hub's GitHub access.</p>
      )}

      <h3>Who sees what</h3>
      <p className="hint">
        Each role's level for PRs, issues and QA work: a change applies at once. A role without a rule sees only its
        own. Planners see everything.
      </p>
      <div className="plan-table-wrap">
        <table className="plan-table access-table">
          <thead>
            <tr>
              <th className="plan-cell">Role</th>
              <th className="plan-cell">PRs</th>
              <th className="plan-cell">Issues</th>
              <th className="plan-cell">QA</th>
              <th className="plan-cell">
                <span className="visually-hidden">Labels</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.roles.map((r) => (
              <RoleRow
                key={r.role}
                role={r}
                own={data.ownRule}
                saving={save.isPending}
                onSave={(rule) => save.mutate({ path: rolePath(r.role), rule })}
                onLabels={() => setEditing({ role: r.role })}
              />
            ))}
          </tbody>
        </table>
      </div>
      {data.roles.map((r) =>
        isEditing({ role: r.role }) ? (
          <div key={r.role}>
            <h4>{ROLE_TITLES[r.role]}: labels shown whatever the level</h4>
            {editor(r.rule ?? data.ownRule, rolePath(r.role))}
          </div>
        ) : null,
      )}

      <h3>People</h3>
      <p className="hint">
        Everyone who may sign in (the sign-in teams, the logins and the owners), whether or not they have signed in yet,
        and anyone else with exceptions. An exception gives one person another level than their roles' for PRs, issues
        or QA, or labels they also see.
      </p>
      <ul className="rules">
        {data.people.map((p) => (
          <li key={p.login}>
            <div className="rule-row">
              <span className="rule-who">
                {p.login}
                <span className="muted">
                  {p.roles.length ? ` · ${p.roles.map((r) => ROLE_TITLES[r as Role] ?? r).join(', ')}` : ' · no role'}
                  {p.sources.some((x) => x.kind === 'owner') ? ' · owner' : ''}
                  {p.signedIn ? '' : ' · not signed in yet'}
                </span>
              </span>
              {p.planner ? (
                <span className="tag tone-teal">Planner: sees everything</span>
              ) : p.exceptions ? (
                <ExceptionTags ex={p.exceptions} />
              ) : (
                <span className="muted">Follows their roles</span>
              )}
              {p.planner ? null : (
                <button
                  type="button"
                  className="icon-button"
                  title={p.exceptions ? 'Edit their exceptions' : 'Give them an exception'}
                  aria-label={p.exceptions ? `Edit ${p.login}'s exceptions` : `Give ${p.login} an exception`}
                  onClick={() => setEditing({ login: p.login })}
                >
                  <IconPencilFilled size={16} />
                </button>
              )}
              {p.exceptions ? (
                <button
                  type="button"
                  className="icon-button"
                  title="Remove their exceptions"
                  aria-label={`Remove ${p.login}'s exceptions`}
                  onClick={() => {
                    if (confirm(`Remove ${p.login}'s exceptions? They then follow their roles.`))
                      saveExceptions.mutate({ login: p.login, exceptions: null });
                  }}
                >
                  <IconTrashFilled size={16} />
                </button>
              ) : null}
            </div>
            {isEditing({ login: p.login }) ? (
              <ExceptionsEditor
                person={p}
                roles={data.roles}
                own={data.ownRule}
                known={data.labels}
                saving={saveExceptions.isPending}
                onCancel={() => setEditing(null)}
                onSave={(exceptions) => saveExceptions.mutate({ login: p.login, exceptions })}
              />
            ) : null}
          </li>
        ))}
      </ul>

      <h3>History</h3>
      {data.log.length ? (
        <ul className="history">
          {data.log.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: two identical changes at the same moment are two lines.
            <li key={`${i}-${l.at}`}>
              <b>{l.by}</b> {l.text}, <Since at={l.at} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">No changes yet.</p>
      )}
    </div>
  );
}

/**
 * A team's role, or a new team (`listed`: the sign-in teams already there,
 * left out of the organisation's teams to pick from).
 */
function TeamEditor({
  start,
  listed,
  roles,
  saving,
  onCancel,
  onSave,
}: {
  start?: AccessTeam;
  listed?: AccessTeam[];
  roles: Role[];
  saving: boolean;
  onCancel: () => void;
  onSave: (role: string, team: string) => void;
}) {
  const adding = !start;
  const org = useQuery({
    queryKey: ['org-teams'],
    queryFn: () => api<{ teams: OrgTeam[] }>('/api/access/org-teams'),
    enabled: adding,
  });
  const taken = new Set((listed ?? []).flatMap((t) => [t.team.toLowerCase(), t.name.toLowerCase()]));
  const free = (org.data?.teams ?? []).filter(
    (t) => !taken.has(t.slug.toLowerCase()) && !taken.has(t.name.toLowerCase()),
  );
  const [team, setTeam] = useState(start?.team ?? '');
  const [role, setRole] = useState(start?.role ?? 'dev');
  const valid = !!role && !!team && role !== start?.role;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) onSave(role, team);
  };
  return (
    <form className="rule-editor" onSubmit={submit}>
      {adding ? (
        <div className="rule-kind">
          <span className="rule-kind-name">Team</span>
          {org.error ? (
            <span className="tone-danger">{(org.error as Error).message}</span>
          ) : (
            <select className="field" aria-label="Team" value={team} onChange={(e) => setTeam(e.target.value)}>
              <option value="">{org.data ? (free.length ? 'Pick a team' : 'No other team') : 'Loading…'}</option>
              {free.map((t) => (
                <option key={t.slug} value={t.slug}>
                  {t.name}
                </option>
              ))}
            </select>
          )}
        </div>
      ) : null}
      <RolePicker roles={roles} value={role} onChange={setRole} />
      <div className="editor-actions">
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={saving || !valid}>
          {adding ? 'Add' : 'Save'}
        </button>
      </div>
    </form>
  );
}

/** A listed login's role, or a new login (with the role new logins start with). */
function LoginEditor({
  start,
  roles,
  saving,
  onCancel,
  onSave,
}: {
  start?: AccessLogin;
  roles: Role[];
  saving: boolean;
  onCancel: () => void;
  onSave: (role: string, login: string) => void;
}) {
  const adding = !start;
  const [login, setLogin] = useState(start?.login ?? '');
  const [role, setRole] = useState(start?.role ?? LOGIN_ROLE);
  const valid = !!role && GITHUB_LOGIN.test(login) && role !== start?.role;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (valid) onSave(role, login);
  };
  return (
    <form className="rule-editor" onSubmit={submit}>
      {adding ? (
        <div className="rule-kind">
          <span className="rule-kind-name">Login</span>
          <input
            className="field"
            aria-label="GitHub login"
            placeholder="octocat"
            maxLength={39}
            value={login}
            onChange={(e) => setLogin(e.target.value.trim().replace(/^@/, ''))}
          />
          <span className="muted">their GitHub login, looked up on GitHub</span>
        </div>
      ) : null}
      <RolePicker roles={roles} value={role} onChange={setRole} />
      <div className="editor-actions">
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={saving || !valid}>
          {adding ? 'Add' : 'Save'}
        </button>
      </div>
    </form>
  );
}

/** What each role is for, under the picker. */
const ROLE_HINTS: Record<Role, string> = {
  planner: 'sees everything and steers the Hub: Access, Priorities, the Control room',
  maintainer: 'a dev who also decides after reviews and merges',
  dev: 'writes and reviews the PRs',
  qa: 'tests the fixes: the Test bench is their home',
  contributor: 'takes the issues offered to them',
};

function RolePicker({ roles, value, onChange }: { roles: Role[]; value: string; onChange: (r: Role) => void }) {
  return (
    <div className="rule-kind">
      <span className="rule-kind-name">Role</span>
      <select className="field" aria-label="Role" value={value} onChange={(e) => onChange(e.target.value as Role)}>
        {roles.map((r) => (
          <option key={r} value={r}>
            {ROLE_TITLES[r]}
          </option>
        ))}
      </select>
      <span className="muted">{ROLE_HINTS[value as Role] ?? ''}</span>
    </div>
  );
}

/** A role's row of the access table: each level a menu, saved as it changes. */
function RoleRow({
  role,
  own,
  saving,
  onSave,
  onLabels,
}: {
  role: AccessRole;
  own: Rule;
  saving: boolean;
  onSave: (r: Rule) => void;
  onLabels: () => void;
}) {
  const rule = role.rule ?? own;
  const name = ROLE_TITLES[role.role];
  const given = [...role.teams.map((t) => `team ${t}`), ...role.logins];
  const labels = [...rule.prs.labels.map((l) => `PRs + ${l}`), ...rule.issues.labels.map((l) => `Issues + ${l}`)];
  const scope = (key: 'prs' | 'issues', level: Level): Rule => ({
    ...rule,
    [key]: { level, labels: level === 'all' ? [] : rule[key].labels },
  });
  return (
    <tr>
      <td className="plan-cell plan-who">
        <b>{name}</b>
        <span className="muted">
          {given.length ? ` · ${given.join(', ')}` : role.role === LOGIN_ROLE ? ' · new logins start here' : ''}
        </span>
      </td>
      {role.locked ? (
        <td className="plan-cell" colSpan={4}>
          <span className="muted">Everything, always</span>
        </td>
      ) : (
        <>
          <td className="plan-cell">
            <LevelSelect
              label={`${name}: PRs`}
              value={rule.prs.level}
              disabled={saving}
              onChange={(l) => onSave(scope('prs', l))}
            />
          </td>
          <td className="plan-cell">
            <LevelSelect
              label={`${name}: issues`}
              value={rule.issues.level}
              disabled={saving}
              onChange={(l) => onSave(scope('issues', l))}
            />
          </td>
          <td className="plan-cell">
            <LevelSelect
              label={`${name}: QA`}
              value={rule.qa}
              disabled={saving}
              onChange={(qa) => onSave({ ...rule, qa })}
            />
          </td>
          <td className="plan-cell">
            <span className="rule-tags">
              {labels.map((l) => (
                <span key={l} className="tag tone-violet">
                  {l}
                </span>
              ))}
              {rule.prs.level === 'all' && rule.issues.level === 'all' ? null : (
                <button
                  type="button"
                  className="icon-button"
                  title="Labels shown whatever the level"
                  aria-label={`Edit the ${name} role's labels`}
                  onClick={onLabels}
                >
                  <IconPencilFilled size={16} />
                </button>
              )}
            </span>
          </td>
        </>
      )}
    </tr>
  );
}

/**
 * A person's exceptions: for PRs, issues and QA, their roles' level
 * (shown) or another, and labels they also see.
 */
function ExceptionsEditor({
  person,
  roles,
  own,
  known,
  saving,
  onCancel,
  onSave,
}: {
  person: AccessPerson;
  roles: AccessRole[];
  own: Rule;
  known: string[];
  saving: boolean;
  onCancel: () => void;
  onSave: (ex: Exceptions) => void;
}) {
  const [ex, setEx] = useState<Exceptions>(person.exceptions ?? { prs: { labels: [] }, issues: { labels: [] } });
  // What their roles alone give: the widest, as the server works it out.
  const base = rolesRuleOf(person.roles, roles, own);
  const setScope = (key: 'prs' | 'issues', s: ScopeException) => setEx({ ...ex, [key]: s });
  return (
    <div className="rule-editor">
      {KINDS.map((k) => {
        const s = ex[k.key] ?? { labels: [] };
        const level = s.level ?? base[k.key].level;
        return (
          <div key={k.key} className="rule-kind">
            <span className="rule-kind-name">{k.name}</span>
            <LevelSelect
              label={`${k.name} level`}
              value={s.level ?? null}
              roles={LEVEL_WORDS[base[k.key].level]}
              onChange={(l) =>
                setScope(k.key, l ? { level: l, labels: l === 'all' ? [] : s.labels } : { labels: s.labels })
              }
            />
            {level === 'all' ? (
              <span className="muted">every one</span>
            ) : (
              <Labels
                kind={k.name}
                labels={s.labels}
                known={known}
                onChange={(labels) => setScope(k.key, { ...s, labels })}
                hint="also sees those labelled"
              />
            )}
          </div>
        );
      })}
      <div className="rule-kind">
        <span className="rule-kind-name">QA</span>
        <LevelSelect
          label="QA level"
          value={ex.qa ?? null}
          roles={LEVEL_WORDS[base.qa]}
          onChange={(qa) => setEx(qa ? { ...ex, qa } : { prs: ex.prs, issues: ex.issues })}
        />
      </div>
      <div className="editor-actions">
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={saving} onClick={() => onSave(ex)}>
          Save
        </button>
      </div>
    </div>
  );
}

/** The widest rule of these roles, as src/access/access.ts `rolesRule` works it out. */
function rolesRuleOf(names: string[], roles: AccessRole[], own: Rule): Rule {
  const rules = names.map((n) => roles.find((r) => r.role === n)?.rule ?? own);
  return widest(rules);
}

/**
 * A level's menu. With `roles` (the words of their roles' level), a first
 * choice keeps their roles' level: `null`.
 */
function LevelSelect<T extends Level | null = Level>({
  value,
  onChange,
  label,
  roles,
  disabled,
}: {
  value: T;
  onChange: (l: T) => void;
  label: string;
  roles?: string;
  disabled?: boolean;
}) {
  return (
    <select
      className="field"
      aria-label={label}
      value={value ?? ''}
      disabled={disabled}
      onChange={(e) => onChange((e.target.value || null) as T)}
    >
      {roles !== undefined ? <option value="">As their roles ({roles})</option> : null}
      {(Object.keys(LEVEL_NAMES) as Level[]).map((l) => (
        <option key={l} value={l}>
          {LEVEL_NAMES[l]}
        </option>
      ))}
    </select>
  );
}

function RuleEditor({
  start,
  known,
  saving,
  onCancel,
  onSave,
}: {
  start: Rule;
  known: string[];
  saving: boolean;
  onCancel: () => void;
  onSave: (r: Rule) => void;
}) {
  const [rule, setRule] = useState<Rule>(start);
  const setScope = (key: 'prs' | 'issues', s: Scope) => setRule({ ...rule, [key]: s });
  return (
    <div className="rule-editor">
      {KINDS.map((k) => {
        const s = rule[k.key];
        return (
          <div key={k.key} className="rule-kind">
            <span className="rule-kind-name">{k.name}</span>
            <LevelSelect
              label={`${k.name} level`}
              value={s.level}
              onChange={(level) => setScope(k.key, { level, labels: level === 'all' ? [] : s.labels })}
            />
            {s.level === 'all' ? (
              <span className="muted">every one</span>
            ) : (
              <Labels
                kind={k.name}
                labels={s.labels}
                known={known}
                onChange={(labels) => setScope(k.key, { ...s, labels })}
                hint={s.level === 'mine' ? `${k.mine}, and those labelled` : 'only those labelled'}
              />
            )}
          </div>
        );
      })}
      <div className="rule-kind">
        <span className="rule-kind-name">QA</span>
        <LevelSelect label="QA level" value={rule.qa} onChange={(qa) => setRule({ ...rule, qa })} />
        <span className="muted">
          {rule.qa === 'all'
            ? 'the QA page and every issue to test'
            : rule.qa === 'mine'
              ? 'the issues the board gives them to test'
              : 'no QA page, nothing to test'}
        </span>
      </div>
      <div className="editor-actions">
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="button primary" disabled={saving} onClick={() => onSave(rule)}>
          Save
        </button>
      </div>
    </div>
  );
}

function Labels({
  kind,
  labels,
  known,
  hint,
  onChange,
}: {
  kind: string;
  labels: string[];
  known: string[];
  hint: string;
  onChange: (l: string[]) => void;
}) {
  const [adding, setAdding] = useState('');
  const list = `access-labels-${kind.toLowerCase()}`;
  const add = (e: FormEvent) => {
    e.preventDefault();
    const name = adding.trim();
    if (name && !labels.some((l) => l.toLowerCase() === name.toLowerCase())) onChange([...labels, name]);
    setAdding('');
  };
  return (
    <span className="rule-labels">
      <span className="muted">{hint}:</span>
      {labels.map((l) => (
        <span key={l} className="tag tone-violet">
          {l}
          <button
            type="button"
            className="tag-remove"
            title="Remove"
            aria-label={`Remove ${l} from ${kind}`}
            onClick={() => onChange(labels.filter((x) => x !== l))}
          >
            <IconX size={11} />
          </button>
        </span>
      ))}
      <form className="token-form" onSubmit={add}>
        <input
          aria-label={`Add a label to ${kind}`}
          placeholder="Add a label"
          list={list}
          maxLength={50}
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
        />
        <datalist id={list}>
          {known.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
        <button type="submit" className="button" disabled={!adding.trim()}>
          <IconPlus size={16} />
          Add
        </button>
      </form>
    </span>
  );
}
