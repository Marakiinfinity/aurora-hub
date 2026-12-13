// Sets data-theme on <html> before the first paint (loaded blocking in
// <head>): the choice saved in Settings ("dark", "light"), else the system's;
// and data-density ("compact", else none: comfortable). Settings writes
// localStorage["hub-theme"] and ["hub-density"], and fires a "hub-theme" event.
(() => {
  const media = matchMedia('(prefers-color-scheme: light)');
  const root = document.documentElement;
  // The theme last shown: a change of it is instant, its hover fades (style.css --ease) held back for a frame.
  let shown = null;
  const apply = () => {
    let choice = null;
    let density = null;
    let stored = true;
    try {
      choice = localStorage.getItem('hub-theme');
      density = localStorage.getItem('hub-density');
    } catch {
      // Storage blocked: Settings set the attributes itself, for this page; keep them.
      stored = false;
    }
    const theme =
      choice === 'light' || choice === 'dark'
        ? choice
        : !stored && root.dataset.themeChosen
          ? root.dataset.theme
          : media.matches
            ? 'light'
            : 'dark';
    if (shown && shown !== theme) {
      root.dataset.themeSwitch = '';
      requestAnimationFrame(() => requestAnimationFrame(() => delete root.dataset.themeSwitch));
    }
    shown = theme;
    root.dataset.theme = theme;
    if (stored) {
      if (density === 'compact') root.dataset.density = 'compact';
      else delete root.dataset.density;
    }
    // The bar's colour (--surface-1 in style.css).
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'light' ? '#ffffff' : '#10132a');
  };
  apply();
  media.addEventListener('change', apply);
  addEventListener('hub-theme', apply);
  // Another tab changed it.
  addEventListener('storage', (e) => {
    if (e.key === 'hub-theme' || e.key === 'hub-density') apply();
  });
})();
