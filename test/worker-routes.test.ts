import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../src/worker/env.ts';
import worker from '../src/worker/index.ts';
import { type FakeD1, sqliteD1 } from './sqlite-d1.ts';

let fake: FakeD1;
const env = (extra: Record<string, unknown> = {}) =>
  ({ DB: fake, PUBLIC_READ_LIMITER: { limit: async () => ({ success: true }) }, ...extra }) as unknown as AppEnv;
const ctx = () => {
  const pending: Promise<unknown>[] = [];
  return { pending, waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException: () => {} } as unknown as ExecutionContext & { pending: Promise<unknown>[] };
};
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://riverguide.test${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }), env(), ctx());
const jsonOfSize = (bytes: number) => JSON.stringify({ message: 'x'.repeat(bytes) });

beforeEach(async () => {
  fake = await sqliteD1();
});
afterEach(() => vi.unstubAllGlobals());

describe('request body limits', () => {
  it('rejects an oversized body with a JSON 413 before the handler reads it', async () => {
    for (const path of ['/api/feedback', '/api/sections/x/reports', '/api/reports/x/vote', '/api/community/verify', '/api/chat/session']) {
      const res = await post(path, jsonOfSize(40 * 1024));
      expect(res.status, path).toBe(413);
      expect(await res.json()).toEqual({ error: 'too_large', message: 'That request is too large.' });
    }
  });

  it('trusts a declared content-length too', async () => {
    const body = jsonOfSize(40 * 1024);
    const res = await post('/api/feedback', body, { 'content-length': String(body.length) });
    expect(res.status).toBe(413);
  });

  it('lets ordinary bodies through to the handler', async () => {
    // Feedback is switched off in this env, so reaching the handler means a 503, not a 413.
    expect((await post('/api/feedback', jsonOfSize(8000 * 3))).status).toBe(503);
  });

  it('gives chat a larger cap', async () => {
    // Chat is off here: a 503 means the body got past the limit.
    expect((await post('/api/chat', jsonOfSize(200 * 1024))).status).toBe(503);
    expect((await post('/api/chat', jsonOfSize(600 * 1024))).status).toBe(413);
  });
});

describe('GET /api/gauges/:no/history cache-control', () => {
  let store: Map<string, string>;
  beforeEach(() => {
    store = new Map();
    vi.stubGlobal('caches', {
      default: {
        match: async (req: Request) => (store.has(req.url) ? new Response(store.get(req.url)) : undefined),
        put: async (req: Request, res: Response) => void store.set(req.url, await res.text()),
        delete: async () => true,
      },
    });
    fake.sql.exec(`INSERT INTO gauges (station_no, name, lat, lon, ts_id) VALUES ('1', 'Test gauge', 56.5, -4.5, 't1')`);
  });

  const history = async () => {
    const c = ctx();
    const res = await worker.fetch(new Request('https://riverguide.test/api/gauges/1/history?period=P2D'), env(), c);
    await Promise.all(c.pending);
    return res;
  };

  it('is 5 minutes for a normal answer and 1 minute for the outage fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify([{ ts_id: 't1', data: [['2026-10-12T07:00:00.000Z', 0.39]] }]))));
    const ok = await history();
    expect(ok.headers.get('cache-control')).toBe('public, max-age=300');
    expect(((await ok.json()) as { unavailable?: boolean }).unavailable).toBeUndefined();

    store.delete('https://cache.riverguide/history/t1/P2D');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Gateway Time-out', { status: 504 })));
    const down = await history();
    expect(((await down.json()) as { unavailable?: boolean }).unavailable).toBe(true);
    expect(down.headers.get('cache-control')).toBe('public, max-age=60');
  });
});

it('counts fresh gauge readings by instant and degrades when most gauges are stale', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-11T12:00:00Z'));
  try {
    fake.sql.exec(`INSERT INTO gauges (station_no, name, lat, lon, ts_id, level_at) VALUES
      ('1', 'Fresh', 57, -5, 't1', '2026-07-11T12:50:00+01:00'),
      ('2', 'Stale', 57, -5, 't2', '2026-07-11T11:25:00+01:00'),
      ('3', 'Unknown', 57, -5, 't3', NULL)`);
    const load = () => worker.fetch(new Request('https://riverguide.test/api/health'), env(), ctx());
    const degraded = await load();
    expect(degraded.status).toBe(503);
    expect(await degraded.json()).toMatchObject({ gauges: 3, gauges_fresh: 1, age_minutes: 10 });
    fake.sql.exec("UPDATE gauges SET level_at = '2026-07-11T11:30:00Z' WHERE station_no = '2'");
    expect((await load()).status).toBe(200);
  } finally {
    clock.mockRestore();
  }
});

describe('public read controls', () => {
  it('limits expensive GET routes before querying D1 or fetching upstream', async () => {
    const limit = vi.fn(async () => ({ success: false }));
    const prepare = vi.spyOn(fake, 'prepare');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    for (const path of ['/api/sections/missing', '/api/gauges/1/history', '/api/gauges/1/rain', '/api/weather?lat=57&lon=-5']) {
      const req = new Request('https://riverguide.test' + path, { headers: { 'cf-connecting-ip': '2001:db8:1:2::3' } });
      expect((await worker.fetch(req, env({ PUBLIC_READ_LIMITER: { limit } }), ctx())).status).toBe(429);
    }
    expect(limit).toHaveBeenLastCalledWith({ key: '2001:db8:1:2::/64' });
    expect(prepare).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('rejects blank and unknown coordinates and uses the known put-in cell', async () => {
    fake.sql.exec(`INSERT INTO sections (slug, name, river, region, grade_text, ukrgb_url, put_in)
      VALUES ('run', 'Run', 'River', 'Region', '2', '', '{"lat":57.012345,"lon":-5.067891}')`);
    vi.stubGlobal('caches', { default: { match: async () => undefined } });
    const fetcher = vi.fn(async () => Response.json({ error: true }));
    vi.stubGlobal('fetch', fetcher);
    const load = (query: string) => worker.fetch(new Request('https://riverguide.test/api/weather?' + query), env(), ctx());
    expect((await load('lat=57&lon=%20')).status).toBe(400);
    expect((await load('lat=57')).status).toBe(400);
    expect((await load('lat=57&lon=-5')).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
    expect((await load('lat=57.0123&lon=-5.0679')).status).toBe(502);
    expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('latitude=57.01&longitude=-5.07'), expect.anything());
  });

  it('checks a missing slug with one query and caches the 404', async () => {
    const store = new Map<string, Response>();
    vi.stubGlobal('caches', { default: {
      match: async (req: Request) => store.get(req.url)?.clone(),
      put: async (req: Request, res: Response) => { store.set(req.url, res); },
    } });
    const prepare = vi.spyOn(fake, 'prepare');
    const c = ctx();
    const load = () => worker.fetch(new Request('https://riverguide.test/api/sections/missing'), env(), c);
    const missing = await load();
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('public, max-age=30');
    await Promise.all(c.pending);
    expect((await load()).status).toBe(404);
    expect(prepare).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['2026-07-11T06:22:00Z', true],
  ['2026-07-11T07:22:00Z', false],
  ['2026-11-11T06:22:00Z', false],
  ['2026-11-11T07:22:00Z', true],
])('runs learning exactly at 07:22 UK time for %s', async (iso, runs) => {
  const c = ctx();
  await worker.scheduled({ cron: '22 6,7 * * *', scheduledTime: Date.parse(iso), noRetry: () => {} }, env(), c);
  expect(c.pending).toHaveLength(runs ? 1 : 0);
  await Promise.all(c.pending);
});
