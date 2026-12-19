// Minimal History API router.

export type Route =
  | { name: 'list'; search: string }
  | { name: 'map'; search: string }
  | { name: 'river'; slug: string; search: string }
  | { name: 'releases'; search: string }
  | { name: 'lora'; search: string }
  | { name: 'accuracy'; search: string }
  | { name: 'about'; search: string }
  | { name: 'notfound'; search: string };

export function matchRoute(pathname: string, search = ''): Route {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (path === '/') return { name: 'list', search };
  if (path === '/map') return { name: 'map', search };
  if (path === '/releases') return { name: 'releases', search };
  if (path === '/falls-of-lora') return { name: 'lora', search };
  if (path === '/accuracy') return { name: 'accuracy', search };
  if (path === '/about') return { name: 'about', search };
  const m = /^\/river\/([a-z0-9-]{1,120})$/i.exec(path);
  if (m) return { name: 'river', slug: m[1].toLowerCase(), search };
  return { name: 'notfound', search };
}

type Listener = (route: Route, nav: { pop: boolean }) => void;
let listener: Listener | null = null;

export function currentRoute(): Route {
  return matchRoute(location.pathname, location.search);
}

/** Where the user was on a history entry, restored when they come back to it. */
export function savedScroll(): number | null {
  const y = (history.state as { scrollY?: unknown } | null)?.scrollY;
  return typeof y === 'number' ? y : null;
}

export function navigate(url: string, opts: { replace?: boolean } = {}): void {
  // Remember the scroll position of the page being left, for Back.
  history.replaceState({ ...(history.state ?? {}), scrollY: window.scrollY }, '');
  // A new entry remembers the page it was opened from, so a link back to that page can go Back instead.
  const from = location.pathname + location.search;
  if (opts.replace) history.replaceState(null, '', url);
  else history.pushState({ back: from }, '', url);
  listener?.(currentRoute(), { pop: false });
}

/**
 * For a link back to the page this one was opened from ("All rivers"): when the page behind this one
 * is a match, go Back to it, so it comes back as it was left, scroll position included, instead of
 * piling a new copy on the history. False otherwise, for the link to navigate as usual.
 */
export function goBackTo(match: (route: Route) => boolean): boolean {
  const back = (history.state as { back?: unknown } | null)?.back;
  if (typeof back !== 'string') return false;
  const url = new URL(back, location.origin);
  if (!match(matchRoute(url.pathname, url.search))) return false;
  history.back();
  return true;
}

/** Update the URL (e.g. filter state) without re-rendering. */
export function replaceUrl(url: string): void {
  if (url !== location.pathname + location.search) history.replaceState(history.state, '', url);
}

export function startRouter(onRoute: Listener): void {
  listener = onRoute;
  // Pages render after their data loads, so the browser's own restoration would land on a skeleton.
  history.scrollRestoration = 'manual';
  window.addEventListener('popstate', () => onRoute(currentRoute(), { pop: true }));
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a || a.target || a.hasAttribute('download')) return;
    const href = a.getAttribute('href');
    if (!href || !href.startsWith('/') || href.startsWith('//') || href.startsWith('/api/')) return;
    e.preventDefault();
    navigate(href);
  });
  onRoute(currentRoute(), { pop: false });
}
