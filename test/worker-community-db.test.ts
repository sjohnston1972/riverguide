import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getReport, listReports } from '../src/worker/community.ts';
import type { AppEnv } from '../src/worker/env.ts';
import { DEVICE_COOKIE, signDevice } from '../src/worker/guard.ts';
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
