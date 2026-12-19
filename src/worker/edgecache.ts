// Edge cache for API responses the Worker builds itself. Cloudflare only caches
// fetch()es to an origin automatically, so these go through the Cache API.
// The cache is per data centre: a purge clears the data centre it runs in, and
// the TTL bounds how stale any other one can be.

import { ukToday } from '../shared/status.ts';

const ORIGIN = 'https://cache.riverguide';

export const releasesKey = () => new Request(`${ORIGIN}/releases`);
export const loraKey = () => new Request(`${ORIGIN}/tides/lora`);
export const sectionsKey = () => new Request(`${ORIGIN}/sections`);
export const accuracyKey = () => new Request(`${ORIGIN}/outlook/accuracy`);
export const forecastAccuracyKey = () => new Request(`${ORIGIN}/accuracy`);
export const gaugeAccuracyKey = (station: string) => new Request(`${ORIGIN}/accuracy/${encodeURIComponent(station)}`);
export const sectionKey = (slug: string) => new Request(`${ORIGIN}/sections/${encodeURIComponent(slug)}`);

async function etagOf(text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text));
  return `"${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
}

/**
 * JSON from the edge cache, or built and cached for `ttlSeconds`. Browsers are told to
 * revalidate every time (statuses can change with any poll or community report); a
 * matching If-None-Match gets a 304. Returns null when `build` finds nothing.
 */
export async function cachedJson(
  req: Request,
  key: Request,
  ttlSeconds: number,
  ctx: ExecutionContext,
  build: () => Promise<unknown>,
  notFoundTtl = 0,
): Promise<Response | null> {
  let hit = await caches.default.match(key);
  if (!hit) {
    const started = Date.now();
    const body = await build();
    if (body == null) {
      if (!notFoundTtl) return null;
      const missing = Response.json({ error: 'Not found' }, { status: 404, headers: { 'cache-control': `public, max-age=${notFoundTtl}` } });
      ctx.waitUntil(caches.default.put(key, missing.clone()));
      return missing;
    }
    const text = JSON.stringify(body);
    // UK midnight falls on a UTC hour even when the clocks change.
    const nextHour = Math.floor(started / 3_600_000) * 3_600_000 + 3_600_000;
    if (ukToday(new Date(started)) !== ukToday(new Date(nextHour))) {
      ttlSeconds = Math.min(ttlSeconds, Math.floor((nextHour - Date.now()) / 1000));
    }
    hit = new Response(text, {
      headers: { 'content-type': 'application/json', etag: await etagOf(text), 'cache-control': `public, max-age=${ttlSeconds}` },
    });
    if (ttlSeconds > 0) ctx.waitUntil(caches.default.put(key, hit.clone()));
  }
  if (hit.status === 404) return hit;
  const etag = hit.headers.get('etag') ?? '';
  const headers = { 'content-type': 'application/json', etag, 'cache-control': 'no-cache' };
  const condition = req.headers.get('if-none-match');
  const tags = condition?.matchAll(/(?:^|,)\s*(?:W\/)?("[^"]*")\s*(?=,|$)/g);
  if (condition?.trim() === '*' || (etag && tags && [...tags].some((tag) => tag[1] === etag.replace(/^W\//, '')))) {
    if (hit.body) ctx.waitUntil(hit.body.cancel());
    return new Response(null, { status: 304, headers });
  }
  return new Response(hit.body, { headers });
}

/** Drop the cached section list (and, given slugs, those sections' pages) after the data changed. */
export async function purgeSections(...slugs: string[]): Promise<void> {
  await Promise.all([sectionsKey(), ...slugs.map(sectionKey)].map((k) => caches.default.delete(k)));
}
