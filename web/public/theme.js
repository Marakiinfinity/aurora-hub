// Sets data-theme on <html> before the first paint (loaded blocking in
// <head>): the choice saved in Settings ("dark", "light"), else the system's.
// Settings writes localStorage["hub-theme"] and fires a "hub-theme" event.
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
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'light' ? '#f3f4f9' : '#1b1e26');
  };
  apply();
  media.addEventListener('change', apply);
  addEventListener('hub-theme', apply);
  // Another tab changed it.
  addEventListener('storage', (e) => {
    if (e.key === 'hub-theme') apply();
  });
})();
