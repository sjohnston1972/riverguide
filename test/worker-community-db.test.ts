import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getReport, listReports, recomputeBands } from '../src/worker/community.ts';
import type { AppEnv } from '../src/worker/env.ts';
import { DEVICE_COOKIE, ipHash, signDevice, verifyDevice } from '../src/worker/guard.ts';
import worker from '../src/worker/index.ts';
import type { CommunityReport } from '../src/shared/types.ts';
import { type FakeD1, sqliteD1 } from './sqlite-d1.ts';

const SECRET = 'test-secret';
const SLUG = 'test-river';
const HOUR = 3_600_000;

let fake: FakeD1;
let db: D1Database;

function addReport(id: string, opts: { hoursAgo: number; device?: string; ipHash?: string; slug?: string }) {
  fake.sql
    .prepare(
      `INSERT INTO reports (id, slug, station_no, paddled_at, level, verdict, note, device, ip_hash, created_at)
       VALUES (?, ?, NULL, ?, NULL, 'good', NULL, ?, ?, ?)`,
    )
    .run(id, opts.slug ?? SLUG, new Date(Date.now() - opts.hoursAgo * HOUR).toISOString(), opts.device ?? `dev-${id}`, opts.ipHash ?? `ip-${id}`, new Date().toISOString());
}
function addVote(reportId: string, device: string, vote: 1 | -1, ipHash: string | null) {
  fake.sql.prepare('INSERT INTO report_votes (report_id, device, vote, created_at, ip_hash) VALUES (?, ?, ?, ?, ?)').run(reportId, device, vote, new Date().toISOString(), ipHash);
}

const env = () =>
  ({ DB: db, SESSION_SECRET: SECRET, COMMUNITY_ENABLED: 'true', COMMUNITY_LIMITER: { limit: async () => ({ success: true }) } }) as unknown as AppEnv;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

