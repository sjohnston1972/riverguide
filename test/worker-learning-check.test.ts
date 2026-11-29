import { expect, it, vi } from 'vitest';

const peaks = vi.hoisted(() => ({ points: [] as Array<[string, number]> }));
vi.mock('../src/shared/sepa.ts', async (original) => ({
  ...(await original<typeof import('../src/shared/sepa.ts')>()),
  fetchDayMaxIds: async () => new Map([['G1', 'ts-max']]),
  fetchSeriesValues: async () => [{ ts_id: 'ts-max', points: peaks.points }],
}));

import { checkSnapshots } from '../src/worker/learning.ts';
import { sqliteD1 } from './sqlite-d1.ts';

it('notes the day each peak was first known, and keeps it when later checks add the next one', async () => {
  const fake = await sqliteD1();
  fake.sql
    .prepare(
      `INSERT INTO outlook_snapshots (station_no, issued_day, issued_at, level_now, rain_today, rain_tomorrow, rain_day_after, t1, t1_lo, t1_hi, t2, t2_lo, t2_hi, method)
       VALUES ('G1', '2026-11-25', '2026-11-25T07:22:00Z', 1, 0, 0, 0, 1, 0.9, 1.1, 1, 0.9, 1.1, 3)`,
    )
    .run();
  const row = () => fake.sql.prepare('SELECT actual_t1, actual_t1_known, actual_t2, actual_t2_known FROM outlook_snapshots').get();

  // 28 Nov, 07:22: peaks published up to the 26th (tomorrow's), not yet the 27th (the day after's).
  peaks.points = [['2026-11-25T09:00:00Z', 1.2], ['2026-11-26T09:00:00Z', 1.4]];
  await checkSnapshots(fake as unknown as D1Database, new Date('2026-11-28T07:22:00Z'));
  expect(row()).toEqual({ actual_t1: 1.4, actual_t1_known: '2026-11-28', actual_t2: null, actual_t2_known: null });

  // The next morning the 27th arrives.
  peaks.points.push(['2026-11-27T09:00:00Z', 1.1]);
  await checkSnapshots(fake as unknown as D1Database, new Date('2026-11-29T07:22:00Z'));
  expect(row()).toEqual({ actual_t1: 1.4, actual_t1_known: '2026-11-28', actual_t2: 1.1, actual_t2_known: '2026-11-29' });
});
