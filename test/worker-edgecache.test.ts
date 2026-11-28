import { afterEach, expect, it, vi } from 'vitest';
import { cachedJson, sectionsKey } from '../src/worker/edgecache.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['W/"current"', 304],
  ['"other,tag", W/"current"', 304],
  ['*', 304],
  ['W/"other"', 200],
  ['junk"current"', 200],
])('revalidates %s with status %s', async (condition, status) => {
  const hit = new Response('{}', { headers: { etag: '"current"' } });
  vi.stubGlobal('caches', { default: { match: async () => hit } });
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  const req = new Request('https://riverguide.test/api/sections', { headers: { 'if-none-match': condition } });
  const result = await cachedJson(req, sectionsKey(), 300, ctx, async () => null);
  expect(result?.status).toBe(status);
  if (status === 304) {
    expect(result?.body).toBeNull();
    expect(hit.bodyUsed).toBe(true);
  }
});

it('does not cache a section response past UK midnight', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-10T22:59:30Z'));
  const put = vi.fn(async (_key: Request, _response: Response) => {});
  vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  await cachedJson(new Request('https://riverguide.test/api/sections'), sectionsKey(), 300, ctx, async () => []);
  expect(put.mock.calls[0]?.[1].headers.get('cache-control')).toBe('public, max-age=30');
});
