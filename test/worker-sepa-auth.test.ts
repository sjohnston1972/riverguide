import { afterEach, expect, it, vi } from 'vitest';
import { fetchSeriesValues } from '../src/shared/sepa.ts';
import type { AppEnv } from '../src/worker/env.ts';
import { configureSepa } from '../src/worker/sepa-auth.ts';

afterEach(() => {
  configureSepa({} as AppEnv);
  vi.unstubAllGlobals();
});

it('shares cold and refresh token requests and retries after 401', async () => {
  let stored: string | undefined;
  const deleteCached = vi.fn(async () => { stored = undefined; return true; });
  vi.stubGlobal('caches', { default: {
    match: async () => stored ? new Response(stored) : undefined,
    put: async (_key: Request, res: Response) => { stored = await res.text(); },
    delete: deleteCached,
  } });
  let tokens = 0;
  const auth: Array<string | undefined> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith('/token')) return Response.json({ access_token: 'token-' + ++tokens });
    const bearer = new Headers(init.headers).get('authorization') ?? undefined;
    auth.push(bearer);
    return bearer === 'Bearer token-1' ? new Response(null, { status: 401 }) : Response.json([]);
  }));
  configureSepa({ SEPA_API_KEY: 'test' } as AppEnv);
  await Promise.all([fetchSeriesValues(['1'], 'P1D'), fetchSeriesValues(['2'], 'P1D')]);
  expect(tokens).toBe(2);
  expect(deleteCached).toHaveBeenCalledOnce();
  expect(auth).toEqual(['Bearer token-1', 'Bearer token-1', 'Bearer token-2', 'Bearer token-2']);
});
