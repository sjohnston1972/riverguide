// Checking the level forecast against what the rivers did, shared by the Worker (worker/accuracy.ts)
// and scripts/accuracy-report.ts. Each forecast is scored against two things:
//   ten:  the level at 10:00 UK time on the day (when people are deciding or getting on)
//   peak: that day's highest level (SEPA's day, 09:00 UTC to 09:00), which is what the model predicts
// A peak is never below the 10:00 level, so against `ten` the forecast leans high by design.

import { fetchSeriesWindow } from './sepa.ts';
import type { AccuracyStats } from './types.ts';

/** A forecast within this of the actual level (m) counts as close. */
export const CLOSE_M = 0.1;

const ukHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' });

/** The instant of 10:00 UK time on a date (YYYY-MM-DD), GMT or BST. */
export function tenOClock(day: string): Date {
  const utc = new Date(`${day}T10:00:00Z`);
  return ukHour.format(utc) === '10' ? utc : new Date(utc.getTime() - 3_600_000);
}

/** The latest reading at 10:00 may be missing: one from up to this long before will do. */
const TEN_SLACK_MS = 30 * 60_000;

/** Each gauge's level at 10:00 UK time on a day, by station; gauges with no reading then are left out. */
export async function fetchTenLevels(day: string, gauges: Array<{ station_no: string; ts_id: string }>, fetcher: typeof fetch = fetch): Promise<Map<string, number>> {
  const at = tenOClock(day);
  const byTs = new Map(gauges.map((g) => [g.ts_id, g.station_no]));
  const series = await fetchSeriesWindow([...byTs.keys()], new Date(at.getTime() - TEN_SLACK_MS).toISOString(), at.toISOString(), fetcher);
  const out = new Map<string, number>();
  for (const s of series) {
    const station = byTs.get(s.ts_id);
    const last = s.points.filter(([t]) => Date.parse(t) <= at.getTime()).at(-1);
    if (station && last) out.set(station, last[1]);
  }
  return out;
}

/** One checked forecast. */
export interface Checked {
  forecast: number;
  lo: number;
  hi: number;
  /** The level when the forecast was made. */
  now: number;
  actual: number;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const r2 = (v: number) => Math.round(v * 100) / 100;

export function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}

/** Forecast minus actual, to the millimetre (so 1.1 - 1 counts as within 0.1). Positive: the forecast was too high. */
export const missOf = (c: Pick<Checked, 'forecast' | 'actual'>) => r3(c.forecast - c.actual);

export function accuracyStats(checked: Checked[]): AccuracyStats | null {
  const n = checked.length;
  if (!n) return null;
  const misses = checked.map(missOf);
  const share = (k: number) => r2(k / n);
  const high = share(misses.filter((m) => m > CLOSE_M).length);
  const low = share(misses.filter((m) => m < -CLOSE_M).length);
  return {
    n,
    miss: r3(median(misses.map(Math.abs))),
    bias: r3(median(misses)),
    high,
    low,
    close: r2(1 - high - low),
    inside: share(checked.filter((c) => c.actual >= c.lo && c.actual <= c.hi).length),
    beat_same: share(checked.filter((c) => Math.abs(missOf(c)) < Math.abs(r3(c.actual - c.now))).length),
  };
}
