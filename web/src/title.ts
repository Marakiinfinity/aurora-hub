// The tab title and the app icon's badge: each page names itself, and your
// Act now count (src/widgets/my-work.ts) leads, "(3) Today · Aurora Hub",
// and shows on the installed app's icon. Both clear at zero.

let page: string | null = null;
/** Unknown at first: the first count is always applied, so an icon's badge from a last visit is cleared. */
let count = -1;

function apply() {
  const base = page ? `${page} · Aurora Hub` : 'Aurora Hub';
  document.title = count > 0 ? `(${count}) ${base}` : base;
}

/** The page's own name, or null for the Hub's. */
export function setPageTitle(name: string | null) {
  page = name;
  apply();
}

/** Your Act now count, from My queue's model. */
export function setActCount(n: number) {
  if (n === count) return;
  count = n;
  apply();
  // Installed apps that support it (Chromium, Safari on the Home Screen); a browser tab has none.
  const nav = navigator as Navigator & {
    setAppBadge?: (n?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  void (n ? nav.setAppBadge?.(n) : nav.clearAppBadge?.())?.catch(() => undefined);
}
