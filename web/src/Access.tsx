// Who sees what (src/access/), the Team page's parts (web/src/Team.tsx),
// for the planners only: the ways in (the sign-in teams, each giving one of
// the fixed roles, and the people let in by their login, with a role too),
// the access table (each role's rule, edited in place), and in a person's
// side panel their exceptions to their roles' rule. A rule gives PRs,
// issues and QA work a level each (all, their own, none); PRs and issues can
// also list labels shown whatever the level.

import {
  IconLogin2,
  IconPencilFilled,
  IconPlus,
  IconShieldCheckFilled,
  IconTrashFilled,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { GITHUB_LOGIN, LEVEL_WORDS, LEVELS, LOGIN_ROLE, QA_LEVELS, type Role } from '../../src/access/access';
import { api, put } from './Priorities';
import { Since } from './time';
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

const teamPath = (team: string) => `/api/access/teams/${encodeURIComponent(team)}`;
const loginPath = (login: string) => `/api/access/logins/${encodeURIComponent(login)}`;

/** The level's words, as the history has them, starting with a capital in the menus. */
const LEVEL_NAMES = Object.fromEntries(
  (Object.entries(LEVEL_WORDS) as [Level, string][]).map(([l, w]) => [l, w[0]?.toUpperCase() + w.slice(1)]),
) as Record<Level, string>;
const KINDS = [
  { key: 'prs', name: 'PRs', mine: 'the PRs they wrote, are reviewing or reviewed lately' },
  { key: 'issues', name: 'Issues', mine: 'the issues assigned to them or opened by them' },
] as const;

/** What a level shows beyond the labels, as the rule editor's hint says it. */
const levelHint = (level: Level, mine: string) =>
  level === 'mine'
    ? `${mine}, and those labelled`
    : level === 'areas'
      ? `${mine}, those with one of their assigned labels or epics, and those labelled`
      : level === 'focus'
        ? `${mine}, those in their assigned labels and epics or the Team Focus, and those labelled`
        : 'only those labelled';

/** A person's exceptions in a line: "PRs all · Issues + mac". */
export function ExceptionTags({ ex }: { ex: Exceptions }) {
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
export const ROLE_TITLES: Record<Role, string> = {
  planner: 'Planner',
  maintainer: 'Maintainer',
  dev: 'Dev',
  qa: 'QA',
  contributor: 'Contributor',
};

/** The access data, and its saves: each awaits the page holding the change, so a second one builds on it. */
export function useAccess() {
  const qc = useQueryClient();
  const { data, error } = useQuery({
    queryKey: ['access'],
    queryFn: () => api<AccessAnswer>('/api/access'),
    // Refused (not a planner): no point asking again.
    retry: (n, e) => n < 2 && !/planner|^4\d\d$/.test((e as Error).message),
  });
  const [failed, setFailed] = useState<Error | null>(null);
  const done = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: ['access'] }),
      // The page's own views follow the new rules.
      qc.invalidateQueries({ queryKey: ['me'] }),
    ]);
  const on = { onMutate: () => setFailed(null), onSuccess: done, onError: (e: Error) => setFailed(e) };
  const save = useMutation({
    mutationFn: ({ path, rule }: { path: string; rule: Rule | null }) => put(path, { rule }),
    ...on,
  });
  const saveExceptions = useMutation({
    mutationFn: ({ login, exceptions }: { login: string; exceptions: Exceptions | null }) =>
      put(`/api/access/people/${encodeURIComponent(login)}`, { exceptions }),
    ...on,
  });
  const saveTeam = useMutation({
    mutationFn: ({ team, role }: { team: string; role: string | null }) =>
      role === null ? api<null>(teamPath(team), { method: 'DELETE' }) : put(teamPath(team), { role }),
    ...on,
  });
  const saveLogin = useMutation({
    mutationFn: ({ login, role }: { login: string; role: string | null }) =>
      role === null ? api<null>(loginPath(login), { method: 'DELETE' }) : put(loginPath(login), { role }),
    ...on,
  });
  return { data, error, failed, save, saveExceptions, saveTeam, saveLogin };
}

