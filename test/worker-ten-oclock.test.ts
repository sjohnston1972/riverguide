import { describe, expect, it, vi } from 'vitest';

const sepa = vi.hoisted(() => ({ calls: [] as Array<[string[], string, string]>, points: {} as Record<string, Array<[string, number]>>, fail: false }));
vi.mock('../src/shared/sepa.ts', async (original) => ({
  ...(await original<typeof import('../src/shared/sepa.ts')>()),
  fetchSeriesWindow: async (ids: string[], from: string, to: string) => {
    sepa.calls.push([ids, from, to]);
    if (sepa.fail) throw new Error('SEPA down');
    return ids.map((id) => ({ ts_id: id, points: (sepa.points[id] ?? []).filter(([t]) => t >= from && t <= to) }));
  },
}));

import { accuracyStats, tenOClock } from '../src/shared/accuracy.ts';
import { checkTenOClock, FORECAST_ACCURACY_KEY, forecastAccuracy, type ForecastRow, gaugeAccuracy, getForecastAccuracy } from '../src/worker/accuracy.ts';
import { addDays } from '../src/shared/status.ts';
import { type FakeD1, sqliteD1 } from './sqlite-d1.ts';

const now = new Date('2026-12-19T07:22:00Z');
const db = (f: FakeD1) => f as unknown as D1Database;

