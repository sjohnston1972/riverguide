// Level outlooks: computed for every gauge with a model on each poll (poll.ts)
// and stored as JSON on the gauge row so page loads stay cheap.

import { type DailyRain, type DayPeaks, direction, type ForecastModel, OUTLOOK_METHOD, predictOutlook } from '../shared/forecast.ts';
import { correctRange, type LearnedOutlook } from '../shared/learning.ts';
import { ukToday } from '../shared/status.ts';
import type { GaugeOutlook, Trend } from '../shared/types.ts';

export interface StoredRain extends DailyRain {
  /** UK date the values refer to as "today". */
  day: string;
  /** When it was fetched (ISO). */
  at: string;
}

/**
 * Hours rain takes to show in a river, for the outlook's purposes. At 07:15, rain from the nine
 * hours before still told on the day's peak in a month of live outlooks; older rain did not.
 */
export const RAIN_SHOWS_HOURS = 9;

const ukClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/**
 * Today's rain the river has yet to show (mm): today's hours still to come, plus those that ended
 * in the last RAIN_SHOWS_HOURS. `times` are Open-Meteo's hourly stamps in UK time
 * (YYYY-MM-DDTHH:00, each the rain of the hour before it); `day` is today's UK date.
 */
export function pendingRain(times: string[], mm: Array<number | null>, day: string, now: Date): number {
  const clock = Object.fromEntries(ukClock.formatToParts(now).map((p) => [p.type, Number(p.value)]));
  const from = clock.hour + clock.minute / 60 - RAIN_SHOWS_HOURS;
  let sum = 0;
  times.forEach((t, i) => {
    if (t.startsWith(day) && Number(t.slice(11, 13)) > from) sum += mm[i] ?? 0;
  });
  return Math.round(sum * 10) / 10;
}

/** Rain data older than this is not used for an outlook. */
const RAIN_MAX_AGE_MS = 6 * 3_600_000;

/**
 * `dayChange`: level now minus 24 hours ago (null when unknown; models that use it then assume no change).
 * `learned`: corrections learned from checked outlooks (shared/learning.ts); a demoted gauge shows a direction only,
 *   and a gauge with only its day after demoted shows tomorrow alone.
 *   Corrections learned from another predictor's misses (a different OUTLOOK_METHOD) are not applied; a demotion
 *   stands until the gauge has earned its numbers back under this one.
 * `peaks`: yesterday's peak and today's so far, used on days with rain still to show in the river.
 */
export function computeOutlook(
  level: number,
  trend: Trend,
  model: ForecastModel | null,
  rain: StoredRain | null,
  now = Date.now(),
  dayChange: number | null = null,
  learned: LearnedOutlook | null = null,
  peaks: DayPeaks | null = null,
): GaugeOutlook | null {
  if (!rain || rain.day !== ukToday(new Date(now)) || now - Date.parse(rain.at) > RAIN_MAX_AGE_MS ||
      ![rain.yesterday, rain.today, rain.tomorrow, rain.dayAfter].every(Number.isFinite)) return null;
  const base = { rain_today_mm: rain.today, rain_tomorrow_mm: rain.tomorrow, at: new Date(now).toISOString() };
  if (model?.usable && model.levels && !learned?.demoted) {
    const p = predictOutlook(model, level, rain, dayChange ?? 0, peaks);
    const floor = Math.min(level, model.levels[0]);
    const fits = learned?.method === OUTLOOK_METHOD;
    const tomorrow = learned && fits ? correctRange(p.tomorrow, learned.tomorrow, floor) : p.tomorrow;
    const dayAfter = learned && fits ? correctRange(p.dayAfter, learned.day_after, floor) : p.dayAfter;
    // A day after that has done worse than "no change" is left out; tomorrow's numbers still show.
    return { basis: 'model', direction: direction(level, tomorrow), tomorrow, day_after: learned?.day_after_demoted ? null : dayAfter, ...base };
  }
  // No trustworthy model: a plain direction from the trend and the rain to come.
  const wet = rain.today + rain.tomorrow;
  if (trend === 'unknown' && wet < 15) return null;
  const dir: GaugeOutlook['direction'] =
    wet >= 15 || (trend === 'rising' && wet >= 5) ? 'rise' : trend === 'falling' && wet < 5 ? 'fall' : 'steady';
  return { basis: 'trend', direction: dir, tomorrow: null, day_after: null, ...base };
}
