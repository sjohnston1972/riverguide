import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const SW_SOURCE = readFileSync(resolve(process.cwd(), 'public/sw.js'), 'utf8');
const ORIGIN = 'https://riverguide.clydeford.net';

interface FakeCache {
  match: (req: Request | string) => Promise<Response | undefined>;
  put: (req: Request | string, res: Response) => Promise<void>;
  delete: (req: Request | string) => Promise<boolean>;
  keys: () => Promise<Request[]>;
  add: (req: Request | string) => Promise<void>;
}

function keyUrl(req: Request | string): string {
  const raw = typeof req === 'string' ? req : req.url;
  return new URL(raw, ORIGIN).toString();
}

function createSwHarness(fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, opts: { failPut?: () => boolean } = {}) {
  const stores = new Map<string, Map<string, Response>>();
  const openCache = (name: string): FakeCache => {
    let store = stores.get(name);
    if (!store) {
      store = new Map();
      stores.set(name, store);
    }
    return {
      async match(req) {
        const hit = store.get(keyUrl(req));
        return hit ? hit.clone() : undefined;
      },
      async put(req, res) {
        if (opts.failPut?.()) throw new Error("InvalidAccessError: Failed to execute 'put' on 'Cache': Entry already exists.");
        store.set(keyUrl(req), res.clone());
      },
      async delete(req) {
        return store.delete(keyUrl(req));
      },
      async keys() {
        return [...store.keys()].map((u) => new Request(u));
      },
      async add(req) {
        const r = await fetchImpl(keyUrl(req));
        if (!r.ok) throw new Error('bad status');
        store.set(keyUrl(req), r.clone());
      },
    };
  };

  const caches = {
    async open(name: string) {
      return openCache(name);
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
  };

  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const selfObj = {
    location: new URL(`${ORIGIN}/sw.js`),
    addEventListener(type: string, fn: (event: unknown) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined },
  };

  const ctx = vm.createContext({
    self: selfObj,
    caches,
    fetch: fetchImpl,
    Response,
    Headers,
    Request,
    URL,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(SW_SOURCE, ctx);

  async function dispatchFetch(path: string, opts: { mode?: RequestMode; method?: string } = {}): Promise<Response | null> {
    const request = {
      url: `${ORIGIN}${path}`,
      method: opts.method ?? 'GET',
      mode: opts.mode ?? 'cors',
    } as unknown as Request;
    let responded: Promise<Response> | undefined;
    const waited: Promise<unknown>[] = [];
    const event = {
      request,
      respondWith(p: Promise<Response>) {
        responded = Promise.resolve(p);
      },
      waitUntil(p: Promise<unknown>) {
        waited.push(Promise.resolve(p));
      },
    };
    for (const fn of listeners.get('fetch') ?? []) fn(event);
    const res = responded ? await responded : null;
    await Promise.allSettled(waited);
    return res;
  }

  async function install(): Promise<void> {
    const waited: Promise<unknown>[] = [];
    for (const fn of listeners.get('install') ?? []) fn({ waitUntil: (p: Promise<unknown>) => waited.push(p) });
    await Promise.all(waited);
  }

  return { stores, openCache, dispatchFetch, install };
}

describe('service worker', () => {
  it('still answers when the browser refuses to save a copy', async () => {
    let failPut = false;
    const sw = createSwHarness(
      async (input) => {
        const { pathname } = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN);
        if (pathname === '/' || pathname.startsWith('/river/')) return new Response('<p>shell</p>', { headers: { 'content-type': 'text/html' } });
        return new Response(pathname, { headers: { 'content-type': 'text/javascript' } });
      },
      { failPut: () => failPut },
    );
    await sw.install();
    failPut = true;
    // A chunk not saved at install, a navigation (shell saved at install) and an icon: all answered.
    expect(await (await sw.dispatchFetch('/assets/graph-abc.js'))?.text()).toBe('/assets/graph-abc.js');
    expect(await (await sw.dispatchFetch('/river/test', { mode: 'navigate' }))?.text()).toBe('<p>shell</p>');
    expect(await (await sw.dispatchFetch('/icons/weather/static/rain.svg'))?.text()).toBe('/icons/weather/static/rain.svg');
    // And a first visit with nothing saved at all.
    const fresh = createSwHarness(async () => new Response('<p>shell</p>', { headers: { 'content-type': 'text/html' } }), { failPut: () => true });
    expect(await (await fresh.dispatchFetch('/river/test', { mode: 'navigate' }))?.text()).toBe('<p>shell</p>');
  });

  it('opens a first-time visit to a lazy page offline after installation and after a new shell', async () => {
    let online = true;
    let version = 'one';
    const sw = createSwHarness(async (input) => {
      if (!online) throw new Error('offline');
      const { pathname } = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, ORIGIN);
      if (pathname === '/' || pathname === '/about') {
        return new Response(`<meta name="rg-offline-assets" content="/assets/page-${version}.js /assets/page-${version}.css"><script src="/assets/main.js"></script>`, {
          headers: { 'content-type': 'text/html' },
        });
      }
      return new Response(pathname);
    });

    await sw.install();
    online = false;
    expect(await (await sw.dispatchFetch('/river/test', { mode: 'navigate' }))?.text()).toContain('page-one.js');
    expect(await (await sw.dispatchFetch('/assets/main.js'))?.text()).toBe('/assets/main.js');
    expect(await (await sw.dispatchFetch('/assets/page-one.js'))?.text()).toBe('/assets/page-one.js');
    expect(await (await sw.dispatchFetch('/assets/page-one.css'))?.text()).toBe('/assets/page-one.css');

    online = true;
    version = 'two';
    await sw.dispatchFetch('/about', { mode: 'navigate' });
    online = false;
    expect(await (await sw.dispatchFetch('/releases', { mode: 'navigate' }))?.text()).toContain('page-two.js');
    expect(await (await sw.dispatchFetch('/assets/page-two.js'))?.text()).toBe('/assets/page-two.js');
  });

  it('never caches text/html under /assets/', async () => {
    let calls = 0;
    const sw = createSwHarness(async () => {
      calls++;
      return new Response('<!doctype html><html></html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });

    const r1 = await sw.dispatchFetch('/assets/missing-123.js');
    expect(r1?.status).toBe(200);
    const r2 = await sw.dispatchFetch('/assets/missing-123.js');
    expect(r2?.status).toBe(200);
    // Both requests went to the network because HTML was never stored in STATIC.
    expect(calls).toBe(2);
  });

  it('skips /api/ and file-like navigations and only stores HTML as the shell', async () => {
    const sw = createSwHarness(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith('/json-page')) {
        return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('<html>shell</html>', { status: 200, headers: { 'content-type': 'text/html' } });
    });

    const first = await sw.dispatchFetch('/', { mode: 'navigate' });
    expect(await first?.text()).toBe('<html>shell</html>');

    expect(await sw.dispatchFetch('/api/health', { mode: 'navigate' })).toBeNull();
    expect(await sw.dispatchFetch('/sw.js', { mode: 'navigate' })).toBeNull();
    expect(await sw.dispatchFetch('/icons/logo-64.png', { mode: 'navigate' })).toBeNull();

    // Non-HTML on an extensionless path is served but does not overwrite the saved shell.
    await sw.dispatchFetch('/json-page', { mode: 'navigate' });
    const pagesCache = [...sw.stores.entries()].find(([k]) => k.startsWith('rg-pages-'))?.[1];
    expect(await pagesCache?.get(`${ORIGIN}/`)?.clone().text()).toBe('<html>shell</html>');
  });

  it('falls back to the saved copy on HTTP 5xx, while returning 4xx directly', async () => {
    let nextStatus = 200;
    const sw = createSwHarness(async () => {
      if (nextStatus === 200) {
        return new Response('{"sections":[]}', { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response('err', { status: nextStatus, headers: { 'content-type': 'text/plain' } });
    });

    const ok = await sw.dispatchFetch('/api/sections');
    expect(ok?.status).toBe(200);

    nextStatus = 503;
    const fallback = await sw.dispatchFetch('/api/sections');
    expect(fallback?.status).toBe(200);
    expect(fallback?.headers.get('x-rg-offline')).toBe('1');
    expect(await fallback?.text()).toBe('{"sections":[]}');

    nextStatus = 404;
    const missing = await sw.dispatchFetch('/api/sections');
    expect(missing?.status).toBe(404);
  });

  it('evicts only hashed /assets/* when the static cache passes 60 entries', async () => {
    const sw = createSwHarness(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const type = url.endsWith('.woff2') ? 'font/woff2' : url.endsWith('.png') ? 'image/png' : 'application/javascript';
      return new Response('data', { status: 200, headers: { 'content-type': type } });
    });

    await sw.dispatchFetch('/theme-init.js');
    await sw.dispatchFetch('/fonts/barlow.woff2');
    await sw.dispatchFetch('/icons/logo-64.png');

    for (let i = 0; i < 65; i++) {
      await sw.dispatchFetch(`/assets/chunk-${i}.js`);
    }

    const staticCache = [...sw.stores.entries()].find(([k]) => k.startsWith('rg-static-'))?.[1];
    expect(staticCache?.has(`${ORIGIN}/theme-init.js`)).toBe(true);
    expect(staticCache?.has(`${ORIGIN}/fonts/barlow.woff2`)).toBe(true);
    expect(staticCache?.has(`${ORIGIN}/icons/logo-64.png`)).toBe(true);
    expect(staticCache?.has(`${ORIGIN}/assets/chunk-0.js`)).toBe(false);
    expect(staticCache?.has(`${ORIGIN}/assets/chunk-64.js`)).toBe(true);
    const assetCount = [...(staticCache?.keys() ?? [])].filter((u) => new URL(u).pathname.startsWith('/assets/')).length;
    expect(assetCount).toBe(60);
  });
});
