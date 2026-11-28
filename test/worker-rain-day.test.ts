import { describe, expect, it } from 'vitest';
import { type ForecastModel, gridIndex, RAIN_NODES } from '../src/shared/forecast.ts';
import { type SnapshotGaugeRow, snapshotOf } from '../src/worker/learning.ts';
import { computeOutlook, type StoredRain } from '../src/worker/outlook.ts';

// Only the second day's rain matters: +0.5 m on 20 mm or more, otherwise -0.05 m.
const NR = RAIN_NODES.length;
const grid = (wet: number, dry: number) => {
  const out = Array(2 * NR * NR).fill(dry);
  for (let li = 0; li < 2; li++) for (let a = 0; a < NR; a++) for (let b = 4; b < NR; b++) out[gridIndex(li, a, b)] = wet;
  return out;
};
const model: ForecastModel = { usable: true, skill: 0.3, skill_wet: 0.2, days: 900, levels: [0, 3], med: grid(0.5, -0.05), p10: grid(0.2, -0.1), p90: grid(0.9, 0) };

// 07:15 on a morning with 20 mm due: the river has sat at 0.35 m since yesterday morning.
const now = new Date('2026-11-15T07:15:00Z');
const rain: StoredRain = { day: '2026-11-15', yesterday: 0, today: 20, tomorrow: 0, dayAfter: 0, at: '2026-11-15T07:00:00.000Z' };
const recent: Array<[number, number]> = [];
for (let h = Date.parse('2026-11-14T06:00:00Z') / 3_600_000; h <= Date.parse('2026-11-15T07:00:00Z') / 3_600_000; h++) recent.push([h, 0.35]);

describe('the outlook on the morning of a wet day', () => {
  it('says the river will rise, with tomorrow’s peak above the level now', () => {
    const o = computeOutlook(0.35, 'steady', model, rain, now.getTime(), 0, null, { yesterday: 0.35, today: null });
    expect(o).toMatchObject({ basis: 'model', direction: 'rise' });
    expect(o!.tomorrow!.level).toBeCloseTo(0.8, 3);
  });

  it('is saved for checking as the same prediction the site shows', () => {
    const row: SnapshotGaugeRow = {
      station_no: '133154',
      level: 0.35,
      level_at: '2026-11-15T07:00:00.000Z',
      level_day_ago: 0.35,
      level_day_ago_at: '2026-11-14T07:00:00.000Z',
      forecast_model: JSON.stringify(model),
      rain: JSON.stringify(rain),
      outlook: null,
      recent: JSON.stringify(recent),
    };
    expect(snapshotOf(row, now)!.t1).toBeCloseTo(0.8, 3);
  });
});
