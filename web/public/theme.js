// Sets data-theme on <html> before the first paint (loaded blocking in
// <head>): the choice saved in Settings ("dark", "light"), else the system's;
// and data-density ("compact", else none: comfortable). Settings writes
// localStorage["hub-theme"] and ["hub-density"], and fires a "hub-theme" event.
(() => {
  const media = matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    let choice = null;
    try {
      choice = localStorage.getItem('hub-theme');
    } catch {
      // Storage blocked: follow the system.
    }
    const theme = choice === 'light' || choice === 'dark' ? choice : media.matches ? 'light' : 'dark';
    document.documentElement.dataset.theme = theme;
    let density = null;
    try {
      density = localStorage.getItem('hub-density');
    } catch {
      // Storage blocked: comfortable.
    }
    if (density === 'compact') document.documentElement.dataset.density = 'compact';
    else delete document.documentElement.dataset.density;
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