export type AccessState = ReturnType<typeof useAccess>;

/** What is being edited: a team's or a listed login's role, or a new team or login. */
type SourceEditing = { team: string } | { adding: true } | { listed: string } | { listing: true } | null;

/** The ways in: the sign-in teams and the sign-in logins, each with its role. */
export function AccessSources({ a, data }: { a: AccessState; data: AccessAnswer }) {
  const [editing, setEditing] = useState<SourceEditing>(null);
  const isEditing = (e: SourceEditing) => JSON.stringify(e) === JSON.stringify(editing);
  const close = { onSuccess: () => setEditing(null) };
  const roleNames = data.roleNames;
  const saveTeam = { ...a.saveTeam, mutate: (v: { team: string; role: string | null }) => a.saveTeam.mutate(v, close) };
  const saveLogin = {
    ...a.saveLogin,
    mutate: (v: { login: string; role: string | null }) => a.saveLogin.mutate(v, close),
  };
  return (
    <div className="setting access">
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
    </div>
  );
}

/** Who sees what: a row per role, a menu per level, saved as it changes; the labels from the pencil. */
export function AccessTable({ a, data }: { a: AccessState; data: AccessAnswer }) {
  const [editing, setEditing] = useState<{ role: string } | null>(null);
  const isEditing = (e: { role: string }) => editing?.role === e.role;
  const save = a.save;
  const rolePath = (role: string) => `/api/access/roles/${encodeURIComponent(role)}`;
  const editor = (start: Rule, path: string) => (
    <RuleEditor
      start={start}
      known={data.labels}
      saving={save.isPending}
      onCancel={() => setEditing(null)}
      onSave={(rule) => save.mutate({ path, rule }, { onSuccess: () => setEditing(null) })}
    />
  );
  return (
    <div className="setting access">
      <p className="hint">
        Who sees what in the Hub: the server leaves out of every view, page and search what someone's rule doesn't show.
        A rule gives <b>PRs</b>, <b>issues</b> and <b>QA</b> work a level each: <b>all</b>, <b>their own</b> (the PRs
        they wrote, are reviewing or reviewed lately, the issues assigned to them or opened by them, the QA issues the
        board's QA field gives them) or <b>none</b>. PRs and issues have two more: <b>their own and labels</b> adds
        those carrying one of the person's assigned labels or epics, <b>their own, labels and Team Focus</b> those the
        Team Focus names too. PRs and issues can also list labels, shown whatever the level. Each person follows the
        rule of their roles (the widest, with several), with their exceptions if they have some. Planners see
        everything.
      </p>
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
    </div>
  );
}

/** Someone's access, in their side panel: their exceptions, and their role when they are listed by login. */
export function PersonAccess({ a, data, login }: { a: AccessState; data: AccessAnswer; login: string }) {
  const [editing, setEditing] = useState<'exceptions' | 'role' | null>(null);
  const p = data.people.find((x) => x.login.toLowerCase() === login.toLowerCase());
  const listed = data.logins.find((l) => l.login.toLowerCase() === login.toLowerCase());
  const close = { onSuccess: () => setEditing(null) };
  const id = `access-${login.toLowerCase()}`;
  return (
    <section className="sheet-section access" aria-labelledby={id}>
      <h3 id={id}>Access</h3>
      <div className="group-list">
        {!p ? (
          <div className="group-row">
            <span className="muted">Not on the roster.</span>
          </div>
        ) : p.planner ? (
          <div className="group-row">
            <IconShieldCheckFilled size={20} className="group-icon" aria-hidden />
            <span className="group-text">
              <span className="group-title">Full Access</span>
              <span className="group-line">Planners see everything.</span>
            </span>
          </div>
        ) : (
          <>
            <div className="group-row">
              <IconShieldCheckFilled size={20} className="group-icon" aria-hidden />
              <span className="group-text">
                <span className="group-title">{p.exceptions ? 'Customized' : 'Role Default'}</span>
                <span className="group-line">
                  {p.exceptions ? (
                    <ExceptionTags ex={p.exceptions} />
                  ) : (
                    `PRs: ${LEVEL_WORDS[p.rolesRule.prs.level]} · Issues: ${LEVEL_WORDS[p.rolesRule.issues.level]} · QA: ${LEVEL_WORDS[p.rolesRule.qa]}`
                  )}
                </span>
              </span>
              <span className="group-actions">
                <button
                  type="button"
                  className="button"
                  aria-label={p.exceptions ? `Edit ${p.login}'s exceptions` : `Give ${p.login} an exception`}
                  onClick={() => setEditing('exceptions')}
                >
                  Customize
                </button>
                {p.exceptions ? (
                  <button
                    type="button"
                    className="icon-button"
                    title="Back to their roles' access"
                    aria-label={`Remove ${p.login}'s exceptions`}
                    onClick={() => {
                      if (confirm(`Remove ${p.login}'s exceptions? They then follow their roles.`))
                        a.saveExceptions.mutate({ login: p.login, exceptions: null });
                    }}
                  >
                    <IconTrashFilled size={16} />
                  </button>
                ) : null}
              </span>
            </div>
            {editing === 'exceptions' ? (
              <div className="group-row group-editor">
                <ExceptionsEditor
                  person={p}
                  known={data.labels}
                  saving={a.saveExceptions.isPending}
                  onCancel={() => setEditing(null)}
                  onSave={(exceptions) => a.saveExceptions.mutate({ login: p.login, exceptions }, close)}
                />
              </div>
            ) : null}
          </>
        )}
        {listed ? (
          <>
            <div className="group-row">
              <IconLogin2 size={20} className="group-icon" aria-hidden />
              <span className="group-text">
                <span className="group-title">Signed In by Login</span>
                <span className="group-line">
                  Added by {listed.addedBy}, <Since at={listed.addedAt} />
                </span>
              </span>
              <span className="tag tone-violet">{ROLE_TITLES[listed.role as Role] ?? listed.role}</span>
              <button
                type="button"
                className="button"
                aria-label={`Change ${listed.login}'s role`}
                onClick={() => setEditing('role')}
              >
                Change Role
              </button>
            </div>
            {editing === 'role' ? (
              <div className="group-row group-editor">
                <LoginEditor
                  start={listed}
                  roles={data.roleNames}
                  saving={a.saveLogin.isPending}
                  onCancel={() => setEditing(null)}
                  onSave={(role) => a.saveLogin.mutate({ login: listed.login, role }, close)}
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </section>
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
              levels={QA_LEVELS}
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
  known,
  saving,
  onCancel,
  onSave,
}: {
  person: AccessPerson;
  known: string[];
  saving: boolean;
  onCancel: () => void;
  onSave: (ex: Exceptions) => void;
}) {
  const [ex, setEx] = useState<Exceptions>(person.exceptions ?? { prs: { labels: [] }, issues: { labels: [] } });
  const base = person.rolesRule;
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
            {/* Labels kept while their roles show every one stay here, to remove. */}
            {level === 'all' && !s.labels.length ? (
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
          levels={QA_LEVELS}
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
  levels = LEVELS,
}: {
  value: T;
  onChange: (l: T) => void;
  label: string;
  roles?: string;
  disabled?: boolean;
  /** The levels offered: QA work has no areas or Focus. */
  levels?: readonly Exclude<T, null>[] | readonly Level[];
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
      {(levels as readonly Level[]).map((l) => (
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
                hint={levelHint(s.level, k.mine)}
              />
            )}
          </div>
        );
      })}
      <div className="rule-kind">
        <span className="rule-kind-name">QA</span>
        <LevelSelect label="QA level" levels={QA_LEVELS} value={rule.qa} onChange={(qa) => setRule({ ...rule, qa })} />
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
