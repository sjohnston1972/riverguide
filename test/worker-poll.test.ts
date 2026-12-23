import { describe, expect, it, vi } from 'vitest';
import { type GaugePollRow, nextGaugeState, type PollFetched, pollReadings, rainIsDue, refreshGaugeMetadata, refreshRisingFallingIds, thinHistory } from '../src/worker/poll.ts';
import { sqliteD1 } from './sqlite-d1.ts';
import type { StoredRain } from '../src/worker/outlook.ts';

const now = new Date('2026-10-08T12:00:00Z');
const rain: StoredRain = { day: '2026-10-08', yesterday: 0, today: 1, tomorrow: 1, dayAfter: 0, at: '2026-10-08T11:30:00.000Z' };
// A model that is not usable gives a trend-based outlook, which is enough to exercise the write logic.
const model = JSON.stringify({ usable: false, skill: 0, skill_wet: null, days: 0 });

const row = (over: Partial<GaugePollRow> = {}): GaugePollRow => ({
  station_no: '1',
  ts_id: 't1',
  rf_ts_id: 'r1',
  lat: 57,
  lon: -5,
  level: 0.5,
  level_at: '2026-10-08T11:45:00.000Z',
  level_hour_ago: 0.5,
  level_day_ago: 0.6,
  level_day_ago_at: '2026-10-07T11:45:00.000Z',
  trend_sepa: 0,
  trend_sepa_at: '2026-10-08T11:45:00.000Z',
  forecast_model: null,
  learned: null,
  rain: null,
  outlook: null,
  recent: null,
  ...over,
});

const none = (): PollFetched => ({ levels: new Map(), dayAgo: new Map(), flags: new Map(), rain: new Map(), readings: new Map() });

describe('nextGaugeState', () => {
  it('skips the write when nothing changed', () => {
    const f = none();
    f.levels.set('1', { level: 0.5, at: '2026-10-08T11:45:00.000Z', hourAgo: 0.5 });
    expect(nextGaugeState(row(), f, now)).toBeNull();
  });

  it('writes a new reading and keeps stored values for anything not fetched', () => {
    const f = none();
    f.levels.set('1', { level: 0.55, at: '2026-10-08T12:00:00.000Z', hourAgo: 0.5 });
    const n = nextGaugeState(row(), f, now);
    expect(n).toMatchObject({ level: 0.55, level_at: '2026-10-08T12:00:00.000Z', level_day_ago: 0.6, trend_sepa: 0 });
  });

  it('keeps the stored reading when the fetch for that gauge failed', () => {
    const n = nextGaugeState(row({ level: 0.7 }), none(), now);
    expect(n).toBeNull();
  });

  it('computes an outlook for a modelled gauge and leaves it alone while it is unchanged and recent', () => {
    const f = none();
    f.rain.set('1', rain);
    const first = nextGaugeState(row({ forecast_model: model }), f, now)!;
    expect(first.outlook).not.toBeNull();
    expect(JSON.parse(first.outlook!).direction).toBeDefined();

    const later = new Date(now.getTime() + 15 * 60_000);
    expect(nextGaugeState(row({ forecast_model: model, rain: first.rain, outlook: first.outlook }), none(), later)).toBeNull();
  });

  it('rewrites an unchanged outlook once it is an hour old, so the API keeps accepting it', () => {
    const f = none();
    f.rain.set('1', rain);
    const first = nextGaugeState(row({ forecast_model: model }), f, now)!;
    const later = new Date(now.getTime() + 61 * 60_000);
    const n = nextGaugeState(row({ forecast_model: model, rain: first.rain, outlook: first.outlook }), none(), later);
    expect(n).not.toBeNull();
    expect(JSON.parse(n!.outlook!).at).toBe(later.toISOString());
  });

  it('rewrites an otherwise identical outlook when the UK issue day changes', () => {
    const before = new Date('2026-10-08T22:55:00Z');
    const after = new Date('2026-10-08T23:10:00Z');
    const gauge = row({ forecast_model: model, level_at: before.toISOString() });
    const f = none();
    f.rain.set('1', { ...rain, at: before.toISOString() });
    const first = nextGaugeState(gauge, f, before)!;
    f.rain.set('1', { ...rain, day: '2026-10-09', at: after.toISOString() });
    const next = nextGaugeState({ ...gauge, rain: first.rain, outlook: first.outlook }, f, after);
    expect(JSON.parse(next!.outlook!).at).toBe(after.toISOString());
  });

  it('clears the outlook when a refresh is missing a required rain total', () => {
    const f = none();
    f.rain.set('1', rain);
    const gauge = row({ forecast_model: model });
    const first = nextGaugeState(gauge, f, now)!;
    f.rain.set('1', null);
    expect(nextGaugeState({ ...gauge, rain: first.rain, outlook: first.outlook }, f, now)).toMatchObject({ rain: null, outlook: null });
  });

  it('clears the outlook when the reading goes stale', () => {
    const stored = JSON.stringify({ basis: 'trend', direction: 'steady', tomorrow: null, day_after: null, rain_today_mm: 1, rain_tomorrow_mm: 1, at: now.toISOString() });
    const n = nextGaugeState(row({ forecast_model: model, rain: JSON.stringify(rain), outlook: stored, level_at: '2026-10-08T07:00:00.000Z' }), none(), now);
    expect(n?.outlook).toBeNull();
  });

  it('adds fetched readings to the last two days of hourly levels, and skips the write when they add nothing new', () => {
    const f = none();
    f.readings.set('1', [
      ['2026-10-08T11:00:00.000Z', 0.48],
      ['2026-10-08T11:15:00.000Z', 0.49],
      ['2026-10-08T11:45:00.000Z', 0.5],
    ]);
    const stored = JSON.stringify([[Date.parse('2026-10-08T10:00:00Z') / 3_600_000, 0.47]]);
    const n = nextGaugeState(row({ recent: stored }), f, now)!;
    expect(JSON.parse(n.recent!)).toEqual([
      [Date.parse('2026-10-08T10:00:00Z') / 3_600_000, 0.47],
      [Date.parse('2026-10-08T11:00:00Z') / 3_600_000, 0.48],
    ]);
    expect(nextGaugeState(row({ recent: n.recent }), f, now)).toBeNull();
  });

  it('records an empty history for a gauge SEPA had nothing for, so it is not fetched again', () => {
    const f = none();
    f.readings.set('1', []);
    expect(nextGaugeState(row(), f, now)?.recent).toBe('[]');
  });
});

