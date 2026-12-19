// Says what happens on a page live to screen readers, politely: a row pushed into a list
// (web/src/WorkRow.tsx useArrival) is read out once, rows arriving together in one sentence;
// so is what a change did where the thing it changed has gone (a PC forgotten).

import { readAgain, wordsOf } from './announceWords';

let region: HTMLElement | null = null;
let arrived: string[] = [];
let said: string[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
/** What comes within this of each other is said together. */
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

/** One sentence for all that came in GATHER_MS: two timers would each replace the other's words. */
function sayLater() {
  // The region in the page before its words: one created and filled at once is often not read.
  regionOf();
  if (timer) return;
  timer = setTimeout(() => {
    const words = wordsOf(said, arrived);
    said = [];
    arrived = [];
    timer = null;
    const to = regionOf();
    to.textContent = readAgain(to.textContent, words);
  }, GATHER_MS);
}

/** Announces `title`, a row that just arrived. */
export function announceArrival(title: string) {
  arrived.push(title);
  sayLater();
}

/** Says `text` once: what a change did where the thing it changed has gone (a PC forgotten). */
export function announce(text: string) {
  said.push(text);
  sayLater();
}
