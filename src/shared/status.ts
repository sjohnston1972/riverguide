import type { Confidence, PaddlerLevels, PaddlerStep, Relation, SectionStatus, StatusRange, Trend, TypicalStatus } from './types.ts';

/** A reading older than this is treated as unknown rather than current. */
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;
/**
 * Readings normally arrive 15-45 minutes late. When most gauges are further behind than this, updates
 * have stopped (almost always a fault at SEPA): the health check fails and the river list says so.
 */
export const UPDATES_STOPPED_AFTER_MIN = 90;
/** Change over an hour (metres) below which a gauge counts as steady. */
const TREND_THRESHOLD_M = 0.01;

export function isStale(levelAt: string | null, now = Date.now()): boolean {
  if (!levelAt) return true;
  const t = Date.parse(levelAt);
  return !(now - t <= STALE_AFTER_MS); // an unparseable time (NaN) counts as stale
}

/** How long SEPA's rising/falling flag counts as current, relative to the level reading. */
const SEPA_TREND_MAX_LAG_MS = 60 * 60_000;

/**
 * The trend shown for a gauge: SEPA's own rising/falling indicator (the one behind
 * the arrows on SEPA's site) while it is current, otherwise the change over the last hour.
 */
export function gaugeTrend(
  latest: number | null,
  hourAgo: number | null,
  levelAt: string | null,
  sepaFlag: number | null,
  sepaAt: string | null,
): Trend {
  if (sepaFlag != null && sepaAt && levelAt && Math.abs(Date.parse(levelAt) - Date.parse(sepaAt)) <= SEPA_TREND_MAX_LAG_MS) {
    return sepaFlag > 0 ? 'rising' : sepaFlag < 0 ? 'falling' : 'steady';
  }
  return trendFrom(latest, hourAgo);
}

/** Level change over about a day, when the reading a day ago is 22-26 hours older than the latest. */
export function dayChange(level: number | null, levelAt: string | null, dayAgo: number | null, dayAgoAt: string | null): number | null {
  if (level == null || dayAgo == null || !levelAt || !dayAgoAt) return null;
  const hours = (Date.parse(levelAt) - Date.parse(dayAgoAt)) / 3_600_000;
  return hours >= 22 && hours <= 26 ? level - dayAgo : null;
}

export function trendFrom(latest: number | null, hourAgo: number | null): Trend {
  if (latest == null || hourAgo == null) return 'unknown';
  const d = latest - hourAgo;
  if (d > TREND_THRESHOLD_M) return 'rising';
  if (d < -TREND_THRESHOLD_M) return 'falling';
  return 'steady';
}

export function typicalStatus(level: number | null, low: number | null, high: number | null): TypicalStatus {
  if (level == null || low == null || high == null) return 'unknown';
  if (level < low) return 'below';
  if (level > high) return 'above';
  return 'typical';
}

export function sectionStatus(level: number | null, stale: boolean, min: number | null, max: number | null): SectionStatus {
  if (level == null || !Number.isFinite(level) || stale || (min == null && max == null)) return 'unknown';
  if (min != null && max != null && min >= max) return 'unknown'; // an inverted band can't say anything
  if (min != null && level < min) return 'low';
  if (max != null && level > max) return 'high';
  return 'runnable';
}

const CONFIDENCE_RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
const RELATION_RANK: Record<Relation, number> = { 'on-section': 0, upstream: 1, downstream: 1, proxy: 2 };

/** Where each band basis ranks: manual > community > paddler (Where's the Water) > estimate. */
const BASIS_TIER: Record<string, number> = { manual: 0, community: 1, paddler: 2 };

/**
 * Sort key for choosing a section's headline gauge: basis first (manual, community, paddler-set,
 * estimate), then confidence, then how close the gauge is. Tiers are 100 apart and confidence and
 * relation add at most 22, so they only ever order links within a tier.
 */
export function linkRank(l: { basis: string; confidence: Confidence; relation: Relation }): number {
  return (BASIS_TIER[l.basis] ?? 3) * 100 + CONFIDENCE_RANK[l.confidence] * 10 + RELATION_RANK[l.relation];
}

/**
 * The top of a gauge's runnable band. Where the gauge has a paddler scale, River Guide counts it as too
 * high from where Very high starts (Where's the Water itself only calls Huge too high), whatever the
 * band's basis, so every high river is shown the same way. A cap at or below the bottom of the band is
 * ignored rather than turning the band upside down.
 */
export function runnableMax(min: number | null, max: number | null, levels: PaddlerLevels | null): number | null {
  if (!levels || !Number.isFinite(levels.very_high) || (min != null && levels.very_high <= min)) return max;
  return max == null ? levels.very_high : Math.min(max, levels.very_high);
}

/** A level's status on a gauge link: its band, with the paddler scale's Very high and Huge counting as too high. */
export function linkStatus(level: number | null, stale: boolean, min: number | null, max: number | null, levels: PaddlerLevels | null): SectionStatus {
  const top = runnableMax(min, max, levels);
  const status = sectionStatus(level, stale, min, top);
  // When the top is where Very high starts, a level exactly on it is already on that step.
  return status === 'runnable' && level != null && top != null && top === levels?.very_high && level >= top ? 'high' : status;
}

/** The status (by `linkStatus`) at each end of a likely range of levels; null when either end can't be placed. */
export function linkStatusRange(range: { lo: number; hi: number } | null | undefined, min: number | null, max: number | null, levels: PaddlerLevels | null): StatusRange | null {
  if (!range) return null;
  const lo = linkStatus(range.lo, false, min, max, levels);
  const hi = linkStatus(range.hi, false, min, max, levels);
  return lo === 'unknown' || hi === 'unknown' ? null : { lo, hi };
}

/**
 * Tomorrow's likely range crosses a threshold, so its status is a "may be". False without the range
 * statuses: a response saved before they existed reads as sure.
 */
export function tomorrowUnsure(s: { status_tomorrow: SectionStatus | null; status_tomorrow_range?: StatusRange | null }): boolean {
  const r = s.status_tomorrow_range;
  return !!r && !!s.status_tomorrow && (r.lo !== s.status_tomorrow || r.hi !== s.status_tomorrow);
}

/** Where a level sits on a paddler scale (each threshold is where that step starts). */
export function paddlerStep(level: number | null, stale: boolean, levels: PaddlerLevels | null): PaddlerStep | null {
  if (level == null || stale || !levels) return null;
  const steps: Array<[PaddlerStep, number]> = [
    ['huge', levels.huge],
    ['very_high', levels.very_high],
    ['high', levels.high],
    ['medium', levels.medium],
    ['low', levels.low],
    ['scrape', levels.scrape],
  ];
  for (const [step, from] of steps) if (level >= from) return step;
  return 'empty';
}

/** Today's date in the UK as YYYY-MM-DD. */
export function ukToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** A UK date (YYYY-MM-DD) moved by whole days. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Converts thresholds expressed relative to a gauge's typical range
 * (0 = median annual minimum, 1 = median annual maximum) into metres.
 */
export function relativeToAbsolute(fraction: number | null, low: number | null, high: number | null): number | null {
  if (fraction == null || low == null || high == null) return null;
  return Math.round((low + fraction * (high - low)) * 1000) / 1000;
}
