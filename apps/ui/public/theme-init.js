// FOUC-prevention theme initializer (loaded before first paint, external script for strict CSP)
(function initStarVesselTheme() {
  try {
    var stored = window.localStorage.getItem('sv-color-scheme');
    var meta = document.querySelector('meta[name="color-scheme"]');
    if (stored === 'light' || stored === 'dark') {
      if (meta) meta.setAttribute('content', stored);
      document.documentElement.dataset.theme = stored;
    } else {
      if (meta) meta.setAttribute('content', 'light dark');
      delete document.documentElement.dataset.theme;
    }
  } catch (_) {
    // Storage blocked: gracefully keep default light dark system preference
  }
})();
