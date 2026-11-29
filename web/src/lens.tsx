// The shared filter on the page: one query (src/domain/lens.ts) narrowing the
// PRs of the dashboard's cards and of the Pull requests, People and Builds pages
// (web/src/nav.ts, `lens`), edited in the bar under the header and kept in the
// address (`?f=`).

import { IconFilter, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type LensPr, lensActive, lensMatches, lensUses, parseLens } from '../../src/domain/lens';
import { setLens, useLensText } from './route';
import type { PrView, SessionUser } from './types';

export function useLens() {
  const text = useLensText();
  // `author:me` is whoever is signed in: the header's query has it already.
  const { data: me } = useQuery<SessionUser>({ queryKey: ['me'], enabled: false });
  const parsed = parseLens(text, me?.login ?? null);
  // Until it has loaded, `me` names nobody: that filter waits rather than hide every PR.
  const query = me
    ? parsed
    : { ...parsed, filters: parsed.filters.filter((f) => !(f.key === 'author' && f.value === 'me')) };
  const active = lensActive(query);
  return {
    text,
    active,
    /** Filters the lens doesn't read: a PR row hasn't what they ask about. */
    ignored: query.filters.filter((f) => f.key !== 'kind' && !lensUses(f)).map((f) => f.raw),
    matches: (pr: LensPr) => !active || lensMatches(pr, query),
  };
}

/** The bar: shown while a filter is on, or once opened from the header. */
export function LensBar({ open, onClose, counts }: { open: boolean; onClose: () => void; counts: boolean }) {
  const lens = useLens();
  const [draft, setDraft] = useState(lens.text);
  // The filter changed elsewhere (Back, a link): the field follows. Not
  // while typing: the applied text is trimmed, the field keeps its spaces.
  useEffect(() => {
    setDraft((d) => (d.trim() === lens.text ? d : lens.text));
  }, [lens.text]);
  // Applied once typing pauses.
  useEffect(() => {
    if (draft.trim() === lens.text) return;
    const t = setTimeout(() => setLens(draft), 300);
    return () => clearTimeout(t);
  }, [draft, lens.text]);
  if (!open && !lens.text) return null;
  return (
    <div className="lens-bar">
      <IconFilter size={16} />
      <input
        // biome-ignore lint/a11y/noAutofocus: opened to be typed into.
        autoFocus={!lens.text}
        aria-label="Filter the PRs"
        placeholder="Filter the PRs: author:me label:render -is:draft, or words"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') setLens(draft);
          if (e.key === 'Escape') {
            setDraft('');
            setLens('');
            onClose();
          }
        }}
      />
      {lens.ignored.length ? (
        <span className="muted" title="The filter narrows PR rows: author, label, draft and words">
          {lens.ignored.join(' ')}: not used by the filter
        </span>
      ) : lens.active ? (
        <span className="muted">
          {counts ? 'PRs that match only' : "PRs that match only; the cards' counts are the whole team's"}
        </span>
      ) : null}
      <button
        type="button"
        className="icon-button"
        title="Clear the filter"
        onClick={() => {
          setDraft('');
          setLens('');
          onClose();
        }}
      >
        <IconX size={15} />
      </button>
    </div>
  );
}

/** Under a card's PRs: how many the filter left out, so a card that looks empty says why. */
export function LensLeftOut({ prs }: { prs: PrView[] }) {
  const lens = useLens();
  const hidden = prs.filter((pr) => !lens.matches(pr)).length;
  return hidden ? <p className="hint lens-hidden">{hidden} left out by the filter</p> : null;
}
