// The last two days of a gauge's readings, one per hour, kept by the 15-minute poll from the readings
// it already fetches (no extra SEPA requests), for the sparklines on the river list.

import type { DayPeaks } from './forecast.ts';
import type { RecentLevels } from './types.ts';

const HOUR = 3_600_000;
/** Hours kept before the newest one: two full days, plus the hour they start in. */
export const RECENT_HOURS = 48;

/** Stored form: [hours since the epoch, level], oldest first. */
export type StoredRecent = Array<[number, number]>;

/**
 * Merges freshly fetched readings into the stored hours. Each hour keeps one reading: the one on
 * the hour when there is one, otherwise the first fetched in that hour. Hours more than two
 * days before the newest are dropped.
 */
export function mergeRecent(stored: StoredRecent | null, points: Array<[string, number]>): StoredRecent {
  const byHour = new Map<number, number>(stored ?? []);
  for (const [t, v] of points) {
    const ms = Date.parse(t);
    if (!Number.isFinite(ms)) continue;
    const hour = Math.floor(ms / HOUR);
    if (ms % HOUR === 0 || !byHour.has(hour)) byHour.set(hour, Math.round(v * 1000) / 1000);
  }
  const hours = [...byHour.keys()].sort((a, b) => a - b);
  const newest = hours[hours.length - 1];
  if (newest == null) return [];
  return hours.filter((h) => h >= newest - RECENT_HOURS).map((h) => [h, byHour.get(h)!]);
}

/** Hourly readings needed before a day's peak is taken from them. */
const MIN_PEAK_HOURS = 12;

/**
 * Peaks from the stored hours by SEPA's day, 09:00 UTC to 09:00 the next morning (both ends
 * included, as in SEPA's daily peaks, so the 09:00 reading counts for both days): yesterday's,
 * and today's so far. `day` is today's date.
 */
export function waterDayPeaks(stored: StoredRecent | null, day: string): DayPeaks {
  const start = Date.parse(`${day}T09:00:00Z`) / HOUR;
  const peak = (levels: number[], min: number) => (levels.length >= min ? Math.max(...levels) : null);
  const all = stored ?? [];
  return {
    yesterday: peak(all.filter(([h]) => h >= start - 24 && h <= start).map(([, v]) => v), MIN_PEAK_HOURS),
    today: peak(all.filter(([h]) => h >= start).map(([, v]) => v), 1),
  };
}

/** The stored hours as the API sends them: a start time and one level per hour (null for a gap). */
export function toRecentLevels(stored: StoredRecent | null): RecentLevels | null {
  if (!stored?.length) return null;
  const first = stored[0][0];
  const levels: Array<number | null> = new Array(stored[stored.length - 1][0] - first + 1).fill(null);
  for (const [h, v] of stored) levels[h - first] = v;
  return { start: new Date(first * HOUR).toISOString(), levels };
}
