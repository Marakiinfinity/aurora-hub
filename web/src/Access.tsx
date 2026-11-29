// Access: who sees what (src/access/). For the planners only (hub.config.yaml
// `planners`), who see everything: the sign-in teams (the config's, and
// those they add, each giving a role), the people they let sign in by
// their login (with a role too), each role's rule, each person's own
// rule instead of their roles', and the history.
// A rule gives PRs, issues and QA work a level each (all, their own, none);
// PRs and issues can also list labels shown whatever the level. Opened from
// the foot of the sidebar.

import { IconLockFilled, IconPencilFilled, IconPlus, IconTrashFilled, IconX } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { GITHUB_LOGIN, LEVEL_WORDS, LOGIN_ROLE, MAX_ROLE, ROLE_NAME, widest } from '../../src/access/access';
import { api, put } from './Priorities';
import { Since } from './time';
import type { AccessAnswer, AccessLogin, AccessTeam, Level, OrgTeam, Rule, Scope } from './types';

const OPEN = 'hub-access';

const teamPath = (team: string) => `/api/access/teams/${encodeURIComponent(team)}`;
const loginPath = (login: string) => `/api/access/logins/${encodeURIComponent(login)}`;

/** Opens the Access window from anywhere on the page. */
export function openAccess() {
  dispatchEvent(new Event(OPEN));
}

/** The level's words, as the history has them, starting with a capital in the menus. */
const LEVEL_NAMES = Object.fromEntries(
  (Object.entries(LEVEL_WORDS) as [Level, string][]).map(([l, w]) => [l, w[0]?.toUpperCase() + w.slice(1)]),
) as Record<Level, string>;
const KINDS = [
  { key: 'prs', name: 'PRs', mine: 'the PRs they wrote, are reviewing or reviewed lately' },
  { key: 'issues', name: 'Issues', mine: 'the issues assigned to them' },
] as const;

/** A rule in a line: "PRs all · Issues none + mac · QA their own". */
function RuleTags({ rule }: { rule: Rule }) {
  const scope = (name: string, s: Scope) => (
    <span className="tag tone-violet">
      {name} {LEVEL_WORDS[s.level]}
      {s.labels.length ? ` + ${s.labels.join(', ')}` : ''}
    </span>
  );
  return (
    <span className="rule-tags">
      {scope('PRs', rule.prs)}
      {scope('Issues', rule.issues)}
      <span className="tag tone-teal">QA {LEVEL_WORDS[rule.qa]}</span>
    </span>
  );
}