async function seeded(): Promise<FakeD1> {
  const fake = await sqliteD1();
  fake.sql.exec("INSERT INTO gauges (station_no, name, river, lat, lon, ts_id, forecast_model) VALUES ('G1', 'Bridge', 'Nith', 55, -4, 'ts1', '{}')");
  return fake;
}
function save(fake: FakeD1, day: string, over: Record<string, number | string | null> = {}): void {
  const row = { station_no: 'G1', issued_day: day, issued_at: '', level_now: 1, rain_today: 0, rain_tomorrow: 0, rain_day_after: 0, shown_basis: 'model', method: 4,
    t1: 1.2, t1_lo: 1, t1_hi: 1.4, shown_t1: 1.2, shown_t1_lo: 1, shown_t1_hi: 1.4, shown_t2: 1.3, shown_t2_lo: 1, shown_t2_hi: 1.6, ...over };
  fake.sql.prepare(`INSERT INTO outlook_snapshots (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
}

describe('10:00 UK time', () => {
  it('follows GMT and BST, the days the clocks change included', () => {
    expect(tenOClock('2026-12-18').toISOString()).toBe('2026-12-18T10:00:00.000Z');
    expect(tenOClock('2026-07-01').toISOString()).toBe('2026-07-01T09:00:00.000Z');
    expect(tenOClock('2026-03-29').toISOString()).toBe('2026-03-29T09:00:00.000Z');
    expect(tenOClock('2026-10-25').toISOString()).toBe('2026-10-25T10:00:00.000Z');
  });
});

describe('the daily 10:00 check', () => {
  const read = (fake: FakeD1) => fake.sql.prepare('SELECT issued_day, actual10_t1, actual10_t2 FROM outlook_snapshots ORDER BY issued_day').all();

  it('fills in each past day for the forecasts made one and two days before it, and nothing for today', async () => {
    const fake = await seeded();
    for (const d of ['2026-12-16', '2026-12-17', '2026-12-18']) save(fake, d);
    // 09:45 stands in on the 17th, when the 10:00 reading is missing.
    sepa.points = { ts1: [['2026-12-17T09:45:00.000Z', 1.11], ['2026-12-18T09:45:00.000Z', 1.2], ['2026-12-18T10:00:00.000Z', 1.22]] };
    sepa.calls = [];
    expect(await checkTenOClock(db(fake), now)).toBe(2);
    expect(read(fake)).toEqual([
      { issued_day: '2026-12-16', actual10_t1: 1.11, actual10_t2: 1.22 },
      { issued_day: '2026-12-17', actual10_t1: 1.22, actual10_t2: null },
      { issued_day: '2026-12-18', actual10_t1: null, actual10_t2: null },
    ]);
    expect(sepa.calls.map((c) => c[2]).sort()).toEqual(['2026-12-17T10:00:00.000Z', '2026-12-18T10:00:00.000Z']);
  });

  it('leaves the gap for the next run when SEPA fails', async () => {
    const fake = await seeded();
    save(fake, '2026-12-17');
    sepa.fail = true;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await checkTenOClock(db(fake), now)).toBe(0);
    sepa.fail = false;
    quiet.mockRestore();
    expect(read(fake)).toEqual([{ issued_day: '2026-12-17', actual10_t1: null, actual10_t2: null }]);
  });
});

describe('scoring', () => {
  it('counts a miss of exactly 10 cm as close, and reads a positive bias as too high', () => {
    const c = (forecast: number, actual: number) => ({ forecast, lo: forecast - 0.1, hi: forecast + 0.1, now: 1, actual });
    expect(accuracyStats([c(1.1, 1), c(1.5, 1.2), c(1.4, 1.2), c(1, 1.3)])).toEqual({ n: 4, miss: 0.25, bias: 0.15, high: 0.5, close: 0.25, low: 0.25, inside: 0.25, beat_same: 0 });
    expect(accuracyStats([])).toBeNull();
  });

  const row = (station: string, issued: string, method: number, forecast: number): ForecastRow => ({
    station_no: station, issued_day: issued, method, level_now: 1, t1: forecast, t1_lo: 1, t1_hi: 1.4, t2: null, t2_lo: null, t2_hi: null, t1_ten: 1, t2_ten: 1, t1_peak: 1.1, t2_peak: 1.1,
  });

  it('totals the last 30 days, trends further back, and dates a change of method', () => {
    const rows: ForecastRow[] = [];
    for (let g = 0; g < 25; g++) for (let d = 1; d <= 60; d++) rows.push(row(`G${g}`, addDays('2026-12-19', -d - 1), d > 20 ? 3 : 4, d > 20 ? 1.5 : 1.2));
    const a = forecastAccuracy(rows, [{ station_no: 'G0', name: 'A', river: null }, { station_no: 'X', name: 'Never forecast', river: null }], now);
    expect(a.totals.t1.ten).toMatchObject({ n: 25 * 30, miss: 0.2, high: 1 });
    expect(a.totals.t1.peak).toMatchObject({ miss: 0.1, bias: 0.1 });
    expect(a.totals.t2.ten).toBeNull();
    expect(a.daily).toHaveLength(60);
    expect(a.daily[0]).toEqual({ day: '2026-10-20', miss: { t1: { ten: 0.5, peak: 0.4 }, t2: { ten: null, peak: null } }, same: { t1: { ten: 0, peak: 0.1 }, t2: { ten: null, peak: null } } });
    expect(a.method_changes).toEqual(['2026-11-29']);
    expect(a.gauges).toEqual([{ station_no: 'G0', name: 'A', river: null, t1: { ten: { n: 30, miss: 0.2, bias: 0.2 }, peak: { n: 30, miss: 0.1, bias: 0.1 } }, t2: { ten: null, peak: null } }]);
  });

  it('is worked out on the first visit and stored; direction-only forecasts are left out', async () => {
    const fake = await seeded();
    save(fake, '2026-12-16', { actual10_t1: 1.1 });
    save(fake, '2026-12-15', { actual10_t1: 1.1, shown_basis: 'trend' });
    const a = await getForecastAccuracy(db(fake), now);
    expect(a.totals.t1.ten).toMatchObject({ n: 1, miss: 0.1 });
    expect(fake.sql.prepare('SELECT count(*) AS n FROM site_stats WHERE key = ?').get(FORECAST_ACCURACY_KEY)).toEqual({ n: 1 });
  });
});

describe('one gauge, day by day', () => {
  it('lines up both forecasts for a day with what happened on it', async () => {
    const fake = await seeded();
    save(fake, '2026-12-15', { actual10_t1: 1.05, actual10_t2: 1.1, actual_t2: 1.5 });
    save(fake, '2026-12-16', { actual10_t1: 1.1, shown_t2: null });
    const g = await gaugeAccuracy(db(fake), 'G1', now);
    expect(g?.days).toEqual([
      { day: '2026-12-16', t1: { level: 1.2, lo: 1, hi: 1.4 }, t2: null, ten: 1.05, peak: null },
      { day: '2026-12-17', t1: { level: 1.2, lo: 1, hi: 1.4 }, t2: { level: 1.3, lo: 1, hi: 1.6 }, ten: 1.1, peak: 1.5 },
      { day: '2026-12-18', t1: null, t2: null, ten: null, peak: null },
    ]);
    expect(await gaugeAccuracy(db(fake), 'nope', now)).toBeNull();
  });
});
