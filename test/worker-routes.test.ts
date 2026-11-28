import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppEnv } from '../src/worker/env.ts';
import worker from '../src/worker/index.ts';
import { type FakeD1, sqliteD1 } from './sqlite-d1.ts';

let fake: FakeD1;
const env = (extra: Record<string, unknown> = {}) => ({ DB: fake, ...extra }) as unknown as AppEnv;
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
