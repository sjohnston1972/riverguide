import { describe, expect, it } from 'vitest';
import { direction, type ForecastModel, gridIndex, predictLevels, predictOutlook, RAIN_NODES } from '../src/shared/forecast.ts';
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
const rain = (today: number, tomorrow = 0, pending?: number) => ({ yesterday: 0, today, tomorrow, dayAfter: 0, ...(pending == null ? {} : { pending }) });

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
  });

  it('lifts the top of the range by a quarter of how far today’s peak could beat the estimate', () => {
    const o = predictOutlook(model, 0.4, rain(20), 0, { yesterday: 0.35, today: null });
    // From today’s estimate the top is 0.85; today could reach 0.35 + 0.9 = 1.25, 0.4 above the estimate.
    expect(o.tomorrow.hi).toBeCloseTo(0.95, 3);
    // The day after's range gets no lift: tomorrow's 0.05 up and its own 0.05, as independent errors.
    expect(o.dayAfter.hi).toBeCloseTo(0.75 + Math.hypot(0.05, 0.05), 3);
    for (const p of [o.tomorrow, o.dayAfter]) {
      expect(p.lo).toBeLessThanOrEqual(p.level);
      expect(p.level).toBeLessThanOrEqual(p.hi);
    }
  });

  it('uses the peak already seen today when that is higher than the estimate', () => {
    const o = predictOutlook(model, 1.0, rain(20), 0, { yesterday: 0.35, today: 1.2 });
    expect(o.tomorrow.level).toBeCloseTo(1.15, 3);
  });

  it('leaves the prediction alone on a day with little rain, or when yesterday’s peak is unknown', () => {
    expect(predictOutlook(model, 0.4, rain(20, 0, 2), 0, { yesterday: 0.35, today: null })).toEqual(predictLevels(model, 0.4, rain(20), 0));
    expect(predictOutlook(model, 0.4, rain(20), 0, { yesterday: null, today: null })).toEqual(predictLevels(model, 0.4, rain(20), 0));
    expect(predictOutlook(model, 0.4, rain(20), 0, null)).toEqual(predictLevels(model, 0.4, rain(20), 0));
  });
});

describe('predictOutlook as the rain yet to show goes from a little to a lot', () => {
  const peaks = { yesterday: 0.35, today: null };
  const at = (pending: number) => predictOutlook(model, 0.4, rain(20, 0, pending), 0, peaks).tomorrow;

  it('phases the rain-day prediction in between 2 and 5 mm', () => {
    const plain = predictLevels(model, 0.4, rain(20), 0).tomorrow;
    expect(at(2)).toEqual(plain);
    // Half way: between the plain 0.35 (range 0.3 to 0.4) and the rain-day 0.8 (range 0.3 to 0.95).
    expect(at(3.5)).toEqual({ level: 0.575, lo: 0.3, hi: 0.675 });
    expect(at(5)).toEqual(at(40));
    expect(at(5).level).toBeCloseTo(0.8, 3);
  });

  it('has no step: a tenth of a millimetre never moves the peak by more than a couple of centimetres', () => {
    for (let mm = 0; mm < 8; mm += 0.1) expect(Math.abs(at(mm + 0.1).level - at(mm).level)).toBeLessThan(0.02);
    // The step this replaces was 0.45 m between 4.9 and 5.0 mm.
    expect(Math.abs(at(5).level - at(4.9).level)).toBeLessThan(0.02);
  });

  it('goes by today’s total when the rain yet to show is not known', () => {
    expect(predictOutlook(model, 0.4, rain(20), 0, peaks)).toEqual(predictOutlook(model, 0.4, rain(20, 0, 20), 0, peaks));
    expect(predictOutlook(model, 0.4, rain(1.9), 0, peaks)).toEqual(predictLevels(model, 0.4, rain(1.9), 0));
  });
});

describe('predictOutlook late on a wet day, once the rain has fallen and shown', () => {
  // 20 mm fell this morning; the river peaked at 1.2 m and is back down to 0.4 m. Tomorrow is dry.
  const peaks = { yesterday: 0.35, today: 1.2 };

  it('predicts from the level now, not from the peak the river has come down from', () => {
    const o = predictOutlook(model, 0.4, rain(20, 0, 0), -0.3, peaks);
    expect(o).toEqual(predictLevels(model, 0.4, rain(20), -0.3));
    expect(direction(0.4, o.tomorrow)).toBe('fall');
  });

  it('still predicts from today’s peak while rain is yet to show', () => {
    const o = predictOutlook(model, 0.4, rain(20, 0, 12), -0.3, peaks);
    expect(o.tomorrow.level).toBeCloseTo(1.15, 3);
    expect(direction(0.4, o.tomorrow)).toBe('rise');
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

  it('counts the 09:00 reading for both days', () => {
    const atNine = stored.filter(([h]) => h <= hour('2026-11-15T09:00:00Z'));
    expect(waterDayPeaks(atNine, '2026-11-15')).toEqual({ yesterday: 0.48, today: 0.48 });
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
