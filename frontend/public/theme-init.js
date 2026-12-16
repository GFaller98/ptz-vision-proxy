// Runs before the app loads so the page never flashes the wrong theme. Keep in sync with src/lib/theme.ts.
(function () {
  var stored = null;
  try {
    stored = window.localStorage.getItem('ptz.theme');
  } catch (e) {
    stored = null;
  }
  var dark =
    stored === 'dark' || (stored !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
})();
