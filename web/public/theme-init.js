(function () {
  try {
    var mode = localStorage.getItem('granary.theme');
    var dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    var resolved = mode === 'light' ? 'light' : mode === 'system' && !dark ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', resolved);
  } catch {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
})();