describe('rainIsDue', () => {
  it('is due when missing, older than ~an hour, or from an earlier UK day', () => {
    expect(rainIsDue(null, now)).toBe(true);
    expect(rainIsDue(JSON.stringify(rain), now)).toBe(false);
    expect(rainIsDue(JSON.stringify({ ...rain, at: '2026-10-08T10:30:00.000Z' }), now)).toBe(true);
    // 00:05 BST on the 9th is still 23:05Z on the 8th: the UK day has changed, so refetch.
    const justAfterMidnight = new Date('2026-10-08T23:05:00Z');
    expect(rainIsDue(JSON.stringify({ ...rain, at: '2026-10-08T22:50:00.000Z' }), justAfterMidnight)).toBe(true);
  });
});

it('preserves short peaks and dips when thinning long history', () => {
  const points = Array.from({ length: 900 }, (_, i) => ({
    t: new Date(i * 900_000).toISOString(), v: i === 17 ? 4 : i === 18 ? 0 : 1,
  }));
  const result = thinHistory(points);
  expect(result.length).toBeLessThanOrEqual(400);
  expect(result).toEqual(points.filter((p) => result.includes(p)));
  for (const i of [0, 17, 18, points.length - 1]) expect(result).toContain(points[i]);
});

it('uses stored day-ago readings, limits SEPA fallback to trend models and fetches rain once per cell', async () => {
  const fake = await sqliteD1();
  const param = fake.sql.prepare('INSERT INTO gauges (station_no, name, lat, lon, ts_id, recent, forecast_model) VALUES (?, ?, ?, -5, ?, ?, ?)');
  const trend = JSON.stringify({ usable: true, deltas: [0, 1] });
  const hour = Date.parse('2026-10-07T12:00:00Z') / 3_600_000;
  param.run('1', 'One', 57.001, 't1', JSON.stringify([[hour, 0.42]]), trend);
  param.run('2', 'Two', 57.002, 't2', '[]', trend);
  param.run('3', 'Three', 57, 't3', '[]', null);
  const fetcher = vi.fn(async (input: string) => {
    const url = new URL(input);
    if (url.hostname === 'api.open-meteo.com') {
      return Response.json({ daily: {
        time: ['2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10'],
        precipitation_sum: [1, 2, 3, 4],
      } });
    }
    if (url.searchParams.has('from')) return Response.json([{ ts_id: 't2', data: [['2026-10-07T12:00:00Z', 0.5]] }]);
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    await pollReadings(fake as unknown as D1Database, now);
    const calls = fetcher.mock.calls.map(([url]) => new URL(url));
    expect(calls.filter((u) => u.searchParams.has('from')).map((u) => u.searchParams.get('ts_id'))).toEqual(['t2']);
    expect(calls.filter((u) => u.hostname === 'api.open-meteo.com').map((u) => Number(u.searchParams.get('latitude')))).toEqual([57]);
    const gauges = fake.sql.prepare('SELECT level_day_ago, rain FROM gauges ORDER BY station_no').all();
    expect(gauges.map((g) => g.level_day_ago)).toEqual([0.42, 0.5, null]);
    expect(gauges[0].rain).toBeTruthy();
    expect(gauges[1].rain).toBe(gauges[0].rain);
    fake.sql.exec("UPDATE gauges SET rain = NULL WHERE station_no = '2'");
    fetcher.mockClear();
    await pollReadings(fake as unknown as D1Database, now);
    expect(fetcher.mock.calls.some(([url]) => new URL(url).hostname === 'api.open-meteo.com')).toBe(false);
    expect(fake.sql.prepare("SELECT rain FROM gauges WHERE station_no = '2'").get()?.rain).toBe(gauges[0].rain);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('does not rewrite unchanged rising and falling series IDs', async () => {
  const fake = await sqliteD1();
  fake.sql.exec("INSERT INTO gauges (station_no, name, lat, lon, ts_id, rf_ts_id) VALUES ('1', 'One', 57, -5, 't1', 'r1')");
  vi.stubGlobal('fetch', async () => Response.json([
    ['station_no', 'ts_id', 'parametertype_name'], ['1', 'r1', 'S'],
  ]));
  try {
    expect(await refreshRisingFallingIds(fake as unknown as D1Database)).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps stored typical levels when metadata omits them and skips identical updates', async () => {
  const fake = await sqliteD1();
  fake.sql.exec("INSERT INTO gauges (station_no, name, lat, lon, ts_id, typical_low) VALUES ('1', 'One', 57, -5, 't1', 0.3)");
  let name = 'One';
  vi.stubGlobal('fetch', async (input: string) => {
    const params = new URL(input).searchParams;
    if (params.get('request') === 'getTimeseriesList') return Response.json([['station_no', 'ts_id'], ['1', 't1']]);
    if (params.get('format') === 'objson') return Response.json([]);
    return Response.json([['station_no', 'station_name', 'station_latitude', 'station_longitude'], ['1', name, '57', '-5']]);
  });
  try {
    const db = fake as unknown as D1Database;
    expect(await refreshGaugeMetadata(db)).toBe(0);
    name = 'Updated';
    expect(await refreshGaugeMetadata(db)).toBe(1);
    expect(fake.sql.prepare('SELECT name, typical_low FROM gauges').get()).toMatchObject({ name, typical_low: 0.3 });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('after an outage asks SEPA for everything since each gauge last read, so the hourly levels have no gap', async () => {
  const fake = await sqliteD1();
  const hourOf = (iso: string) => Date.parse(iso) / 3_600_000;
  const insert = fake.sql.prepare('INSERT INTO gauges (station_no, name, lat, lon, ts_id, level, level_at, level_hour_ago, recent) VALUES (?, ?, 57, -5, ?, 0.4, ?, 0.3, ?)');
  const add = (no: string, at: string) => insert.run(no, no, `t${no}`, at, JSON.stringify([[Math.floor(hourOf(at)), 0.4]]));
  add('1', '2026-10-08T07:00:00.000Z'); // stopped with the outage
  add('2', '2026-10-08T07:45:00.000Z'); // the same outage, a little later
  add('3', '2026-10-08T11:30:00.000Z'); // up to date
  add('4', '2026-10-01T09:00:00.000Z'); // dead for a week: nothing worth catching up
  const fetcher = vi.fn(async (input: string) => {
    const q = new URL(input).searchParams;
    const from = q.get('from');
    if (!from) return Response.json([]);
    // Gauge 1 is back, with a reading every quarter of an hour; gauge 2 still has only its old one.
    const data = [];
    for (let t = Date.parse(from); t <= now.getTime(); t += 900_000) data.push([new Date(t).toISOString(), 0.5]);
    return Response.json([{ ts_id: 't1', data }, { ts_id: 't2', data: [['2026-10-08T06:45:00.000Z', 0.3], ['2026-10-08T07:45:00.000Z', 0.4]] }]);
  });
  vi.stubGlobal('fetch', fetcher);
  try {
    await pollReadings(fake as unknown as D1Database, now);
    const calls = fetcher.mock.calls.map(([url]) => new URL(url).searchParams);
    // One request for the gauges that stopped in the same hour, from an hour before the first of them stopped.
    expect(calls.filter((q) => q.has('from')).map((q) => [q.get('ts_id'), q.get('from'), q.get('to')])).toEqual([
      ['t1,t2', '2026-10-08T06:00:00.000Z', now.toISOString()],
    ]);
    expect(calls.filter((q) => q.get('period') === 'PT2H').map((q) => q.get('ts_id'))).toEqual(['t3,t4']);
    const [one, two] = fake.sql.prepare('SELECT level, level_at, level_hour_ago, recent FROM gauges ORDER BY station_no').all();
    expect(one).toMatchObject({ level: 0.5, level_at: now.toISOString(), level_hour_ago: 0.5 });
    expect(JSON.parse(one.recent as string).map(([h]: [number, number]) => h - hourOf('2026-10-08T00:00:00Z'))).toEqual([6, 7, 8, 9, 10, 11, 12]);
    expect(two).toMatchObject({ level: 0.4, level_at: '2026-10-08T07:45:00.000Z', level_hour_ago: 0.3 });
  } finally {
    vi.unstubAllGlobals();
  }
});
