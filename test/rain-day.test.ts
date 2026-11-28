import { describe, expect, it } from 'vitest';
import { type ForecastModel, gridIndex, predictLevels, predictOutlook, RAIN_NODES } from '../src/shared/forecast.ts';
import { type StoredRecent, waterDayPeaks } from '../src/shared/recent.ts';

// A model where only the second day's rain matters, as in the fitted grids: the peak rises 0.5 m
// (range +0.2..+0.9) on 20 mm or more, and otherwise drops 0.05 m (range -0.1..0).
const NR = RAIN_NODES.length;
const grid = (wet: number, dry: number) => {
  const out = Array(2 * NR * NR).fill(dry);
  for (let li = 0; li < 2; li++) for (let a = 0; a < NR; a++) for (let b = 4; b < NR; b++) out[gridIndex(li, a, b)] = wet;
  return out;
};
const model: ForecastModel = { usable: true, skill: 0.3, skill_wet: 0.2, days: 900, levels: [0, 3], med: grid(0.5, -0.05), p10: grid(0.2, -0.1), p90: grid(0.9, 0) };
const rain = (today: number, tomorrow = 0) => ({ yesterday: 0, today, tomorrow, dayAfter: 0 });

describe('predictOutlook on a day with rain still to show in the river', () => {
  it('predicts tomorrow from the peak the rain should bring today, not from the level before it', () => {
    const o = predictOutlook(model, 0.4, rain(20), 0, { yesterday: 0.35, today: null });
    // Today's peak: 0.35 + 0.5 = 0.85; tomorrow (dry): 0.85 - 0.05.
    expect(o.tomorrow.level).toBeCloseTo(0.8, 3);
    expect(o.dayAfter.level).toBeCloseTo(0.75, 3);
  });

  it('keeps the range wide enough to cover the rain not arriving', () => {
    const o = predictOutlook(model, 0.4, rain(20), 0, { yesterday: 0.35, today: null });
    const plain = predictLevels(model, 0.4, rain(20), 0);
    expect(o.tomorrow.lo).toBe(plain.tomorrow.lo);
    expect(o.tomorrow.hi).toBeCloseTo(0.85, 3);
  });

  it('uses the peak already seen today when that is higher than the estimate', () => {
    const o = predictOutlook(model, 1.0, rain(20), 0, { yesterday: 0.35, today: 1.2 });
    expect(o.tomorrow.level).toBeCloseTo(1.15, 3);
  });

  it('leaves the prediction alone on a day with little rain, or when yesterday’s peak is unknown', () => {
    expect(predictOutlook(model, 0.4, rain(4.9), 0, { yesterday: 0.35, today: null })).toEqual(predictLevels(model, 0.4, rain(4.9), 0));
    expect(predictOutlook(model, 0.4, rain(20), 0, { yesterday: null, today: null })).toEqual(predictLevels(model, 0.4, rain(20), 0));
    expect(predictOutlook(model, 0.4, rain(20), 0, null)).toEqual(predictLevels(model, 0.4, rain(20), 0));
  });
});

describe('waterDayPeaks (SEPA’s daily peak runs 09:00 to 09:00 UTC)', () => {
  const hour = (iso: string) => Date.parse(iso) / 3_600_000;
  // Hourly readings from 08:00 on the 14th to 12:00 on the 15th: flat 0.33, 0.48 at 09:00 on the 15th, then 0.6.
  const stored: StoredRecent = [];
  for (let h = hour('2026-11-14T08:00:00Z'); h <= hour('2026-11-15T12:00:00Z'); h++) {
    stored.push([h, h < hour('2026-11-15T09:00:00Z') ? 0.33 : h === hour('2026-11-15T09:00:00Z') ? 0.48 : 0.6]);
  }
  stored[0][1] = 0.9; // 08:00 on the 14th belongs to the 13th's day

  it('gives yesterday’s peak up to and including 09:00 today, and today’s since', () => {
    expect(waterDayPeaks(stored, '2026-11-15')).toEqual({ yesterday: 0.48, today: 0.6 });
  });

  it('has no peak for today before 09:00, and takes yesterday’s from what there is so far', () => {
    const early = stored.filter(([h]) => h <= hour('2026-11-15T07:00:00Z'));
    expect(waterDayPeaks(early, '2026-11-15')).toEqual({ yesterday: 0.33, today: null });
  });

  it('gives no peak for yesterday from under half a day of readings', () => {
    const sparse = stored.filter(([h]) => h >= hour('2026-11-15T00:00:00Z'));
    expect(waterDayPeaks(sparse, '2026-11-15').yesterday).toBeNull();
    expect(waterDayPeaks(null, '2026-11-15')).toEqual({ yesterday: null, today: null });
  });
});
