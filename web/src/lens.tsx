// The shared filter: one query (src/domain/lens.ts) narrowing the PRs of the
// Pull requests, People and Builds pages (web/src/nav.ts, `lens`), edited in
// their filter bar (web/src/FilterBar.tsx), kept in the address (`?f=`) and
// while moving between them. `lane:` terms are Pull requests' own.

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { type LensPr, lensActive, lensMatches, lensUses, parseLens } from '../../src/domain/lens';
import { FilterBar } from './FilterBar';
import { setLens, useLensText, VIEW_APPLIED } from './route';
import type { PrView, SessionUser } from './types';

/** `lane:review`, `-lane:held`: Pull requests' own terms, by the pipeline's lanes (src/domain/pipeline.ts). */
const LANE_TERM = /(^|\s)(-?)lane:"?([a-z]*)"?(?=\s|$)/gi;
/** The lanes `lane:` knows (src/domain/pipeline.ts, and Pull requests' held). */
export const LANES = ['waiting', 'review', 'decision', 'founder', 'ready', 'queue', 'held'];

export function useLens() {
  const text = useLensText();
  // `author:me` is whoever is signed in: the header's query has it already.
  const { data: me } = useQuery<SessionUser>({ queryKey: ['me'], enabled: false });
  // The lanes are Pull requests' alone: taken out before the rest is read.
  // A bare `lane:` while typing is no term yet: taken out, not read as a word.
  const lanes = [...text.matchAll(LANE_TERM)]
    .map((m) => ({ not: m[2] === '-', value: (m[3] ?? '').toLowerCase(), raw: `${m[2]}lane:${m[3]}` }))
    .filter((l) => l.value);
  const parsed = parseLens(text.replace(LANE_TERM, ' '), me?.login ?? null);
  // Until it has loaded, `me` names nobody: that filter waits rather than hide every PR.
  const query = me
    ? parsed
    : { ...parsed, filters: parsed.filters.filter((f) => !(f.key === 'author' && f.value === 'me')) };
  const active = lensActive(query);
  return {
    text,
    active: active || lanes.length > 0,
    /** Filters the lens doesn't read: a PR row hasn't what they ask about. */
    ignored: query.filters.filter((f) => f.key !== 'kind' && !lensUses(f)).map((f) => f.raw),
    /** `lane:` terms, which Pull requests reads (a row's lane); the other pages don't. */
    lanes,
    matches: (pr: LensPr) => !active || lensMatches(pr, query),
    /** A lane against the `lane:` terms: each `lane:` one of them, no `-lane:`. */
    laneMatches: (lane: string) => {
      const yes = lanes.filter((l) => !l.not);
      return (!yes.length || yes.some((l) => l.value === lane)) && !lanes.some((l) => l.not && l.value === lane);
    },
  };
}

/** The filter's field: as typed, applied once typing pauses, following a change made elsewhere. */
export function useLensDraft(): [string, (v: string) => void] {
  const text = useLensText();
  const [draft, setDraft] = useState(text);
  // The filter changed elsewhere (Back, a link): the field follows. Not while typing: the
  // applied text is trimmed, the field keeps its spaces.
  useEffect(() => {
    setDraft((d) => (d.trim() === text ? d : text));
  }, [text]);
  // A saved view: what was being typed and not applied yet goes, rather than land on top of it.
  useEffect(() => {
    const reset = () => setDraft(new URLSearchParams(location.search).get('f') ?? '');
    addEventListener(VIEW_APPLIED, reset);
    return () => removeEventListener(VIEW_APPLIED, reset);
  }, []);
  useEffect(() => {
    if (draft.trim() === text) return;
    const t = setTimeout(() => setLens(draft), 300);
    return () => clearTimeout(t);
  }, [draft, text]);
  return [draft, setDraft];
}

/** Under a filter bar: what the filter didn't use on this page. */
export function lensNote(lens: ReturnType<typeof useLens>, readsLanes: boolean): string | null {
  const unused = [...lens.ignored, ...(readsLanes ? [] : lens.lanes.map((l) => l.raw))];
  const unknown = readsLanes ? lens.lanes.filter((l) => !LANES.includes(l.value)).map((l) => l.raw) : [];
  return (
    [
      unused.length ? `${unused.join(' ')}: not used here` : '',
      unknown.length ? `${unknown.join(' ')}: no such lane (${LANES.join(', ')})` : '',
    ]
      .filter(Boolean)
      .join('. ') || null
  );
}

/** The cards' pages' filter bar (People, Builds): the PRs of their cards, the address's `?f=`. */
export function CardsFilterBar() {
  const lens = useLens();
  const [draft, setDraft] = useLensDraft();
  return (
    <FilterBar
      label="Filter the PRs"
      text={draft}
      onText={setDraft}
      placeholder="Filter the PRs: author:me label:render -is:draft, or words"
      note={
        lensNote(lens, false) ?? (lens.active ? "PRs that match only; the cards' counts are the whole team's" : null)
      }
    />
  );
}

/** Under a card's PRs: how many the filter left out, so a card that looks empty says why. */
export function LensLeftOut({ prs }: { prs: PrView[] }) {
  const lens = useLens();
  const hidden = prs.filter((pr) => !lens.matches(pr)).length;
  return hidden ? <p className="hint lens-hidden">{hidden} left out by the filter</p> : null;
}
