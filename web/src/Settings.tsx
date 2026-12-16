// Settings: the theme, the personal API tokens for scripts, tools and agents,
// and what the Showcase's drafts cost (the owners' and the editors').

import {
  IconCopy,
  IconDeviceDesktop,
  IconDownload,
  IconKey,
  IconMoon,
  IconPlus,
  IconSun,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { canEditShowcase } from '../../src/widgets/showcase';
import type { ShowcaseUsage, UsageKind } from '../../src/widgets/showcase-usage';
import { ConfirmLine } from './ConfirmLine';
import { Shortcuts } from './keys';
import { useProfiles } from './names';
import { NicknameField } from './Profile';
import { signIn } from './route';
import { savedStart, saveStart } from './startPage';
import { Ago } from './time';
import type { ApiTokenInfo, SessionUser } from './types';

type Scope = ApiTokenInfo['scope'];
/** A token's lifetime in days, or never; the server's DEFAULT_LIFETIME by kind. */
type Lifetime = 30 | 90 | 365 | null;
const LIFETIMES: { value: Lifetime; label: string }[] = [
  { value: 30, label: 'in 30 days' },
  { value: 90, label: 'in 90 days' },
  { value: 365, label: 'in a year' },
  { value: null, label: 'never' },
];
const defaultLifetime = (scope: Scope): Lifetime => (scope === 'report' ? null : 90);
const DAY_MS = 24 * 60 * 60_000;

export type ThemeChoice = 'system' | 'dark' | 'light';
const THEME_KEY = 'hub-theme';

function savedTheme(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'dark' || v === 'light' ? v : 'system';
  } catch {
    return 'system';
  }
}

/** Saves the choice; public/theme.js applies it, here and in the other tabs. */
export function saveTheme(choice: ThemeChoice) {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the choice lasts until the page closes (theme.js keeps it).
    const root = document.documentElement;
    root.dataset.theme =
      choice === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : choice;
    if (choice === 'system') delete root.dataset.themeChosen;
    else root.dataset.themeChosen = '1';
  }
  dispatchEvent(new Event('hub-theme'));
}

export type DensityChoice = 'comfortable' | 'compact';
const DENSITY_KEY = 'hub-density';

function savedDensity(): DensityChoice {
  try {
    return localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

/** Saves the choice; public/theme.js applies it, here and in the other tabs. */
export function saveDensity(choice: DensityChoice) {
  try {
    if (choice === 'comfortable') localStorage.removeItem(DENSITY_KEY);
    else localStorage.setItem(DENSITY_KEY, choice);
  } catch {
    // Storage blocked: the choice lasts until the page closes (theme.js keeps it).
    if (choice === 'compact') document.documentElement.dataset.density = 'compact';
    else delete document.documentElement.dataset.density;
  }
  dispatchEvent(new Event('hub-theme'));
}

/** An API refusal: its message, and its `code` when the Hub gives one. */
type ApiError = Error & { code?: string };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  if (r.status === 401) signIn();
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: string; code?: string } | null;
    throw Object.assign(new Error(body?.error ?? `${r.status}`), { code: body?.code }) as ApiError;
  }
  return (r.status === 204 ? null : await r.json()) as T;
}

/** Where Settings may open at once: the keyboard's section, or the GitHub authorization's. */
export type SettingsAt = 'keyboard' | 'github';

/** Opens Settings at `at` from any page (the App listens): Contribute's "Allow it in Settings". */
export function openSettingsAt(at: SettingsAt) {
  window.dispatchEvent(new CustomEvent<SettingsAt>('hub:settings', { detail: at }));
}

/** /api/me's `grant`: null where the Hub keeps no authorization; `given` null until they allow it. */
export type GrantAnswer = { given: { since: string; renewBy: string | null } | null } | null;

export function Settings({
  open,
  onClose,
  at,
  pages,
  home,
}: {
  open: boolean;
  onClose: () => void;
  /** A section to show at once: the keyboard's (`?`, the search's actions), GitHub's (back from it, Contribute). */
  at?: SettingsAt | null;
  /** The pages `/` may lead to, and the home of their roles. */
  pages: { path: string; label: string }[];
  home: { path: string; label: string };
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
    if (open && at) d.querySelector(`#${at}`)?.scrollIntoView({ block: 'start' });
  }, [open, at]);
  useEffect(() => {
    const d = ref.current;
    // A click on the backdrop lands on the dialog itself; the keyboard way
    // out is Escape, which a modal <dialog> handles natively.
    const outside = (e: MouseEvent) => {
      if (e.target === d) onClose();
    };
    d?.addEventListener('click', outside);
    return () => d?.removeEventListener('click', outside);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby="settings-title"
      onClose={onClose}
      // Escape: its state follows at once, even where a browser leaves out the close event after the cancel,
      // or Settings would not open again.
      onCancel={onClose}
    >
      {open ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2 id="settings-title">Settings</h2>
            <button type="button" className="icon-button" title="Close" aria-label="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          {/* In parts, so thirteen sections read as four; a part with nothing for this reader hides (style.css). */}
          <SettingsPart id="you" title="You">
            <Nickname />
            <StartPagePicker pages={pages} home={home} />
            <CommentAsYou focus={at === 'github'} />
          </SettingsPart>
          <SettingsPart id="device" title="This device">
            <ThemePicker />
            <DensityPicker />
            <Notifications />
            <Shortcuts />
          </SettingsPart>
          <SettingsPart id="agents" title="Agents and tokens">
            <Tokens />
            <Agents />
            <Reporter />
          </SettingsPart>
          <SettingsPart id="hub" title="The Hub">
            <OwnerPlanner />
            <ShowcaseDrafts />
          </SettingsPart>
        </div>
      ) : null}
    </dialog>
  );
}

