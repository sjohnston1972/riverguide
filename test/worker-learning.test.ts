import { describe, expect, it } from 'vitest';
import { type ForecastModel, OUTLOOK_METHOD, RAIN_NODES } from '../src/shared/forecast.ts';
import type { LearnedOutlook } from '../src/shared/learning.ts';
import { newPeaks, relearn, type SnapshotGaugeRow, snapshotOf, takeSnapshots } from '../src/worker/learning.ts';
import { addDays } from '../src/shared/status.ts';
import { computeOutlook } from '../src/worker/outlook.ts';
import { type SqliteDb, sqliteD1 } from './sqlite-d1.ts';

const now = new Date('2026-10-28T07:15:00Z');
const rain = { day: '2026-10-28', yesterday: 3, today: 4, tomorrow: 10, dayAfter: 1, at: '2026-10-28T07:00:00.000Z' };
// A flat model: the peak rises 0.1 m (range -0.05..+0.3) whatever the inputs.
const cells = 2 * RAIN_NODES.length * RAIN_NODES.length;
const model: ForecastModel = {
  usable: true,
  skill: 0.3,
  skill_wet: 0.2,
  days: 900,
  levels: [0.2, 2],
  med: Array(cells).fill(0.1),
  p10: Array(cells).fill(-0.05),
  p90: Array(cells).fill(0.3),
};

const row = (over: Partial<SnapshotGaugeRow> = {}): SnapshotGaugeRow => ({
  station_no: '14888',
  level: 1,
  level_at: '2026-10-28T07:00:00.000Z',
  level_day_ago: 0.9,
  level_day_ago_at: '2026-10-27T07:00:00.000Z',
  forecast_model: JSON.stringify(model),
  rain: JSON.stringify(rain),
  outlook: JSON.stringify({ basis: 'model', direction: 'rise' }),
  ...over,
});

describe('addDays', () => {
  it('moves across month ends and clock changes', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-10-25', -1)).toBe('2026-10-24');
  });
});

describe('snapshotOf', () => {
  it('records the raw model prediction, its inputs and what the site showed', () => {
    expect(snapshotOf(row(), now)).toMatchObject({
      issued_day: '2026-10-28',
      level_now: 1,
      rain_today: 4,
      rain_tomorrow: 10,
      shown_basis: 'model',
      t1: 1.1,
      t1_lo: 0.95,
      t1_hi: 1.3,
      t2: 1.2,
      method: OUTLOOK_METHOD,
    });
    expect(snapshotOf(row(), now)!.day_change).toBe(0.1);
  });

  it('keeps direction-only gauges, without numbers', () => {
    const s = snapshotOf(
      row({ forecast_model: JSON.stringify({ usable: false, skill: 0, skill_wet: null, days: 0 }), outlook: JSON.stringify({ basis: 'trend', direction: 'fall' }) }),
      now,
    );
    expect(s).toMatchObject({ shown_basis: 'trend', shown_direction: 'fall', t1: null, t2: null });
  });

  it('skips gauges with a stale level, no model, or rain from another day', () => {
    expect(snapshotOf(row({ level_at: '2026-10-27T20:00:00.000Z' }), now)).toBeNull();
    expect(snapshotOf(row({ forecast_model: null }), now)).toBeNull();
    expect(snapshotOf(row({ rain: JSON.stringify({ ...rain, day: '2026-10-27' }) }), now)).toBeNull();
  });
});

describe('newPeaks', () => {
  const peaks = new Map([
    ['2026-10-20', 1.1],
    ['2026-10-21', 1.4],
  ]);
  it('fills in the peaks published so far and keeps ones already recorded', () => {
    expect(newPeaks({ station_no: '1', issued_day: '2026-10-20', actual_d0: null, actual_t1: null, actual_t2: null }, peaks)).toEqual([1.1, 1.4, null]);
    expect(newPeaks({ station_no: '1', issued_day: '2026-10-20', actual_d0: 1.0, actual_t1: null, actual_t2: null }, peaks)).toEqual([1.0, 1.4, null]);
  });
  it('returns null when nothing new is known', () => {
    expect(newPeaks({ station_no: '1', issued_day: '2026-10-20', actual_d0: 1.1, actual_t1: 1.4, actual_t2: null }, peaks)).toBeNull();
  });
});