export function AccessWindow() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const show = () => setOpen(true);
    addEventListener(OPEN, show);
    return () => removeEventListener(OPEN, show);
  }, []);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    const d = ref.current;
    const outside = (e: MouseEvent) => {
      if (e.target === d) setOpen(false);
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, []);
  return (
    <dialog ref={ref} className="dialog wide" aria-labelledby="access-title" onClose={() => setOpen(false)}>
      {open ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2 id="access-title">Access</h2>
            <button type="button" className="icon-button" title="Close" onClick={() => setOpen(false)}>
              <IconX size={18} />
            </button>
          </header>
          <Body />
        </div>
      ) : null}
    </dialog>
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
  const { data, error } = useQuery({ queryKey: ['access'], queryFn: () => api<AccessAnswer>('/api/access') });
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
  const roleNames = data.roles.map((r) => r.role);
  const personPath = (login: string) => `/api/access/people/${encodeURIComponent(login)}`;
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
        the rule of their roles (the widest, with several), unless they have their own. Planners see everything.
      </p>
      {failed ? <p className="hint tone-danger">{failed.message}</p> : null}

      <h3>Sign-in teams</h3>
      <p className="hint">
        The members of these GitHub teams may sign in, with the team's role. The teams of hub.config.yaml{' '}
        <code>signIn.teams</code> are changed there only. A change reaches those signed in at their next membership
        check: within a minute, while GitHub answers.
      </p>
      <ul className="rules">
        {data.teams.map((t) => (
          <li key={t.team}>
            <div className="rule-row">
              <span className="rule-who">
                <b>{t.name}</b>
                <span className="muted">
                  {t.from === 'config' ? (
                    ' · hub.config.yaml'
                  ) : (
                    <>
                      {' '}
                      · added by {t.addedBy}, <Since at={t.addedAt ?? ''} />
                    </>
                  )}
                </span>
              </span>
              <span className="tag tone-violet">{t.role}</span>
              {t.from === 'config' ? (
                <span className="icon-button" title="Set in hub.config.yaml">
                  <IconLockFilled size={16} aria-label={`${t.name} is set in hub.config.yaml`} />
                </span>
              ) : (
                <>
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
                          `Remove the sign-in team ${t.name}? Its members on no other sign-in team are signed out, planners too: only hub.config.yaml lets them back in.`,
                        )
                      )
                        saveTeam.mutate({ team: t.team, role: null });
                    }}
                  >
                    <IconTrashFilled size={16} />
                  </button>
                </>
              )}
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
                <span className="tag tone-violet">{l.role}</span>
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

      <h3>Roles</h3>
      <p className="hint">A role is given by the sign-in teams and logins. A role without a rule sees only its own.</p>
      <ul className="rules">
        {data.roles.map((r) => (
          <li key={r.role}>
            <div className="rule-row">
              <span className="rule-who">
                <b>{r.role}</b>
                <span className="muted">
                  {r.teams.length ? ` · team ${r.teams.join(', ')}` : ''}
                  {r.logins.length ? ` · ${r.logins.join(', ')}` : ''}
                  {r.teams.length || r.logins.length
                    ? ''
                    : r.role === LOGIN_ROLE
                      ? ' · the role new logins start with'
                      : ' · no sign-in team or login gives it'}
                </span>
              </span>
              {r.rule ? <RuleTags rule={r.rule} /> : <span className="muted">No rule: only their own</span>}
              {r.teams.length || r.logins.length || r.role === LOGIN_ROLE ? (
                <button
                  type="button"
                  className="icon-button"
                  title="Edit the role's rule"
                  aria-label={`Edit the ${r.role} role's rule`}
                  onClick={() => setEditing({ role: r.role })}
                >
                  <IconPencilFilled size={16} />
                </button>
              ) : null}
              {r.rule ? (
                <button
                  type="button"
                  className="icon-button"
                  title="Remove the role's rule"
                  aria-label={`Remove the ${r.role} role's rule`}
                  onClick={() => {
                    if (confirm(`Remove the ${r.role} role's rule? Its members then see only their own.`))
                      save.mutate({ path: rolePath(r.role), rule: null });
                  }}
                >
                  <IconTrashFilled size={16} />
                </button>
              ) : null}
            </div>
            {isEditing({ role: r.role }) ? editor(r.rule ?? data.ownRule, rolePath(r.role)) : null}
          </li>
        ))}
      </ul>

      <h3>People</h3>
      <p className="hint">
        The sign-in teams and logins, whether or not they have signed in yet, and anyone else with a rule of their own.
      </p>
      <ul className="rules">
        {data.people.map((p) => (
          <li key={p.login}>
            <div className="rule-row">
              <span className="rule-who">
                {p.login}
                <span className="muted">
                  {p.roles.length ? ` · ${p.roles.join(', ')}` : ' · no role'}
                  {p.signedIn ? '' : ' · not signed in yet'}
                </span>
              </span>
              {p.planner ? (
                <span className="tag tone-teal">Planner: sees everything</span>
              ) : p.rule ? (
                <RuleTags rule={p.rule} />
              ) : (
                <span className="muted">Follows their roles</span>
              )}
              {p.planner ? null : (
                <button
                  type="button"
                  className="icon-button"
                  title={p.rule ? 'Edit their own rule' : 'Give them a rule of their own'}
                  aria-label={p.rule ? `Edit ${p.login}'s rule` : `Give ${p.login} a rule`}
                  onClick={() => setEditing({ login: p.login })}
                >
                  <IconPencilFilled size={16} />
                </button>
              )}
              {p.rule ? (
                <button
                  type="button"
                  className="icon-button"
                  title="Remove their own rule"
                  aria-label={`Remove ${p.login}'s rule`}
                  onClick={() => {
                    if (confirm(`Remove ${p.login}'s own rule? They then follow their roles.`))
                      save.mutate({ path: personPath(p.login), rule: null });
                  }}
                >
                  <IconTrashFilled size={16} />
                </button>
              ) : null}
            </div>
            {isEditing({ login: p.login })
              ? editor(
                  p.rule ??
                    widest(p.roles.map((role) => data.roles.find((r) => r.role === role)?.rule ?? data.ownRule)),
                  personPath(p.login),
                )
              : null}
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
  roles: string[];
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
  const [role, setRole] = useState(start?.role ?? '');
  const valid = ROLE_NAME.test(role) && !!team && role !== start?.role;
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
      <div className="rule-kind">
        <span className="rule-kind-name">Role</span>
        <input
          className="field"
          aria-label="Role"
          placeholder="qa"
          list="access-roles"
          maxLength={MAX_ROLE}
          value={role}
          onChange={(e) => setRole(e.target.value.trim().toLowerCase())}
        />
        <datalist id="access-roles">
          {roles.map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
        <span className="muted">an existing role, or a new one: lower-case words joined by dashes</span>
      </div>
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
  roles: string[];
  saving: boolean;
  onCancel: () => void;
  onSave: (role: string, login: string) => void;
}) {
  const adding = !start;
  const [login, setLogin] = useState(start?.login ?? '');
  const [role, setRole] = useState(start?.role ?? LOGIN_ROLE);
  const valid = ROLE_NAME.test(role) && GITHUB_LOGIN.test(login) && role !== start?.role;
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
      <div className="rule-kind">
        <span className="rule-kind-name">Role</span>
        <input
          className="field"
          aria-label="Role"
          placeholder={LOGIN_ROLE}
          list="access-login-roles"
          maxLength={MAX_ROLE}
          value={role}
          onChange={(e) => setRole(e.target.value.trim().toLowerCase())}
        />
        <datalist id="access-login-roles">
          {[...new Set([LOGIN_ROLE, ...roles])].map((r) => (
            <option key={r} value={r} />
          ))}
        </datalist>
        <span className="muted">an existing role, or a new one: lower-case words joined by dashes</span>
      </div>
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

function LevelSelect({ value, onChange, label }: { value: Level; onChange: (l: Level) => void; label: string }) {
  return (
    <select className="field" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as Level)}>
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
