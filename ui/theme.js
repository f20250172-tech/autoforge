// Runs before the first paint (a plain script in <head>), so that a chosen theme does not flash.
(function () {
  try {
    const theme = localStorage.getItem('forge.theme');
    if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
  } catch {
    // Storage can be blocked; the system theme is used then.
  }
})();
