// Readings age after they arrive: a page left open, or the copy saved on the phone for when there is
// no signal, still carries the "current" status the server worked out at the time. These bring a
// section up to date with the clock, the way the server would describe the same reading now: once it
// is over three hours old the status is Unknown and there is no trend or outlook.
// Each returns the object it was given when nothing has changed.

import { isStale, UPDATES_STOPPED_AFTER_MIN } from '../shared/status.ts';
import type { Gauge, SectionDetail, SectionGaugeLink, SectionSummary } from '../shared/types.ts';

export function gaugeNow(g: Gauge, now = Date.now()): Gauge {
  if (g.stale || !isStale(g.level_at, now)) return g;
  return { ...g, stale: true, trend: 'unknown', typical_status: 'unknown', days_reached_pct: null, outlook: null };
}

function linkNow(l: SectionGaugeLink, now: number): SectionGaugeLink {
  const gauge = gaugeNow(l.gauge, now);
  if (gauge === l.gauge) return l;
  return { ...l, gauge, status: 'unknown', step: null, status_tomorrow: null, status_tomorrow_range: null, step_tomorrow: null };
}

export function summaryNow<T extends SectionSummary>(s: T, now = Date.now()): T {
  // No gauge: nothing to go stale.
  if (s.stale || !s.station_no || !isStale(s.level_at, now)) return s;
  return { ...s, stale: true, status: 'unknown', trend: 'unknown', step: null, outlook: null, status_tomorrow: null, status_tomorrow_range: null, step_tomorrow: null, tomorrow: null };
}

/**
 * When SEPA's gauges stopped updating: the newest reading among the gauges that are behind, if they are
 * more than half of those with a reading. Null while updates are arriving; a few slow gauges don't count.
 */
export function updatesStoppedAt(sections: SectionSummary[], now = Date.now()): string | null {
  const times = sections.flatMap((s) => (s.level_at ? [s.level_at] : []));
  const behind = times.filter((t) => now - Date.parse(t) > UPDATES_STOPPED_AFTER_MIN * 60_000);
  return behind.length * 2 > times.length ? behind.reduce((a, b) => (a > b ? a : b)) : null;
}

export function detailNow(d: SectionDetail, now = Date.now()): SectionDetail {
  const links = d.links.map((l) => linkNow(l, now));
  const nearby = d.nearby_gauges.map((g) => gaugeNow(g, now));
  const s = summaryNow(d, now);
  if (s === d && links.every((l, i) => l === d.links[i]) && nearby.every((g, i) => g === d.nearby_gauges[i])) return d;
  return { ...s, links, nearby_gauges: nearby };
}
