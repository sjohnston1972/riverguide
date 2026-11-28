import { describe, expect, it } from 'vitest';
import { type ForecastModel, gridIndex, RAIN_NODES } from '../src/shared/forecast.ts';
import { type SnapshotGaugeRow, snapshotOf } from '../src/worker/learning.ts';
import { computeOutlook, pendingRain, type StoredRain } from '../src/worker/outlook.ts';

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

describe('pendingRain: today’s rain the river has yet to show', () => {
  // Open-Meteo’s hours for yesterday, today and tomorrow in UK time: 1 mm in every hour of today, 5 mm in every other hour.
  const times: string[] = [];
  const mm: Array<number | null> = [];
  for (const day of ['2026-11-14', '2026-11-15', '2026-11-16']) {
    for (let h = 0; h < 24; h++) {
      times.push(`${day}T${String(h).padStart(2, '0')}:00`);
      mm.push(day === '2026-11-15' ? 1 : 5);
    }
  }
  const pending = (iso: string) => pendingRain(times, mm, '2026-11-15', new Date(iso));

  it('is the whole of today’s rain first thing, when none of it is over nine hours old', () => {
    expect(pending('2026-11-15T00:05:00Z')).toBe(24);
    expect(pending('2026-11-15T07:15:00Z')).toBe(24);
    expect(pending('2026-11-15T09:00:00Z')).toBe(23);
  });

  it('later leaves out the hours that ended more than nine hours ago', () => {
    // At 21:30 the hours ending 13:00 to 23:00 count: the last nine and the two to come.
    expect(pending('2026-11-15T21:30:00Z')).toBe(11);
  });

  it('reads the clock in UK time, and takes a missing hour as dry', () => {
    // 21:30 UTC in summer is 22:30 in the UK: one hour fewer.
    const summer = times.map((t) => t.replace('2026-11', '2026-07'));
    expect(pendingRain(summer, mm, '2026-07-15', new Date('2026-07-15T21:30:00Z'))).toBe(10);
    const gap = mm.map((v, i) => (times[i] === '2026-11-15T12:00' ? null : v));
    expect(pendingRain(times, gap, '2026-11-15', new Date('2026-11-15T07:15:00Z'))).toBe(23);
  });
});

describe('the outlook on the evening of a wet day', () => {
  // 20 mm fell before 09:00; by 21:30 the river has peaked at 1.2 m and dropped back to 0.4 m.
  const evening = Date.parse('2026-11-15T21:30:00Z');
  const fallen = (pending?: number): StoredRain => ({ day: '2026-11-15', yesterday: 0, today: 20, tomorrow: 0, dayAfter: 0, at: '2026-11-15T21:00:00.000Z', ...(pending == null ? {} : { pending }) });

  it('says the river will drop once none of the rain is still to show', () => {
    const o = computeOutlook(0.4, 'falling', model, fallen(0), evening, -0.3, null, { yesterday: 0.35, today: 1.2 });
    expect(o).toMatchObject({ basis: 'model', direction: 'fall' });
    expect(o!.tomorrow!.level).toBeCloseTo(0.35, 3);
  });

  it('would say rise from the day’s total alone, as rain stored before the change still does', () => {
    expect(computeOutlook(0.4, 'falling', model, fallen(), evening, -0.3, null, { yesterday: 0.35, today: 1.2 })).toMatchObject({ direction: 'rise' });
  });
});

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
