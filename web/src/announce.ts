// Says what arrives on a page live to screen readers, politely: a row pushed into a list
// (web/src/WorkRow.tsx useArrival) is read out once, rows arriving together in one sentence.

let region: HTMLElement | null = null;
let pending: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/** Rows that arrive within this of each other are said together. */
const GATHER_MS = 400;

function regionOf(): HTMLElement {
  if (region?.isConnected) return region;
  region = document.createElement('div');
  region.className = 'visually-hidden';
  region.setAttribute('role', 'status');
  region.setAttribute('aria-live', 'polite');
  document.body.append(region);
  return region;
}

/** Announces `title`, a row that just arrived. */
export function announceArrival(title: string) {
  pending.push(title);
  // The region in the page before its words: one created and filled at once is often not read.
  regionOf();
  if (timer) return;
  timer = setTimeout(() => {
    const said = pending.length === 1 ? `New: ${pending[0]}` : `${pending.length} new: ${pending.join('; ')}`;
    pending = [];
    timer = null;
    regionOf().textContent = said;
  }, GATHER_MS);
}

/** Says `text` once, politely: what a change did where the thing it changed has gone (a PC forgotten). */
export function announce(text: string) {
  // As above: the region in the page before its words.
  regionOf();
  setTimeout(() => {
    regionOf().textContent = text;
  }, GATHER_MS);
}
