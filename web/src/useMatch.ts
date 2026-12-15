// A media query's answer, kept up to date: for a page whose order changes
// with the screen's width, which CSS alone can't move between sections.

import { useEffect, useState } from 'react';

export function useMatch(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const on = () => setMatches(list.matches);
    on();
    list.addEventListener('change', on);
    return () => list.removeEventListener('change', on);
  }, [query]);
  return matches;
}
