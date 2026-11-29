// Masonry: a card goes under the shorter card above it instead of waiting for
// the tallest card of its row. The grid gets short rows and each card spans as
// many as its height needs; the grid's own auto-placement then puts it in the
// first free spot after the card before it, keeping the cards' order.

import { type RefObject, useLayoutEffect } from 'react';

// Small rows keep the gap under a card close to the grid's gap (at most ROW
// more); large enough that a tall one-column page stays far below the
// browsers' limit on grid lines (10,000 in Firefox).
const ROW = 4;

export function useMasonry(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const grid = ref.current;
    if (!grid || typeof ResizeObserver === 'undefined') return;
    const cards = () => [...grid.children].filter((c): c is HTMLElement => c instanceof HTMLElement);
    const gapOf = () => Number.parseFloat(getComputedStyle(grid).columnGap) || 0;
    let gap = gapOf();
    // The gap under a card is in its span.
    const setSpan = (card: HTMLElement, height: number) => {
      const span = `span ${Math.max(1, Math.ceil((height + gap) / ROW))}`;
      if (card.style.gridRowEnd !== span) card.style.gridRowEnd = span;
    };
    // The cards' sizes, not the grid's, are watched: a new span resizes the
    // grid, and watching that would loop. The size comes with each entry, so
    // setting a span doesn't force a layout before the next card is read.
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const card = entry.target;
        if (!(card instanceof HTMLElement) || card.parentElement !== grid) continue;
        setSpan(card, entry.borderBoxSize[0]?.blockSize ?? card.getBoundingClientRect().height);
      }
      // Only once the cards have their spans: short rows without them would
      // pile the cards on top of each other.
      grid.style.gridAutoRows = `${ROW}px`;
      grid.classList.add('masonry');
    });
    const watch = () => {
      ro.disconnect();
      for (const card of cards()) ro.observe(card, { box: 'border-box' });
    };
    watch();
    // Cards shown, hidden or moved in the layout.
    const mo = new MutationObserver(watch);
    mo.observe(grid, { childList: true });
    // A new gap (the phone layout) changes every span without resizing a card.
    const resized = () => {
      const next = gapOf();
      if (next === gap) return;
      gap = next;
      for (const card of cards()) setSpan(card, card.getBoundingClientRect().height);
    };
    window.addEventListener('resize', resized);
    // Settings' density changes the gap too (theme.js applies it on this event).
    const restyled = () => requestAnimationFrame(resized);
    window.addEventListener('hub-theme', restyled);
    return () => {
      window.removeEventListener('resize', resized);
      window.removeEventListener('hub-theme', restyled);
      mo.disconnect();
      ro.disconnect();
      grid.classList.remove('masonry');
      grid.style.removeProperty('grid-auto-rows');
      for (const card of cards()) card.style.removeProperty('grid-row-end');
    };
  }, [ref]);
}
