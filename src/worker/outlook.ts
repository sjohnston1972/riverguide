// Level outlooks: computed for every gauge with a model on each poll (poll.ts)
// and stored as JSON on the gauge row so page loads stay cheap.

import { type DailyRain, type DayPeaks, direction, type ForecastModel, predictOutlook } from '../shared/forecast.ts';
import { correctRange, type LearnedOutlook } from '../shared/learning.ts';
import { ukToday } from '../shared/status.ts';
import type { GaugeOutlook, Trend } from '../shared/types.ts';

export interface StoredRain extends DailyRain {
  /** UK date the values refer to as "today". */
  day: string;
  /** When it was fetched (ISO). */
  at: string;
}

/** Rain data older than this is not used for an outlook. */
const RAIN_MAX_AGE_MS = 6 * 3_600_000;

/**
 * `dayChange`: level now minus 24 hours ago (null when unknown; models that use it then assume no change).
 * `learned`: corrections learned from checked outlooks (shared/learning.ts); a demoted gauge shows a direction only.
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
    const tomorrow = learned ? correctRange(p.tomorrow, learned.tomorrow, floor) : p.tomorrow;
    const dayAfter = learned ? correctRange(p.dayAfter, learned.day_after, floor) : p.dayAfter;
    return { basis: 'model', direction: direction(level, tomorrow), tomorrow, day_after: dayAfter, ...base };
  }
  // No trustworthy model: a plain direction from the trend and the rain to come.
  const wet = rain.today + rain.tomorrow;
  const dir: GaugeOutlook['direction'] =
    wet >= 15 || (trend === 'rising' && wet >= 5) ? 'rise' : trend === 'falling' && wet < 5 ? 'fall' : wet < 2 && trend !== 'rising' ? 'fall' : 'steady';
  return { basis: 'trend', direction: dir, tomorrow: null, day_after: null, ...base };
}