async function call(method: string, path: string, device: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = { cookie: `${DEVICE_COOKIE}=${device}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  return worker.fetch(new Request(`https://riverguide.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env(), ctx);
}

beforeEach(async () => {
  fake = await sqliteD1();
  db = fake as unknown as D1Database;
  fake.sql.exec(`INSERT INTO sections (slug, name, river, region, grade_text, ukrgb_url) VALUES ('${SLUG}', 'Test', 'Test', 'Test', '3', 'https://example.com')`);
  vi.stubGlobal('caches', { default: { match: async () => undefined, put: async () => {}, delete: async () => true } });
});
afterEach(() => vi.unstubAllGlobals());

describe('community reports beyond the newest 50', () => {
  it('returns a backdated report on a busy section from POST /api/sections/:slug/reports', async () => {
    for (let i = 0; i < 55; i++) addReport(`new-${i}`, { hoursAgo: 1 });
    const device = await signDevice(SECRET);
    const res = await call('POST', `/api/sections/${SLUG}/reports`, device, { verdict: 'pushy', paddled_at: new Date(Date.now() - 72 * HOUR).toISOString() });
    expect(res.status).toBe(201);
    const { report } = (await res.json()) as { report: CommunityReport };
    expect(report).toMatchObject({ verdict: 'pushy', mine: true, agrees: 0, disagrees: 0, my_vote: 0 });
    // It really is outside the list, so the old find() would have come back undefined.
    expect((await listReports(db, SLUG, device)).some((r) => r.id === report.id)).toBe(false);
  });

  it('returns the report after voting on one outside the newest 50', async () => {
    addReport('old', { hoursAgo: 100 });
    for (let i = 0; i < 55; i++) addReport(`new-${i}`, { hoursAgo: 1 });
    const device = await signDevice(SECRET);
    const res = await call('POST', '/api/reports/old/vote', device, { vote: 1 });
    expect(res.status).toBe(200);
    const { report } = (await res.json()) as { report: CommunityReport };
    expect(report).toMatchObject({ id: 'old', agrees: 1, disagrees: 0, my_vote: 1, mine: false });
  });

  it('getReport matches the list entry and skips hidden reports', async () => {
    addReport('a', { hoursAgo: 2 });
    addVote('a', 'dev-x', 1, 'ip-x');
    expect(await getReport(db, 'a', 'dev-x')).toEqual((await listReports(db, SLUG, 'dev-x')).find((r) => r.id === 'a'));
    fake.sql.exec(`UPDATE reports SET hidden = 1 WHERE id = 'a'`);
    expect(await getReport(db, 'a', 'dev-x')).toBeNull();
  });
});

describe('displayed vote counts', () => {
  it('count one per person and leave out the author’s own connection, like the band does', async () => {
    addReport('r', { hoursAgo: 2, ipHash: 'ip-author' });
    addVote('r', 'd1', -1, 'ip-b'); // two devices on one connection: one person
    addVote('r', 'd2', -1, 'ip-b');
    addVote('r', 'd3', -1, 'ip-author'); // the author from another device: not counted
    addVote('r', 'd4', -1, null); // from before ip_hash was recorded: counted per device
    addVote('r', 'd5', 1, 'ip-c');
    addVote('r', 'd6', 1, 'ip-c');
    const [shown] = await listReports(db, SLUG, 'd2');
    expect(shown).toMatchObject({ agrees: 1, disagrees: 2, my_vote: -1 });
    // my_vote stays per device, even when that device's vote isn't counted.
    expect((await listReports(db, SLUG, 'd3'))[0].my_vote).toBe(-1);
    expect((await listReports(db, SLUG, 'nobody'))[0].my_vote).toBe(0);
  });

  it('GET /api/sections/:slug/reports shows the same counts', async () => {
    addReport('r', { hoursAgo: 2, ipHash: 'ip-author' });
    addVote('r', 'd1', -1, 'ip-b');
    addVote('r', 'd2', -1, 'ip-b');
    addVote('r', 'd3', -1, 'ip-b');
    const res = await call('GET', `/api/sections/${SLUG}/reports`, await signDevice(SECRET));
    const body = (await res.json()) as { reports: CommunityReport[] };
    expect(body.reports[0]).toMatchObject({ id: 'r', agrees: 0, disagrees: 1 });
  });
});

it('deletes the report and its votes and flags while keeping only the daily count', async () => {
  const device = await signDevice(SECRET);
  fake.sql.exec('PRAGMA foreign_keys = ON');
  addReport('owned', { hoursAgo: 1, device: (await verifyDevice(SECRET, device))! });
  addVote('owned', 'another', 1, null);
  fake.sql.exec("INSERT INTO report_flags (report_id, device, created_at) VALUES ('owned', 'another', datetime('now'))");
  expect((await call('DELETE', '/api/reports/owned', device)).status).toBe(200);
  for (const table of ['reports', 'report_votes', 'report_flags']) {
    expect(fake.sql.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n).toBe(0);
  }
  expect(fake.sql.prepare('SELECT count FROM deleted_report_usage').get()?.count).toBe(1);
});

it('allows only one concurrent report for a section and day from the same connection', async () => {
  const devices = await Promise.all([signDevice(SECRET), signDevice(SECRET)]);
  const body = { verdict: 'good', paddled_at: new Date().toISOString() };
  const results = await Promise.all(devices.map((device) => call('POST', `/api/sections/${SLUG}/reports`, device, body)));
  expect(results.map((res) => res.status).sort()).toEqual([201, 409]);
});

it('counts deleted reports against the daily quota and admits only one concurrent request at the limit', async () => {
  for (const slug of ['another-river', 'third-river']) {
    fake.sql.prepare("INSERT INTO sections (slug, name, river, region, grade_text, ukrgb_url) VALUES (?, 'Test', 'Test', 'Test', '3', '')").run(slug);
  }
  const hash = await ipHash(SECRET, 'local');
  fake.sql.prepare("INSERT INTO deleted_report_usage (day, ip_hash, count) VALUES (date('now'), ?, 9)").run(hash);
  const device = await signDevice(SECRET);
  const body = { verdict: 'good', paddled_at: new Date().toISOString() };
  const results = await Promise.all(['another-river', 'third-river']
    .map((slug) => call('POST', `/api/sections/${slug}/reports`, device, body)));
  expect(results.map((res) => res.status).sort()).toEqual([201, 429]);
});

it('returns the saved report when recalculating the band fails', async () => {
  const original = fake.prepare;
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(fake, 'prepare').mockImplementation((query) => {
    if (query.includes('max(has_band)')) throw new Error('test band failure');
    return original(query);
  });
  try {
    const res = await call('POST', `/api/sections/${SLUG}/reports`, await signDevice(SECRET), {
      verdict: 'good', paddled_at: new Date().toISOString(),
    });
    expect(res.status).toBe(201);
    const { report } = (await res.json()) as { report: CommunityReport };
    expect(await getReport(db, report.id, null)).toMatchObject({ verdict: 'good' });
  } finally {
    error.mockRestore();
  }
});

it('keeps an unchanged band without writing or purging the cache', async () => {
  const purge = vi.fn(async () => true);
  vi.stubGlobal('caches', { default: { delete: purge } });
  for (let i = 0; i < 5; i++) addReport(`band-${i}`, { hoursAgo: 12 + i * 24 });
  fake.sql.exec(`UPDATE reports SET station_no = '1', level = 1;
    UPDATE reports SET verdict = 'too_low', level = 0.5 WHERE id IN ('band-0', 'band-1');`);
  await recomputeBands(db, SLUG);
  expect(purge).toHaveBeenCalledTimes(2);
  fake.sql.exec("UPDATE community_bands SET updated_at = 'unchanged'");
  await recomputeBands(db, SLUG);
  expect(fake.sql.prepare('SELECT updated_at FROM community_bands').get()?.updated_at).toBe('unchanged');
  expect(purge).toHaveBeenCalledTimes(2);
});

it.each([true, false])('uses raw cached readings for reports and retries (range columns present: %s)', async (withRange) => {
  if (!withRange) fake.sql.exec('ALTER TABLE reports DROP COLUMN level_min; ALTER TABLE reports DROP COLUMN level_max;');
  fake.sql.exec(`INSERT INTO gauges (station_no, name, lat, lon, ts_id) VALUES ('1', 'Test gauge', 57, -5, 't1');
    INSERT INTO section_gauges (slug, station_no, relation, basis, confidence, reason)
    VALUES ('${SLUG}', '1', 'on-section', 'manual', 'high', 'test');`);
  const end = Math.floor((Date.now() - HOUR) / HOUR) * HOUR + 7 * 60_000;
  const points = Array.from({ length: 450 }, (_, i) => [new Date(end - (449 - i) * 900_000).toISOString(), i === 301 ? 2 : i === 303 ? 0 : 1]);
  const paddledAt = points[301][0] as string;
  addReport('missing', { hoursAgo: 1 });
  fake.sql.prepare("UPDATE reports SET station_no = '1', paddled_at = ? WHERE id = 'missing'").run(paddledAt);
  const store = new Map<string, Response>();
  vi.stubGlobal('caches', { default: {
    match: async (req: Request) => store.get(req.url)?.clone(),
    put: async (req: Request, res: Response) => { store.set(req.url, res); },
  } });
  const fetcher = vi.fn(async () => Response.json([{ ts_id: 't1', data: points }]));
  vi.stubGlobal('fetch', fetcher);
  const pending: Promise<unknown>[] = [];
  const history = await worker.fetch(new Request('https://riverguide.test/api/gauges/1/history?period=P7D'),
    { ...env(), PUBLIC_READ_LIMITER: { limit: async () => ({ success: true }) } } as AppEnv,
    { ...ctx, waitUntil: (task: Promise<unknown>) => pending.push(task) } as ExecutionContext);
  expect(history.status).toBe(200);
  const graph = await history.json() as { points: Array<{ t: string; v: number }> };
  expect(graph.points.some((p) => p.t === points[302][0])).toBe(false);
  expect(Math.max(...graph.points.map((p) => p.v))).toBe(2);
  await Promise.all(pending);
  expect((await getReport(db, 'missing', null))?.level).toBe(2);
  if (withRange) expect(fake.sql.prepare("SELECT level_min, level_max FROM reports WHERE id = 'missing'").get())
    .toMatchObject({ level_min: 1, level_max: 2 });
  // This exact reading falls between the graph bucket extremes.
  const res = await call('POST', `/api/sections/${SLUG}/reports`, await signDevice(SECRET), {
    verdict: 'good', paddled_at: points[302][0],
  });
  expect(res.status).toBe(201);
  const { report } = await res.json() as { report: CommunityReport };
  expect(report.level).toBe(1);
  if (withRange) expect(fake.sql.prepare('SELECT level_min, level_max FROM reports WHERE id = ?').get(report.id))
    .toMatchObject({ level_min: 1, level_max: 2 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
