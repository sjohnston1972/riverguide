// River Guide service worker: the app and the last river levels this phone saw
// still open with no signal. Kept deliberately small:
// - pages and the section list/pages: network first; on failure, or when the
//   network is too slow to be useful, the last copy, marked x-rg-offline: 1
// - hashed build assets, fonts, icons, theme-init.js: cache first (their URLs change when
//   they do; theme-init.js and icons don't, so bump VERSION when they change)
// - everything else (graphs, weather, reports, chat): network only
// Change VERSION to drop every cache on the next visit.

const VERSION = 'v4';
const PAGES = `rg-pages-${VERSION}`;
const API = `rg-api-${VERSION}`;
const STATIC = `rg-static-${VERSION}`;
/** How long to wait for the network before showing the saved copy (one bar of signal). */
const NETWORK_WAIT_MS = 4000;
/** Hashed assets kept; older ones are dropped as new builds arrive. */
const STATIC_MAX = 60;

const isHtml = (res) => /^text\/html\b/i.test(res.headers.get('content-type') || '');

/** Save a copy, but never let a failed save (storage full, a browser's cache error) fail the response itself. */
async function keep(cache, key, res) {
  try {
    await cache.put(key, res);
  } catch {
    // The page still gets its response; the copy is saved on a later visit.
  }
}
const isFileLike = (pathname) => /\/[^/]+\.[a-z0-9]+$/i.test(pathname);

async function saveBuildAssets(html) {
  const direct = [...html.matchAll(/(?:src|href)="(\/(?:(?:assets|fonts)\/[^"]+|theme-init\.js))"/g)].map((m) => m[1]);
  const lazy = html.match(/<meta name="rg-offline-assets" content="([^"]*)"/)?.[1].split(' ') ?? [];
  const assets = new Set([...direct, ...lazy.filter((path) => /^\/assets\/[\w.-]+\.(?:js|css)$/.test(path))]);
  const statics = await caches.open(STATIC);
  await Promise.all([...assets].map(async (path) => {
    try {
      if (await statics.match(path)) return;
      const res = await fetch(path);
      if (res.ok && !isHtml(res)) await statics.put(path, res);
    } catch {
      // Try again the next time the shell is fetched.
    }
  }));
  await trimBuildAssets(statics, assets);
}

async function trimBuildAssets(cache, keep = new Set()) {
  const assetKeys = (await cache.keys()).filter((k) => new URL(k.url).pathname.startsWith('/assets/'));
  const older = assetKeys.filter((k) => !keep.has(new URL(k.url).pathname));
  for (const old of older.slice(0, Math.max(0, assetKeys.length - STATIC_MAX))) await cache.delete(old);
}

// Save the app shell, the build files it loads, and the section list on install, so a single
// visit is enough to open the app later with no signal (the first page load happens before
// this worker is in control, so nothing from it was saved).
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const shell = await fetch('/', { cache: 'no-cache' });
        if (!shell.ok || !isHtml(shell)) return;
        const html = await shell.clone().text();
        await (await caches.open(PAGES)).put('/', shell);
        await saveBuildAssets(html);
        const api = await caches.open(API);
        await Promise.all(
          ['/api/sections', '/api/config'].map((u) =>
            fetch(u)
              .then((r) => (r.ok && !isHtml(r) ? api.put(u, r) : undefined))
              .catch(() => undefined),
          ),
        );
      } catch {
        // Offline support is a bonus: never block the worker from installing.
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keep = new Set([PAGES, API, STATIC]);
      for (const key of await caches.keys()) if (key.startsWith('rg-') && !keep.has(key)) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

const offline = (res) => {
  const headers = new Headers(res.headers);
  headers.set('x-rg-offline', '1');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

/** Network first, falling back to the saved copy on failure, 5xx, or after NETWORK_WAIT_MS. */
async function networkFirst(event, cacheName, key, shouldCache, onSave) {
  const cache = await caches.open(cacheName);
  const network = fetch(event.request).then(async (res) => {
    if (res.ok && (!shouldCache || shouldCache(res))) {
      if (onSave) event.waitUntil(onSave(res.clone()).catch(() => undefined));
      await keep(cache, key, res.clone());
    }
    return res;
  });
  event.waitUntil(network.catch(() => undefined)); // keep refreshing the saved copy even after a fallback
  const saved = await cache.match(key).catch(() => undefined);
  if (!saved) return network;
  let timer;
  const slow = new Promise((resolve) => {
    timer = setTimeout(() => resolve('slow'), NETWORK_WAIT_MS);
  });
  try {
    const first = await Promise.race([network, slow]);
    return first === 'slow' || first.status >= 500 ? offline(saved) : first;
  } catch {
    return offline(saved);
  } finally {
    clearTimeout(timer);
  }
}

async function cacheFirst(event) {
  const request = event.request;
  let cache;
  try {
    cache = await caches.open(STATIC);
    const hit = await cache.match(request);
    if (hit) return hit;
  } catch {
    // No cache to read: straight to the network.
  }
  const res = await fetch(request);
  // Missing /assets/* returns the SPA shell (200 text/html): never cache HTML as a script, style or font.
  if (cache && res.ok && !isHtml(res)) {
    const copy = res.clone();
    event.waitUntil(
      (async () => {
        await keep(cache, request, copy);
        if (new URL(request.url).pathname.startsWith('/assets/')) await trimBuildAssets(cache).catch(() => undefined);
      })(),
    );
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Every app page is the same shell, so one saved copy serves any URL. Skip /api/ and direct files.
  if (req.mode === 'navigate') {
    if (url.pathname.startsWith('/api/') || isFileLike(url.pathname)) return;
    // A deployment can ship new chunks without changing this worker.
    return event.respondWith(networkFirst(event, PAGES, '/', isHtml, async (res) => saveBuildAssets(await res.text())));
  }
  if (url.pathname === '/api/sections' || url.pathname === '/api/config' || /^\/api\/sections\/[a-z0-9-]+$/i.test(url.pathname)) {
    return event.respondWith(networkFirst(event, API, url.pathname, (res) => !isHtml(res)));
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/fonts/') || url.pathname.startsWith('/icons/') || url.pathname === '/theme-init.js') {
    return event.respondWith(cacheFirst(event));
  }
});
