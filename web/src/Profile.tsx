// Setting someone's Hub name and custom role (docs/access.md, "Nicknames and
// custom roles"): the Nickname and Custom Role sections of a person's sheet
// on the Team page (a planner), and the Nickname of Settings (anyone, their
// own). Saved when the field is left or Enter pressed; Clear removes it.

import { IconChevronDown, IconSearch } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { BADGE_ICONS, type CustomRole, iconMatches, MAX_CUSTOM_ROLE, MAX_NICKNAME } from '../../src/domain/people';
import { refreshNames, useBadgeIcons, useProfiles } from './names';
import { put } from './Priorities';

/** Saves a nickname, and reads everyone's names again once it is. */
function useSaveNickname(login: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nickname: string | null) => put(`/api/profiles/${encodeURIComponent(login)}/nickname`, { nickname }),
    onSuccess: () => refreshNames(qc),
  });
}

/**
 * A nickname's field: what they are called now, saved when it changes. In a
 * person's sheet (`sheet`) a grouped row; in Settings, the setting's own.
 */
export function NicknameField({ login, sheet = false }: { login: string; sheet?: boolean }) {
  const { profileOf } = useProfiles();
  const saved = profileOf(login)?.nickname ?? '';
  const [typed, setTyped] = useState<string | null>(null);
  const save = useSaveNickname(login);
  const text = typed ?? saved;
  const commit = (e?: FormEvent) => {
    e?.preventDefault();
    if (typed === null || typed.trim() === saved) return setTyped(null);
    save.mutate(typed.trim() || null, { onSuccess: () => setTyped(null) });
  };
  const field = (
    <form className={sheet ? 'group-row token-form' : 'token-form'} onSubmit={commit}>
      <input
        aria-label={sheet ? `${login}'s nickname` : 'Your nickname'}
        placeholder={login}
        maxLength={MAX_NICKNAME}
        value={text}
        disabled={save.isPending}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={() => commit()}
      />
      {saved ? (
        <button
          type="button"
          className="button"
          disabled={save.isPending}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => save.mutate(null, { onSuccess: () => setTyped(null) })}
        >
          Clear
        </button>
      ) : null}
    </form>
  );
  const error = save.error ? <p className="hint tone-danger">{save.error.message}</p> : null;
  if (!sheet)
    return (
      <>
        {field}
        {error}
      </>
    );
  const id = `nickname-${login.toLowerCase()}`;
  return (
    <section className="sheet-section" aria-labelledby={id}>
      <h3 id={id}>Nickname</h3>
      <div className="group-list">{field}</div>
      {error}
      <p className="sheet-caption">Only shown on the Hub. GitHub keeps @{login}.</p>
    </section>
  );
}

/** A person's custom role, in their sheet: its words, its icon (a searchable picker), Clear. A planner's. */
export function CustomRoleField({ login }: { login: string }) {
  const qc = useQueryClient();
  const { profileOf } = useProfiles();
  const saved = profileOf(login)?.customRole ?? null;
  const [typed, setTyped] = useState<string | null>(null);
  const [icon, setIcon] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [query, setQuery] = useState('');
  const icons = useBadgeIcons();
  const save = useMutation({
    mutationFn: (customRole: CustomRole | null) =>
      put(`/api/profiles/${encodeURIComponent(login)}/custom-role`, { customRole }),
    onSuccess: () => {
      setTyped(null);
      setIcon(null);
      return refreshNames(qc);
    },
  });
  const text = typed ?? saved?.text ?? '';
  const chosen = icon ?? saved?.icon ?? 'briefcase';
  const commit = (next: { text?: string; icon?: string }) => {
    const words = (next.text ?? text).trim();
    const pick = next.icon ?? chosen;
    if (!words) {
      // An icon alone is no role: kept for when words come.
      if (saved && next.text !== undefined) save.mutate(null);
      return;
    }
    if (words === saved?.text && pick === saved?.icon) return;
    save.mutate({ text: words, icon: pick });
  };
  const Chosen = icons?.[chosen];
  const shown = BADGE_ICONS.filter((i) => iconMatches(i, query));
  const id = `custom-role-${login.toLowerCase()}`;
  return (
    <section className="sheet-section" aria-labelledby={id}>
      <h3 id={id}>Custom Role</h3>
      <div className="group-list">
        <form
          className="group-row token-form"
          onSubmit={(e) => {
            e.preventDefault();
            commit({ text });
          }}
        >
          <button
            type="button"
            className="button icon-pick"
            aria-label="Role Icon"
            aria-expanded={picking}
            title={chosen}
            onClick={() => setPicking(!picking)}
          >
            {Chosen ? <Chosen size={18} aria-hidden /> : <span className="custom-role-blank" aria-hidden />}
            <IconChevronDown size={14} aria-hidden />
          </button>
          <input
            aria-label={`${login}'s custom role`}
            placeholder="Optional"
            maxLength={MAX_CUSTOM_ROLE}
            value={text}
            disabled={save.isPending}
            onChange={(e) => setTyped(e.target.value)}
            onBlur={() => commit({ text })}
          />
          {saved ? (
            <button
              type="button"
              className="button"
              disabled={save.isPending}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => save.mutate(null)}
            >
              Clear
            </button>
          ) : null}
        </form>
        {picking ? (
          <div className="group-row group-stack">
            <label className="team-search icon-search">
              <IconSearch size={16} aria-hidden />
              <input
                type="search"
                placeholder="Search Icons"
                aria-label="Search Icons"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <span className="group-line">
              {shown.length === BADGE_ICONS.length
                ? `${shown.length} icons`
                : `${shown.length} of ${BADGE_ICONS.length}`}
            </span>
            {shown.length ? (
              <div className="icon-grid" role="listbox" aria-label="Role Icon">
                {shown.map((i) => {
                  const I = icons?.[i.id];
                  return (
                    <button
                      key={i.id}
                      type="button"
                      role="option"
                      aria-selected={i.id === chosen}
                      aria-label={i.id.replace(/-/g, ' ')}
                      title={i.id.replace(/-/g, ' ')}
                      className={i.id === chosen ? 'icon-option active' : 'icon-option'}
                      onClick={() => {
                        setIcon(i.id);
                        setPicking(false);
                        commit({ icon: i.id });
                      }}
                    >
                      {I ? <I size={20} aria-hidden /> : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="empty">No Results</p>
            )}
          </div>
        ) : null}
      </div>
      {save.error ? <p className="hint tone-danger">{save.error.message}</p> : null}
      <p className="sheet-caption">Shown next to their roles.</p>
    </section>
  );
}
