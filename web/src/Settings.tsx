// Settings: the theme, and the personal API tokens for scripts and tools.

import {
  IconCopyFilled,
  IconDeviceDesktopFilled,
  IconKeyFilled,
  IconMoonFilled,
  IconPlus,
  IconSunFilled,
  IconTrashFilled,
  IconX,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Ago } from './time';
import type { ApiTokenInfo } from './types';

type ThemeChoice = 'system' | 'dark' | 'light';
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
function saveTheme(choice: ThemeChoice) {
  try {
    if (choice === 'system') localStorage.removeItem(THEME_KEY);
    else localStorage.setItem(THEME_KEY, choice);
  } catch {
    // Storage blocked: the choice lasts until the page closes.
    document.documentElement.dataset.theme =
      choice === 'system' ? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark') : choice;
  }
  dispatchEvent(new Event('hub-theme'));
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init);
  if (r.status === 401) location.assign('/signin');
  if (!r.ok) throw new Error(((await r.json().catch(() => null)) as { error?: string } | null)?.error ?? `${r.status}`);
  return (r.status === 204 ? null : await r.json()) as T;
}

export function Settings({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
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
    <dialog ref={ref} className="dialog" aria-labelledby="settings-title" onClose={onClose}>
      {open ? (
        <div className="dialog-body">
          <header className="dialog-head">
            <h2 id="settings-title">Settings</h2>
            <button type="button" className="icon-button" title="Close" onClick={onClose}>
              <IconX size={18} />
            </button>
          </header>
          <ThemePicker />
          <Tokens />
        </div>
      ) : null}
    </dialog>
  );
}

function ThemePicker() {
  const [choice, setChoice] = useState<ThemeChoice>(savedTheme);
  const options: { value: ThemeChoice; label: string; icon: React.ReactNode }[] = [
    { value: 'system', label: 'System', icon: <IconDeviceDesktopFilled size={16} /> },
    { value: 'dark', label: 'Dark', icon: <IconMoonFilled size={16} /> },
    { value: 'light', label: 'Light', icon: <IconSunFilled size={16} /> },
  ];
  return (
    <section className="setting">
      <h3 id="theme-label">Theme</h3>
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

function Tokens() {
  const qc = useQueryClient();
  const { data: tokens, error } = useQuery({
    queryKey: ['tokens'],
    queryFn: () => api<ApiTokenInfo[]>('/api/tokens'),
  });
  const [name, setName] = useState('');
  const [made, setMade] = useState<(ApiTokenInfo & { token: string }) | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: (n: string) =>
      api<ApiTokenInfo & { token: string }>('/api/tokens', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: n }),
      }),
    onSuccess: (t) => {
      setMade(t);
      setCopied(false);
      setName('');
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: number) => api<null>(`/api/tokens/${id}`, { method: 'DELETE' }),
    onSuccess: (_r, id) => {
      if (made?.id === id) setMade(null);
      void qc.invalidateQueries({ queryKey: ['tokens'] });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) create.mutate(name.trim());
  };
  const copy = async (token: string) => {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="setting">
      <h3>API tokens</h3>
      <p className="hint">
        For your own scripts and tools: a token reads the Hub's API as you, nothing else. Send it as{' '}
        <code>Authorization: Bearer hub_…</code> to <code>/api/prs</code>, <code>/api/me/queue</code> or{' '}
        <code>/api/widgets/&lt;id&gt;</code>. It stops working if you leave the team.
      </p>

      {made ? (
        <div className="new-token" role="status">
          <p>
            <b>{made.name}</b>: copy it now, it won't be shown again.
          </p>
          <div className="token-line">
            <code className="token" data-testid="new-token">
              {made.token}
            </code>
            <button type="button" className="icon-button" title="Copy" onClick={() => void copy(made.token)}>
              <IconCopyFilled size={16} />
            </button>
          </div>
          {copied ? <p className="hint tone-success">Copied.</p> : null}
        </div>
      ) : null}

      <form className="token-form" onSubmit={submit}>
        <input
          aria-label="Token name"
          placeholder="Name, e.g. aurora-tools panel"
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="button primary" disabled={!name.trim() || create.isPending}>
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
              <IconKeyFilled size={16} className="muted" />
              <span className="token-name">{t.name}</span>
              <code className="muted">{t.prefix}…</code>
              <span className="muted token-used">
                {t.lastUsedAt ? (
                  <>
                    used <Ago at={t.lastUsedAt} />
                  </>
                ) : (
                  'never used'
                )}
              </span>
              <button
                type="button"
                className="icon-button danger"
                title={`Revoke ${t.name}`}
                disabled={revoke.isPending}
                onClick={() => {
                  if (confirm(`Revoke "${t.name}"? Tools using it stop working at once.`)) revoke.mutate(t.id);
                }}
              >
                <IconTrashFilled size={16} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
