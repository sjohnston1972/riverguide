import { describe, expect, it } from 'vitest';
import { type ForecastModel, RAIN_NODES } from '../src/shared/forecast.ts';
import { ACCURACY_KEY, outlookAccuracy, type SnapshotGaugeRow, snapshotOf, storeAccuracy } from '../src/worker/learning.ts';
import { sqliteD1 } from './sqlite-d1.ts';

const now = new Date('2026-11-29T07:22:00Z');
const cells = 2 * RAIN_NODES.length * RAIN_NODES.length;
const model: ForecastModel = { usable: true, skill: 0.3, skill_wet: 0.2, days: 900, levels: [0.2, 2], med: Array(cells).fill(0.1), p10: Array(cells).fill(-0.05), p90: Array(cells).fill(0.3) };
const row = (outlook: unknown): SnapshotGaugeRow => ({
  station_no: 'G1',
  level: 1,
  level_at: '2026-11-29T07:00:00.000Z',
  level_day_ago: 0.9,
  level_day_ago_at: '2026-11-28T07:00:00.000Z',
  forecast_model: JSON.stringify(model),
  rain: JSON.stringify({ day: '2026-11-29', yesterday: 0, today: 0, tomorrow: 0, dayAfter: 0, at: '2026-11-29T07:00:00.000Z' }),
  outlook: JSON.stringify(outlook),
});

describe('snapshots keep tomorrow as the site showed it', () => {
  it('saves the shown numbers alongside the raw model', () => {
    const shown = { basis: 'model', direction: 'rise', tomorrow: { level: 1.15, lo: 1, hi: 1.4 }, day_after: { level: 1.3, lo: 1.1, hi: 1.6 }, at: '2026-11-29T07:15:00.000Z' };
    expect(snapshotOf(row(shown), now)).toMatchObject({ t1: 1.1, shown_t1: 1.15, shown_t1_lo: 1, shown_t1_hi: 1.4, shown_t2: 1.3, shown_t2_lo: 1.1, shown_t2_hi: 1.6 });
  });

  it('has none for a direction only, or an outlook from before midnight', () => {
    expect(snapshotOf(row({ basis: 'trend', direction: 'steady', tomorrow: null, at: '2026-11-29T07:15:00.000Z' }), now)!.shown_t1).toBeNull();
    const yesterday = { basis: 'model', direction: 'rise', tomorrow: { level: 1.15, lo: 1, hi: 1.4 }, at: '2026-11-28T23:45:00.000Z' };
    expect(snapshotOf(row(yesterday), now)!.shown_t1).toBeNull();
  });
});

describe('published accuracy', () => {
  it('needs enough checked outlooks to say anything', () => {
    expect(outlookAccuracy([{ level_now: 1, p: 1, lo: 0.9, hi: 1.1, actual: 1 }], 30, now)).toBeNull();
  });

  it('is the share inside the range, the median miss, and how often it beat "the same as today"', () => {
    const rows = Array.from({ length: 400 }, (_, i) => ({ level_now: 1, p: 1.2, lo: 1.1, hi: 1.3, actual: i % 4 === 0 ? 1.5 : 1.2 + (i % 2 ? 0.02 : -0.02) }));
    expect(outlookAccuracy(rows, 30, now)).toEqual({ days: 30, checked: 400, inside: 0.75, median_miss: 0.02, beat_same: 1, at: now.toISOString() });
  });

  it('is worked out from the last 30 checked days of outlooks that showed numbers, as shown', async () => {
    const fake = await sqliteD1();
    const insert = fake.sql.prepare(
      `INSERT INTO outlook_snapshots (station_no, issued_day, issued_at, level_now, rain_today, rain_tomorrow, rain_day_after, shown_basis, t1, t1_lo, t1_hi, actual_t1, shown_t1, shown_t1_lo, shown_t1_hi)
       VALUES (?, ?, '', 1, 0, 0, 0, ?, 1.2, 1.1, 1.3, ?, ?, ?, ?)`,
    );
    for (let s = 0; s < 10; s++) {
      for (let d = 1; d <= 40; d++) {
        const day = `2026-10-${String(d).padStart(2, '0')}`.replace(/^2026-10-(3[2-9]|4\d)$/, (_, n) => `2026-11-${String(Number(n) - 31).padStart(2, '0')}`);
        // Shown corrected up to 1.5 on station 0: its peaks land inside the shown range, not the raw one.
        insert.run(`S${s}`, day, 'model', s === 0 ? 1.5 : 1.2, s === 0 ? 1.5 : null, s === 0 ? 1.4 : null, s === 0 ? 1.6 : null);
      }
    }
    // A direction-only gauge's outlooks don't count, nor do unchecked ones.
    insert.run('T', '2026-11-05', 'trend', 1.5, null, null, null);
    insert.run('U', '2026-11-09', 'model', null, null, null, null);
    const stats = await storeAccuracy(fake as unknown as D1Database, now);
    expect(stats).toMatchObject({ days: 30, checked: 300, inside: 1, median_miss: 0 });
    const stored = fake.sql.prepare('SELECT value FROM site_stats WHERE key = ?').get(ACCURACY_KEY) as { value: string };
    expect(JSON.parse(stored.value)).toEqual(stats);
  });
});