describe('computeOutlook with learned corrections', () => {
  const learned = (over: Partial<LearnedOutlook>): LearnedOutlook => ({
    days: 40,
    tomorrow: { bias: 0.05, scale: 2 },
    day_after: { bias: 0, scale: 1 },
    skill: 0.2,
    demoted: false,
    at: now.toISOString(),
    method: OUTLOOK_METHOD,
    ...over,
  });
  const t = now.getTime();

  it('applies the learned bias and range scale', () => {
    const o = computeOutlook(1, 'steady', model, rain, t, 0.1, learned({}));
    expect(o?.tomorrow).toEqual({ level: 1.15, lo: 0.85, hi: 1.55 });
    expect(o?.day_after).toEqual(computeOutlook(1, 'steady', model, rain, t, 0.1)?.day_after);
  });

  it('leaves out a demoted day after, keeping tomorrow', () => {
    const o = computeOutlook(1, 'steady', model, rain, t, 0.1, learned({ day_after_demoted: true }));
    expect(o).toMatchObject({ basis: 'model', tomorrow: { level: 1.15, lo: 0.85, hi: 1.55 }, day_after: null });
  });

  it('shows a direction only for a demoted gauge', () => {
    expect(computeOutlook(1, 'steady', model, rain, t, 0.1, learned({ demoted: true }))).toMatchObject({ basis: 'trend', tomorrow: null });
  });

  it('does not apply corrections learned from another predictor’s outlooks, but keeps a demotion', () => {
    const raw = computeOutlook(1, 'steady', model, rain, t, 0.1);
    expect(computeOutlook(1, 'steady', model, rain, t, 0.1, learned({ method: OUTLOOK_METHOD - 1 }))).toEqual(raw);
    expect(computeOutlook(1, 'steady', model, rain, t, 0.1, learned({ method: undefined }))).toEqual(raw);
    expect(computeOutlook(1, 'steady', model, rain, t, 0.1, learned({ method: undefined, demoted: true }))).toMatchObject({ basis: 'trend', tomorrow: null });
  });
});

describe('the daily job and the predictor’s method', () => {
  const addGauge = (sql: SqliteDb, station: string, learned: LearnedOutlook | null) =>
    sql
      .prepare(
        `INSERT INTO gauges (station_no, name, lat, lon, ts_id, level, level_at, level_day_ago, level_day_ago_at, forecast_model, rain, outlook, learned)
         VALUES (?, 'Test', 56, -4, ?, 1, ?, 0.9, ?, ?, ?, NULL, ?)`,
      )
      .run(station, `ts-${station}`, '2026-10-28T07:00:00.000Z', '2026-10-27T07:00:00.000Z', JSON.stringify(model), JSON.stringify(rain), learned && JSON.stringify(learned));
  // 40 checked days on which the peak came in about 0.2 m above the prediction: enough for a bias to be learned.
  const addChecked = (sql: SqliteDb, station: string, method: number | null) => {
    for (let i = 40; i >= 1; i--) {
      sql
        .prepare(
          `INSERT INTO outlook_snapshots (station_no, issued_day, issued_at, level_now, rain_today, rain_tomorrow, rain_day_after, t1, t1_lo, t1_hi, t2, t2_lo, t2_hi, actual_t1, actual_t2, method)
           VALUES (?, ?, ?, 1, 0, 0, 0, 1.1, 0.95, 1.3, 1.2, 0.9, 1.6, ?, 1.2, ?)`,
        )
        .run(station, addDays('2026-10-28', -i), now.toISOString(), 1.3 + (i % 3) * 0.01, method);
    }
  };

  it('saves each snapshot with the method that made it', async () => {
    const fake = await sqliteD1();
    addGauge(fake.sql, 'A', null);
    expect(await takeSnapshots(fake as unknown as D1Database, now)).toBe(1);
    expect(fake.sql.prepare('SELECT method FROM outlook_snapshots').all()).toEqual([{ method: OUTLOOK_METHOD }]);
  });

  it('learns only from outlooks made by the current predictor', async () => {
    const fake = await sqliteD1();
    const old: LearnedOutlook = { days: 29, tomorrow: { bias: 0.15, scale: 1 }, day_after: { bias: 0, scale: 1 }, skill: null, demoted: false, at: now.toISOString() };
    for (const [station, method] of [['OLD', OUTLOOK_METHOD - 1], ['NONE', null], ['NEW', OUTLOOK_METHOD]] as Array<[string, number | null]>) {
      addGauge(fake.sql, station, station === 'NEW' ? null : old);
      addChecked(fake.sql, station, method);
    }
    expect(await relearn(fake as unknown as D1Database, now)).toBe(1);
    const stored = (station: string) => JSON.parse(String(fake.sql.prepare('SELECT learned FROM gauges WHERE station_no = ?').get(station)!.learned)) as LearnedOutlook;
    expect(stored('NEW').method).toBe(OUTLOOK_METHOD);
    expect(stored('NEW').tomorrow.bias).toBeGreaterThan(0.1);
    // Gauges with nothing checked under this predictor keep what they had, which computeOutlook no longer applies.
    expect(stored('OLD')).toEqual(old);
    expect(stored('NONE')).toEqual(old);
  });

  it('learns only from peaks known by each day, as recorded', async () => {
    const fake = await sqliteD1();
    addGauge(fake.sql, 'LATE', null);
    addChecked(fake.sql, 'LATE', OUTLOOK_METHOD);
    // Every peak recorded as known only today: on none of the earlier days could it have been learned from.
    fake.sql.prepare('UPDATE outlook_snapshots SET actual_t1_known = ?, actual_t2_known = ?').run('2026-10-28', '2026-10-28');
    await relearn(fake as unknown as D1Database, now);
    const stored = JSON.parse(String(fake.sql.prepare("SELECT learned FROM gauges WHERE station_no = 'LATE'").get()!.learned)) as LearnedOutlook;
    expect(stored.tomorrow).toEqual({ bias: 0, scale: 1 });
  });
});
