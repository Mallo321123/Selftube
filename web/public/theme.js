// Applies the saved theme before first paint (separate file so the CSP needs no 'unsafe-inline' for scripts).
try {
  var t = localStorage.getItem('st-theme') || 'system';
  if (t === 'system') t = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = t;
} catch (e) {}