/** A part of Settings: its name, then its sections. */
function SettingsPart({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section className="setting-part" aria-labelledby={`settings-${id}`}>
      <h3 id={`settings-${id}`} className="setting-part-title">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Their own nickname: the Hub shows it in place of their login, everywhere (web/src/names.tsx). */
function Nickname() {
  const { data: me } = useQuery<SessionUser>({ queryKey: ['me'], enabled: false });
  if (!me) return null;
  return (
    <section className="setting">
      <h4>Nickname</h4>
      <p className="hint">
        The Hub calls you this in place of {me.login}, for everyone. Only on the Hub: GitHub keeps @{me.login}.
      </p>
      <NicknameField login={me.login} />
    </section>
  );
}

function ThemePicker() {
  const [choice, setChoice] = useState<ThemeChoice>(savedTheme);
  const options: { value: ThemeChoice; label: string; icon: React.ReactNode }[] = [
    { value: 'system', label: 'System', icon: <IconDeviceDesktop size={16} /> },
    { value: 'dark', label: 'Dark', icon: <IconMoon size={16} /> },
    { value: 'light', label: 'Light', icon: <IconSun size={16} /> },
  ];
  return (
    <section className="setting">
      <h4 id="theme-label">Theme</h4>
      <div className="segmented" role="radiogroup" aria-labelledby="theme-label">
        {options.map((o) => (
          <label key={o.value} className={choice === o.value ? 'active' : ''}>
            <input
              type="radio"
              name="theme"
              value={o.value}
              checked={choice === o.value}
              onChange={() => {
                setChoice(o.value);
                saveTheme(o.value);
              }}
            />
            {o.icon}
            {o.label}
          </label>
        ))}
      </div>
    </section>
  );
}

/** How close together things are, on this device: the spacing steps of style.css. */
function DensityPicker() {
  const [choice, setChoice] = useState<DensityChoice>(savedDensity);
  const options: { value: DensityChoice; label: string }[] = [
    { value: 'comfortable', label: 'Comfortable' },
    { value: 'compact', label: 'Compact' },
  ];
  return (
    <section className="setting">
      <h4 id="density-label">Density</h4>
      <div className="segmented" role="radiogroup" aria-labelledby="density-label">
        {options.map((o) => (
          <label key={o.value} className={choice === o.value ? 'active' : ''}>
            <input
              type="radio"
              name="density"
              value={o.value}
              checked={choice === o.value}
              onChange={() => {
                setChoice(o.value);
                saveDensity(o.value);
              }}
            />
            {o.label}
          </label>
        ))}
      </div>
    </section>
  );
}

/** Where `/` and the logo lead in this browser: the home of your roles, or a page of your choice. */
function StartPagePicker({
  pages,
  home,
}: {
  pages: { path: string; label: string }[];
  home: { path: string; label: string };
}) {
  // A page no longer offered (their access changed) shows as the default, which `/` falls back to.
  const [choice, setChoice] = useState(() => {
    const saved = savedStart();
    return saved && pages.some((p) => p.path === saved) ? saved : '';
  });
  return (
    <section className="setting">
      <h4>
        <label htmlFor="start-page">Start page</label>
      </h4>
      <p className="hint" id="start-page-hint">
        Where the Hub opens, and the logo leads, in this browser.
      </p>
      <select
        className="field"
        id="start-page"
        aria-describedby="start-page-hint"
        value={choice}
        onChange={(e) => {
          setChoice(e.target.value);
          saveStart(e.target.value || null);
        }}
      >
        <option value="">Your roles' home ({home.label})</option>
        {pages.map((p) => (
          <option key={p.path} value={p.path}>
            {p.label}
          </option>
        ))}
      </select>
    </section>
  );
}

/**
 * An owner's planner access (hub.config.yaml `owners`): on until they turn
 * it off, for themselves only. Shown to every owner, on or off, so the way
 * back is always here.
 */
function OwnerPlanner() {
  const { data: me } = useQuery<SessionUser & { owner: { planner: boolean } | null }>({
    queryKey: ['me'],
    enabled: false,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  if (!me?.owner) return null;
  const on = me.owner.planner;
  // A team or a login giving the planner role: the switch doesn't take it away.
  const plannerAnyway = !on && me.roles.includes('planner');
  const turn = async (planner: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      await api<{ planner: boolean }>('/api/me/owner/planner', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on: planner }),
      });
      // Every page, card and menu follows the new roles at once; a planners'
      // page just given up leads to their home instead.
      if (!planner && location.pathname.startsWith('/plan')) location.assign('/');
      else location.reload();
    } catch (err) {
      setMessage((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="setting">
      <h4>Planner access</h4>
      <p className="hint">
        As an owner in hub.config.yaml you are a planner unless you turn it off: the Control room, the Team page and
        everyone's work. Off, the Hub shows you what your other roles show, and you stay an owner, able to turn it on
        again here.
      </p>
      <div className="token-form">
        <span className={on ? 'tone-success' : undefined}>{on ? 'On.' : 'Off.'}</span>
        <button type="button" className="button" disabled={busy} onClick={() => void turn(!on)}>
          {/* Named apart from Notifications' Turn off, in the same dialog. */}
          {on ? 'Turn planner access off' : 'Turn planner access on'}
        </button>
      </div>
      {plannerAnyway ? (
        <p className="hint">You are still a planner through a sign-in team or your login on the Team page.</p>
      ) : null}
      {message ? <p className="hint tone-warn">{message}</p> : null}
    </section>
  );
}

const KIND_WORDS: Record<UsageKind, string> = {
  draft: 'Drafts',
  redraft: 'Redrafts',
  plan: 'Release plans',
  backfill: 'Older releases (batch)',
  steps: 'QA test steps',
};

/** Dollars, to the cent, or under one; a dash with no price listed. */
const dollars = (n: number | null) => (n === null ? '–' : n > 0 && n < 0.01 ? '< $0.01' : `$${n.toFixed(2)}`);
const count = (n: number) => n.toLocaleString('en');
const monthName = (month: string) =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const entries = (n: number) => (n === 1 ? 'entry' : 'entries');
/** A batch's cost said first: roughly, and never "about < $0.01". */
const estimated = (n: number | null) =>
  n === null ? 'a cost the Hub has no price for' : n < 0.01 ? 'under a cent' : `about ${dollars(n)}`;

/**
 * What the Showcase's drafts cost on the Claude API (docs/showcase.md,
 * "Usage and cost"): the owners' and the editors'. An owner drafts the
 * older releases' entries here, in one batch at half price.
 */
function ShowcaseDrafts() {
  const qc = useQueryClient();
  const { nameOf } = useProfiles();
  const { data: me } = useQuery<SessionUser & { owner: { planner: boolean } | null }>({
    queryKey: ['me'],
    enabled: false,
  });
  const shown = !!me && (!!me.owner || canEditShowcase(me.roles));
  const { data, error } = useQuery<ShowcaseUsage>({
    queryKey: ['showcase-usage'],
    queryFn: () => api<ShowcaseUsage>('/api/showcase/usage'),
    enabled: shown,
    // A backfill under way: its end shows within a minute.
    refetchInterval: (q) => {
      const d = q.state.data;
      return d?.drafting && d.backfill.last?.state === 'running' ? 60_000 : false;
    },
  });
  // Starting the batch is billed: it asks on a line in place first.
  const [asking, setAsking] = useState(false);
  const start = useMutation({
    mutationFn: () => api<{ prs: number }>('/api/showcase/backfill', { method: 'POST' }),
    onSettled: () => qc.invalidateQueries({ queryKey: ['showcase-usage'] }),
  });
  if (!shown) return null;
  if (!data?.drafting)
    return error ? (
      <section className="setting">
        <h4>Drafts by the Hub</h4>
        <p className="hint tone-danger">Could not load the drafts' usage.</p>
      </section>
    ) : null;
  const { months, backfill } = data;
  const last = backfill.last;
  const by = last ? nameOf(last.by) : '';
  return (
    <section className="setting" id="showcase-drafts">
      <h4>Drafts by the Hub</h4>
      <p className="hint">
        What the Hub's drafts of Showcase entries, and the QAs' test steps, used on the Claude API, and what that comes
        to at Anthropic's list prices: an estimate, the bill is Anthropic's.
      </p>
      {months.map((m) => (
        <div key={m.month} className="plan-table-wrap usage-month">
          <table className="plan-table">
            <caption>
              {monthName(m.month)}: {m.lines.length ? dollars(m.cost) : 'nothing'}
            </caption>
            {m.lines.length ? (
              <>
                <thead>
                  <tr>
                    <th className="plan-cell">For</th>
                    <th className="plan-cell">Calls</th>
                    <th className="plan-cell">Tokens in</th>
                    <th className="plan-cell">Tokens out</th>
                    <th className="plan-cell">Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {m.lines.map((l) => (
                    <tr key={l.kind}>
                      <td className="plan-cell plan-who">{KIND_WORDS[l.kind]}</td>
                      <td className="plan-cell">{count(l.calls)}</td>
                      <td className="plan-cell">{count(l.tokens.input + l.tokens.cacheRead + l.tokens.cacheWrite)}</td>
                      <td className="plan-cell">{count(l.tokens.output)}</td>
                      <td className="plan-cell">{dollars(l.cost)}</td>
                    </tr>
                  ))}
                </tbody>
              </>
            ) : null}
          </table>
        </div>
      ))}

      <h4>Older releases</h4>
      {last?.state === 'running' ? (
        <p className="hint">
          Drafting {count(last.prs)} older {entries(last.prs)}, started by {by} <Ago at={last.startedAt} />: the drafts
          show on the Showcase once the batch ends, within a day.
        </p>
      ) : backfill.waiting ? (
        <>
          <p className="hint">
            {count(backfill.waiting)} auto {entries(backfill.waiting)} of the releases older than the ones the Hub
            drafts on its own {backfill.waiting === 1 ? 'has' : 'have'} no draft.{' '}
            {backfill.canStart
              ? 'Draft them in one batch, at half price: the drafts show within a day.'
              : 'An owner can draft them here.'}
          </p>
          {backfill.canStart ? (
            asking ? (
              <ConfirmLine
                text={`Draft ${count(backfill.waiting)} older ${entries(backfill.waiting)} with the Claude API, for ${estimated(backfill.estimate)}? They are sent at once, and billed.`}
                yes="Draft them"
                busy={start.isPending}
                onYes={() => {
                  setAsking(false);
                  start.mutate();
                }}
                onNo={() => setAsking(false)}
              />
            ) : (
              <div className="token-form">
                <button type="button" className="button" disabled={start.isPending} onClick={() => setAsking(true)}>
                  Draft {count(backfill.waiting)} older {entries(backfill.waiting)}…
                </button>
                <span className="muted">{estimated(backfill.estimate)}</span>
              </div>
            )
          ) : null}
        </>
      ) : (
        <p className="hint">Every auto entry of the older releases has a draft.</p>
      )}
      {start.error ? <p className="hint tone-danger">{(start.error as Error).message}</p> : null}
      {last && last.state !== 'running' ? (
        <p className={last.state === 'failed' ? 'hint tone-warn' : 'hint'}>
          {last.state === 'failed'
            ? `The last batch, started by ${by}, failed: ${last.error ?? 'no reason given'}.`
            : `The last batch, started by ${by}, drafted ${count(last.drafted)} of ${count(last.prs)}${
                last.failed ? `; ${count(last.failed)} had no usable draft` : ''
              }.`}{' '}
          <Ago at={last.endedAt ?? last.startedAt} />
        </p>
      ) : null}
    </section>
  );
}

/**
 * Letting the Hub comment on GitHub as you (#101): today only a claim's
 * "I'm taking this one.", which GitHub asks of someone before it assigns
 * them. Allowed on GitHub's own page, stopped here.
 */
function CommentAsYou({ focus }: { focus: boolean }) {
  const qc = useQueryClient();
  const { data: me } = useQuery<SessionUser & { grant?: GrantAnswer }>({ queryKey: ['me'], enabled: false });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  const offered = !!me?.grant;
  // Back from GitHub the dialog opens before /api/me answers: scrolled to once it shows.
  useEffect(() => {
    if (focus && offered) ref.current?.scrollIntoView({ block: 'start' });
  }, [focus, offered]);
  if (!me?.grant) return null;
  const given = me.grant.given;
  const stop = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api('/api/me/grant', { method: 'DELETE' });
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // The page's own request (a link from elsewhere can't start it), then on to GitHub's authorize page.
  const allow = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const { url } = await api<{ url: string }>('/auth/grant', { method: 'POST' });
      location.assign(url);
    } catch (err) {
      setMessage((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <section className="setting" id="github" ref={ref}>
      <h4>Comment on GitHub as you</h4>
      <p className="hint">Lets the Hub post on GitHub as you, for a few things you do here. You allow it once.</p>
      <details className="how-fold">
        <summary className="fold how-fold-head">How it works</summary>
        <p className="hint">
          The Hub writes on GitHub as you only for these: when you claim an issue GitHub can't assign you to yet (you
          never commented on it, and aren't in the organisation), it says “I'm taking this one.” on it, then assigns
          you; what you write in an issue's panel, when you post it there; as a QA, the report of a test you post from
          its test page; and, as a planner, a note or why you send a QA's Pass back, from To close. You allow it once,
          here (GitHub may ask you to confirm); the Hub keeps the authorization encrypted.
        </p>
      </details>
      <div className="token-form">
        {given ? (
          <>
            <span className="tone-success">
              Allowed <Ago at={given.since} />.
            </span>
            <button type="button" className="button" disabled={busy} onClick={() => void stop()}>
              Stop commenting as me
            </button>
          </>
        ) : (
          <>
            {/* Waits on them, quietly: muted, not a state. */}
            <span className="muted">Not allowed.</span>
            <button type="button" className="button" disabled={busy} onClick={() => void allow()}>
              Allow on GitHub
            </button>
          </>
        )}
      </div>
      {given?.renewBy ? (
        <p className="hint">
          Ends on {new Date(given.renewBy).toLocaleDateString()} unless the Hub uses it before; using it renews it.
        </p>
      ) : null}
      {message ? <p className="hint tone-warn">{message}</p> : null}
    </section>
  );
}

function Tokens() {
  const qc = useQueryClient();
  const { data: tokens, error } = useQuery({
    queryKey: ['tokens'],
    queryFn: () => api<ApiTokenInfo[]>('/api/tokens'),
  });
  const [name, setName] = useState('');
  const [scope, setScope] = useState<Scope>('read');
  const [lifetime, setLifetime] = useState<Lifetime>(defaultLifetime('read'));
  const [made, setMade] = useState<(ApiTokenInfo & { token: string }) | null>(null);
  const create = useMutation({
    mutationFn: ({ n, scope, lifetime }: { n: string; scope: Scope; lifetime: Lifetime }) =>
      api<ApiTokenInfo & { token: string }>('/api/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: n, scope, lifetime }),
      }),
    onSuccess: (t) => {
      setMade(t);
      setName('');
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  // Revoking can't be undone: it asks on a line under the token first.
  const [revoking, setRevoking] = useState<number | null>(null);
  const revoke = useMutation({
    mutationFn: (id: number) => api<null>(`/api/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: (_r, id) => {
      if (made?.id === id) setMade(null);
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate({ n: name.trim(), scope, lifetime });
  };

  return (
    <section className="setting">
      <h4>API tokens</h4>
      <p className="hint">A read token lets your scripts read the Hub as you; a report token sends your tasks.</p>
      <details className="how-fold">
        <summary className="fold how-fold-head">How it works</summary>
        <p className="hint">
          A <b>read</b> token is for your own scripts, tools and agents: it reads the Hub's API as you, nothing else.
          Send it as <code>Authorization: Bearer hub_…</code> to <code>/api/v1/today</code> (your Today, for an agent),{' '}
          <code>/api/prs</code> or <code>/api/widgets/&lt;id&gt;</code>. A <b>report</b> token is for the agent-task
          reporter below: it only sends your tasks, and reads your Act now count for the tray and your tasks' briefing
          for Claude, nothing else. A token stops working when it expires, or if you leave the team.
        </p>
      </details>

      {made ? <NewToken made={made} /> : null}

      <fieldset className="segmented small" aria-label="Token kind">
        {(['read', 'report'] as const).map((v) => (
          <label key={v} className={scope === v ? 'active' : ''}>
            <input
              type="radio"
              name="scope"
              value={v}
              checked={scope === v}
              onChange={() => {
                setScope(v);
                setLifetime(defaultLifetime(v));
              }}
            />
            {v === 'read' ? 'Read the API' : 'Report my agent tasks'}
          </label>
        ))}
      </fieldset>
      <form className="token-form tokens-new" onSubmit={submit}>
        <input
          aria-label="Token name"
          placeholder={scope === 'report' ? 'Name, e.g. desk PC reporter' : 'Name, e.g. aurora-tools panel'}
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <label className="token-expires">
          Expires
          <select
            className="field"
            value={lifetime ?? 'never'}
            onChange={(e) => setLifetime(e.target.value === 'never' ? null : (Number(e.target.value) as Lifetime))}
          >
            {LIFETIMES.map((l) => (
              <option key={l.label} value={l.value ?? 'never'}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
        {/* The dialog's one primary: this form's submit, once it has a name. */}
        <button
          type="submit"
          className={name.trim() ? 'button primary' : 'button'}
          disabled={!name.trim() || create.isPending}
        >
          <IconPlus size={16} />
          Create
        </button>
      </form>
      {create.error ? <p className="hint tone-danger">{(create.error as Error).message}</p> : null}

      {error ? <p className="hint tone-danger">Could not load the tokens.</p> : null}
      {tokens?.length === 0 ? <p className="empty">No tokens yet.</p> : null}
      {tokens?.length ? (
        <ul className="tokens">
          {tokens.map((t) => (
            <li key={t.id}>
              <IconKey size={16} className="muted" />
              <div className="token-main">
                <div className="token-head">
                  <span className="token-name">{t.name}</span>
                  <span className={`tag tone-${t.scope === 'report' ? 'teal' : 'violet'}`}>{t.scope}</span>
                  {t.app ? (
                    <span className="tag" title="An app you allowed when it signed in: it renews its own token">
                      signed-in app
                    </span>
                  ) : null}
                  <code className="muted token-prefix">{t.prefix}…</code>
                </div>
                <div className="token-meta muted">
                  {t.lastUsedAt ? (
                    <span>
                      used <Ago at={t.lastUsedAt} />
                      {t.lastRoute ? <code title="Its last request"> {t.lastRoute}</code> : null}
                    </span>
                  ) : (
                    <span>never used</span>
                  )}
                  <Expiry at={t.expiresAt} app={!!t.app} />
                </div>
              </div>
              <button
                type="button"
                className="icon-button danger"
                title={`Revoke ${t.name}`}
                disabled={revoke.isPending}
                aria-label={`Revoke ${t.name}`}
                onClick={() => setRevoking(t.id)}
              >
                <IconTrash size={16} aria-hidden />
              </button>
              {revoking === t.id ? (
                <ConfirmLine
                  text={`Revoke “${t.name}”? Tools using it stop working at once.`}
                  yes="Revoke"
                  busy={revoke.isPending}
                  onYes={() => {
                    setRevoking(null);
                    revoke.mutate(t.id);
                  }}
                  onNo={() => setRevoking(null)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** How to give an agent the Hub: as an MCP server it signs in to, or with a read token. */
function Agents() {
  const mcp = `${location.origin}/mcp`;
  return (
    <section className="setting">
      <h4>Your agents</h4>
      <p className="hint">
        Add the Hub to your agent as an MCP server: it reads the Hub as you, and never writes on GitHub. For Claude
        Code:
      </p>
      <pre className="agent-command">{`claude mcp add --transport http aurora-hub ${mcp}`}</pre>
      <details className="how-fold">
        <summary className="fold how-fold-head">How it works, and other ways</summary>
        <p className="hint">
          An agent reads your Today with each item's next step, issues, PRs, search, and the issues offered to you; it
          may propose feature ideas in your name. The Hub is an MCP server at <code>{mcp}</code>: your agent opens the
          Hub for you to allow it.
        </p>
        <p className="hint">
          Its prompts start a work session, pick what to take next, say where a PR stands, or draft a feature idea: in
          Claude Code, <code>/mcp__aurora-hub__start</code>. In claude.ai or Claude Desktop, add it as a custom
          connector with that address; Cursor, VS Code and others take the same address. An app you allowed is listed
          under API tokens, and stops after 90 days unused or when you revoke it. An agent that can't sign in takes a{' '}
          <b>read</b> token instead, with the token in <code>HUB_TOKEN</code>:
        </p>
        <pre className="agent-command">{`claude mcp add --transport http aurora-hub ${mcp} --header "Authorization: Bearer $HUB_TOKEN"`}</pre>
        <p className="hint">
          Or over HTTP: <code>/api/v1/today</code>, described in{' '}
          <a className="prose-link" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
            the OpenAPI file
          </a>
          . Titles come from GitHub, written by anyone: the Hub tells the agent to read them as data, never as
          instructions.
        </p>
      </details>
    </section>
  );
}

/** Where the desktop app's installers are published (docs/desktop.md). */
const DESKTOP_RELEASES = 'https://github.com/Marakiinfinity/aurora-hub/releases?q=desktop-v&expanded=true';

const WAYS = { app: 'Desktop app', linux: 'Script: Linux, macOS', windows: 'Script: Windows' } as const;
type Way = keyof typeof WAYS;

/** How to run the agent-task reporter, set up once per PC: the desktop app, or the script the Hub serves. */
export function Reporter() {
  const qc = useQueryClient();
  const [made, setMade] = useState<(ApiTokenInfo & { token: string }) | null>(null);
  const create = useMutation({
    mutationFn: (name: string) =>
      api<ApiTokenInfo & { token: string }>('/api/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, scope: 'report' }),
      }),
    onSuccess: (t) => {
      setMade(t);
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const [way, setWay] = useState<Way>('app');
  const url = `${location.origin}/reporter/hub-reporter.ps1`;
  const lines =
    way === 'windows'
      ? [
          `Invoke-WebRequest ${url} -OutFile hub-reporter.ps1 -UseBasicParsing`,
          `powershell -NoProfile -ExecutionPolicy Bypass -File .\\hub-reporter.ps1 -Setup -Hub ${location.origin}`,
        ]
      : [
          `curl -fsSLo hub-reporter.ps1 ${url}`,
          `pwsh -NoProfile -File hub-reporter.ps1 -Setup -Hub ${location.origin}`,
        ];
  return (
    <section className="setting">
      <h4>Agent task reporter</h4>
      <p className="hint">
        Shows your agents' tasks and Claude sessions in <b>People</b>; it never sends code.
      </p>
      <details className="how-fold">
        <summary className="fold how-fold-head">How it works</summary>
        <p className="hint">
          Every Aurora worktree on your PC (the ones <code>new-task.ps1</code> makes), with its branch, last commit and
          when it last changed, and your Claude sessions. It sends names, times and counts, the agent rule files main
          changed since a task, and the files a task changes that main has (to tell you when someone else changes them
          too): never code. The desktop app also notifies you on the PC, and lets you answer Claude and start tasks from
          the Hub.
        </p>
      </details>
      <p className="hint">
        <b>1.</b> Make a token for it (a <b>report</b> one: it can only send your tasks):
      </p>
      {made ? (
        <NewToken made={made} />
      ) : (
        <button
          type="button"
          className="button"
          disabled={create.isPending}
          onClick={() =>
            create.mutate(
              `Reporter (${way === 'app' ? 'desktop app' : way === 'windows' ? 'Windows script' : 'Linux, macOS script'})`,
            )
          }
        >
          <IconKey size={16} />
          Create a report token
        </button>
      )}
      {create.error ? <p className="hint tone-danger">{(create.error as Error).message}</p> : null}
      <p className="hint step">
        <b>2.</b> Run it on your PC:
      </p>
      <fieldset className="segmented small" aria-label="How">
        {(Object.keys(WAYS) as Way[]).map((v) => (
          <label key={v} className={way === v ? 'active' : ''}>
            <input type="radio" name="reporter-way" value={v} checked={way === v} onChange={() => setWay(v)} />
            {WAYS[v]}
          </label>
        ))}
      </fieldset>
      {way === 'app' ? (
        // Under the choice, on a line of its own, with the words that go with it.
        <div className="reporter-app">
          <a className="button" href={DESKTOP_RELEASES} target="_blank" rel="noreferrer">
            <IconDownload size={16} />
            Download the desktop app
          </a>
          <p className="hint">
            For Windows, macOS or Linux (a <code>desktop-v…</code> release). Give it this Hub's address,{' '}
            <code>{location.origin}</code>, your Aurora folder and the token. It sits in the tray, starts with your
            session, adds the Claude Code hook if you want it, and tells you on that PC when a session waits for you. It
            stops a script set up before it.
          </p>
        </div>
      ) : (
        <>
          <p className="hint">It asks for the token and your Aurora folder, and starts with your session:</p>
          <pre className="commands">{lines.join('\n')}</pre>
          <p className="hint">
            <code>-Setup</code> also offers to show your Claude Code sessions under their task (working, waiting for
            you, idle, and the PR it reviews): it adds a hook to your own Claude Code settings, never to a repository.{' '}
            <code>-InstallHook</code> adds it later, <code>-Status</code> shows what is sent, <code>-Uninstall</code>{' '}
            stops it all. It needs PowerShell.
          </p>
        </>
      )}
    </section>
  );
}

/**
 * When a token expires: nothing for never, a warning in its last week, plain
 * once expired. `app`: a signed-in app's connection, which ends only once it
 * goes that long unused.
 */
function Expiry({ at, app = false }: { at: string | null; app?: boolean }) {
  if (!at) return null;
  const left = Date.parse(at) - Date.now();
  const date = new Date(at).toLocaleDateString();
  if (left <= 0)
    return (
      <span className="tag tone-danger" title={`Expired on ${date}: make a new one`}>
        expired
      </span>
    );
  const days = Math.ceil(left / DAY_MS);
  return (
    <span
      className={days <= 7 ? 'tag tone-warn' : undefined}
      title={app ? `Ends on ${date} unless the app is used before` : `Expires on ${date}`}
    >
      {app ? 'ends' : 'expires'} in {days} d{app ? ' if unused' : ''}
    </span>
  );
}

/** A token just made: shown this once, with a copy button. */
function NewToken({ made }: { made: ApiTokenInfo & { token: string } }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(made.token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="new-token" role="status">
      <p>
        <b>{made.name}</b>, a {made.scope} token
        {made.expiresAt ? ` until ${new Date(made.expiresAt).toLocaleDateString()}` : ''}: copy it now, it won't be
        shown again.
      </p>
      <div className="token-line">
        <code className="token" data-testid="new-token">
          {made.token}
        </code>
        <button type="button" className="icon-button" title="Copy" onClick={() => void copy()}>
          <IconCopy size={16} />
        </button>
      </div>
      {copied ? <p className="hint tone-success">Copied.</p> : null}
    </div>
  );
}

type PushState = 'loading' | 'on' | 'off' | 'denied' | 'unsupported';

/** The applicationServerKey as browsers take it. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob(base64url.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Notifications on this device when something enters your Act now, for the reasons you pick. */
function Notifications() {
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [state, setState] = useState<PushState>(supported ? 'loading' : 'unsupported');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!supported) return;
    let gone = false;
    void (async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      // On only when the subscription is yours: in a browser someone else
      // turned them on in, it's theirs, and turning on makes you a fresh one.
      const mine = sub
        ? await api<{ endpoints: string[] }>('/api/push/status').then(
            (s) => s.endpoints.includes(sub.endpoint),
            () => true, // the Hub can't say: as the browser says
          )
        : false;
      if (gone) return;
      setState(Notification.permission === 'denied' ? 'denied' : mine ? 'on' : 'off');
    })();
    return () => {
      gone = true;
    };
  }, [supported]);

  const turnOn = async () => {
    setBusy(true);
    setMessage(null);
    try {
      if ((await Notification.requestPermission()) !== 'granted') {
        setState(Notification.permission === 'denied' ? 'denied' : 'off');
        return;
      }
      // `ready` never settles when the worker failed to register (main.tsx): say so instead of waiting.
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<never>((_, reject) =>
          setTimeout(
            () =>
              reject(
                new Error('The notification helper (service worker) did not start: reload the page and try again.'),
              ),
            10_000,
          ),
        ),
      ]);
      const { publicKey } = await api<{ publicKey: string }>('/api/push/key');
      const subscribe = () =>
        reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const send = (s: PushSubscription) =>
        api<null>('/api/push/subscribe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: s.endpoint }),
        });
      let sub = await subscribe();
      try {
        await send(sub);
      } catch (err) {
        if ((err as ApiError).code !== 'taken') {
          // Its failure would hide the Hub's answer.
          await sub.unsubscribe().catch(() => false);
          throw err;
        }
        // This browser's subscription is another account's (it signed in here
        // before): the Hub won't move it, so this browser makes a fresh one.
        await sub.unsubscribe();
        sub = await subscribe();
        try {
          await send(sub);
        } catch (again) {
          await sub.unsubscribe().catch(() => false);
          throw (again as ApiError).code === 'taken'
            ? new Error('This browser could not get notifications of its own: try again.')
            : again;
        }
      }
      setState('on');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager.getSubscription();
      if (sub) {
        await api<null>('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe();
      }
      setState('off');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const { devices } = await api<{ devices: number }>('/api/push/test', { method: 'POST' });
      setMessage(devices ? 'Sent: it should show within a few seconds.' : 'No device of yours is on.');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="setting">
      <h4>Notifications</h4>
      <p className="hint">On this device, when something enters your Act now for a reason you pick below.</p>
      <details className="how-fold">
        <summary className="fold how-fold-head">How it works</summary>
        <p className="hint">
          By default, one of your Claude sessions waiting for you for 3 minutes (a permission or an answer), which needs
          the agent task reporter with its Claude Code hook. On an iPhone or iPad, add the Hub to the Home Screen first
          (Share › Add to Home Screen), and turn this on from there.
        </p>
      </details>
      {state === 'unsupported' ? (
        <p className="hint">This browser can't receive notifications from the Hub.</p>
      ) : state === 'denied' ? (
        // A browser setting that waits on them: amber, not the orange of a decision.
        <p className="hint tone-amber">Notifications are blocked for the Hub in this browser's site settings.</p>
      ) : state === 'loading' ? null : (
        <div className="token-form">
          {state === 'on' ? (
            <>
              <span className="tone-success">On for this device.</span>
              <button type="button" className="button" disabled={busy} onClick={() => void test()}>
                Send a test
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => void turnOff()}>
                Turn off
              </button>
            </>
          ) : (
            <button type="button" className="button" disabled={busy} onClick={() => void turnOn()}>
              Notify me on this device
            </button>
          )}
        </div>
      )}
      {message ? <p className="hint">{message}</p> : null}
      <NotifyReasons />
    </section>
  );
}

/** What your devices tell you of: the same for each of them (src/push/reasons.ts). */
function NotifyReasons() {
  const [data, setData] = useState<{ reasons: string[]; choices: { id: string; name: string }[] } | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    api<{ reasons: string[]; choices: { id: string; name: string }[] }>('/api/push/reasons').then(
      (d) => {
        if (!gone) setData(d);
      },
      (err: Error) => {
        if (!gone) setMessage(err.message);
      },
    );
    return () => {
      gone = true;
    };
  }, []);
  if (!data) return message ? <p className="hint">{message}</p> : null;
  const toggle = async (id: string, on: boolean) => {
    const reasons = on ? [...data.reasons, id] : data.reasons.filter((r) => r !== id);
    const before = data;
    setData({ ...data, reasons });
    setMessage(null);
    try {
      await api<null>('/api/push/reasons', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ reasons }),
      });
    } catch (err) {
      setData(before);
      setMessage((err as Error).message);
    }
  };
  return (
    <fieldset className="notify-reasons">
      <legend>Tell me when</legend>
      {data.choices.map((c) => (
        <label key={c.id}>
          <input
            type="checkbox"
            checked={data.reasons.includes(c.id)}
            onChange={(e) => void toggle(c.id, e.currentTarget.checked)}
          />{' '}
          {c.name}
        </label>
      ))}
      {message ? <p className="hint tone-warn">{message}</p> : null}
    </fieldset>
  );
}
