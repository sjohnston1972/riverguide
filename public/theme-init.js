// Apply a saved theme before first paint. Loaded by a blocking <script> in index.html's
// <head> (an external file, so the Content-Security-Policy in _headers needs no
// 'unsafe-inline' for scripts). sw.js saves it with the app shell and serves it
// cache first: bump VERSION in sw.js if you change this file.
try {
  var t = localStorage.getItem('rg-theme');
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch (e) {}
