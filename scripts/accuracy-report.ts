// How the level forecast has done, broken down for refining it: the working behind the Accuracy
// page. Start here before changing the forecast.
//
// Usage: npm run data:accuracy            (production D1)
//        npm run data:accuracy -- --local (local dev D1)
//
// Writes every checked forecast, one row per gauge, issue day and lead, to
// data/private/forecast-accuracy.csv (not committed), and prints summaries of it. Columns:
//   station_no, gauge, river
//   issued_day          the UK date the forecast was made, at 07:22
//   target_day, lead    the date it was for; 1 = the next day, 2 = the day after
//   method              the predictor (OUTLOOK_METHOD in src/shared/forecast.ts); never mix them
//   level_now, day_change     the level then, and its change over the 24 hours before (m)
//   rain_today, rain_lead     rain forecast for the issue day, and for the target day (mm)
//   rain_fell_today, rain_fell_lead   rain that fell on those days (lead 1 only for the second)
//   forecast, lo, hi    as shown on the site (m)
//   raw                 the model before learned corrections (m)
//   actual_10           the level at 10:00 UK time on the target day (m)
//   actual_peak         SEPA's daily peak, 09:00 UTC to 09:00: what the model is fitted to (m)
//   miss_10, miss_peak  forecast minus actual (m); positive = the forecast was too high
//
// Reading it: the model predicts the day's peak, which is never below the 10:00 level, so a
// positive miss_10 is expected on any day the river peaks later (or fell through the morning).
// Judge the model on miss_peak; a gap that shows only in miss_10 calls for a separate 10:00
// prediction (fitted on 10:00 levels), not a correction to the peak model. "skill" is
// 1 - (mean miss / mean miss of "the same as when the forecast was made"): 0 or below is no use.

import { writeFileSync } from 'node:fs';
import { accuracyStats, type Checked, missOf } from '../src/shared/accuracy.ts';
import { addDays } from '../src/shared/status.ts';
import { d1Query } from './d1-query.ts';

const OUT = 'data/private/forecast-accuracy.csv';

interface Saved {
  station_no: string; name: string; river: string | null; issued_day: string; method: number; level_now: number; day_change: number | null;
  rain_today: number; rain_tomorrow: number; rain_day_after: number; rain_fell_d0: number | null; rain_fell_t1: number | null;
  t1: number | null; t1_lo: number; t1_hi: number; raw_t1: number; actual10_t1: number | null; actual_t1: number | null;
  t2: number | null; t2_lo: number; t2_hi: number; raw_t2: number; actual10_t2: number | null; actual_t2: number | null;
}

const saved = d1Query<Saved>(`
  SELECT s.station_no, g.name, g.river, s.issued_day, COALESCE(s.method, 1) AS method, s.level_now, s.day_change,
         s.rain_today, s.rain_tomorrow, s.rain_day_after, s.rain_fell_d0, s.rain_fell_t1,
         COALESCE(s.shown_t1, s.t1) AS t1, COALESCE(s.shown_t1_lo, s.t1_lo) AS t1_lo, COALESCE(s.shown_t1_hi, s.t1_hi) AS t1_hi,
         s.t1 AS raw_t1, s.actual10_t1, s.actual_t1,
         s.shown_t2 AS t2, s.shown_t2_lo AS t2_lo, s.shown_t2_hi AS t2_hi, s.t2 AS raw_t2, s.actual10_t2, s.actual_t2
  FROM outlook_snapshots s JOIN gauges g USING (station_no)
  WHERE s.shown_basis = 'model' ORDER BY s.issued_day, s.station_no`);

interface Row {
  station_no: string; gauge: string; river: string; issued_day: string; target_day: string; lead: 1 | 2; method: number; level_now: number; day_change: number | null;
  rain_today: number; rain_lead: number; rain_fell_today: number | null; rain_fell_lead: number | null;
  forecast: number; lo: number; hi: number; raw: number; actual_10: number | null; actual_peak: number | null; miss_10: number | null; miss_peak: number | null;
}

const miss = (forecast: number, actual: number | null) => (actual == null ? null : missOf({ forecast, actual }));
const rows: Row[] = saved.flatMap((s) => {
  const row = (lead: 1 | 2, forecast: number | null, lo: number, hi: number, raw: number, ten: number | null, peak: number | null): Row[] =>
    forecast == null || (ten == null && peak == null) ? [] : [{
      station_no: s.station_no, gauge: s.name, river: s.river ?? '', issued_day: s.issued_day, target_day: addDays(s.issued_day, lead), lead, method: s.method,
      level_now: s.level_now, day_change: s.day_change, rain_today: s.rain_today, rain_lead: lead === 1 ? s.rain_tomorrow : s.rain_day_after,
      rain_fell_today: s.rain_fell_d0, rain_fell_lead: lead === 1 ? s.rain_fell_t1 : null,
      forecast, lo, hi, raw, actual_10: ten, actual_peak: peak, miss_10: miss(forecast, ten), miss_peak: miss(forecast, peak),
    }];
  return [
    ...row(1, s.t1, s.t1_lo, s.t1_hi, s.raw_t1, s.actual10_t1, s.actual_t1),
    ...row(2, s.t2, s.t2_lo, s.t2_hi, s.raw_t2, s.actual10_t2, s.actual_t2),
  ];
});
if (!rows.length) {
  console.log('Nothing checked yet.');
  process.exit();
}
const cell = (v: unknown) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const columns = Object.keys(rows[0]) as Array<keyof Row>;
writeFileSync(OUT, [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n') + '\n');

type Target = 'actual_10' | 'actual_peak';
const checkedOf = (list: Row[], target: Target): Checked[] =>
  list.filter((r) => r[target] != null).map((r) => ({ forecast: r.forecast, lo: r.lo, hi: r.hi, now: r.level_now, actual: r[target]! }));
const cm = (m: number) => (m * 100).toFixed(1);
const pct = (v: number) => `${Math.round(v * 100)}%`;
function line(list: Row[], target: Target) {
  const c = checkedOf(list, target);
  const s = accuracyStats(c);
  if (!s) return { n: 0 };
  const mean = (f: (x: Checked) => number) => c.reduce((sum, x) => sum + f(x), 0) / c.length;
  const err = mean((x) => Math.abs(missOf(x)));
  const same = mean((x) => Math.abs(x.actual - x.now));
  return {
    n: s.n, 'median miss cm': cm(s.miss), 'mean miss cm': cm(err), 'lean cm (+ too high)': cm(mean(missOf)), skill: same ? (1 - err / same).toFixed(2) : '-',
    'too high/close/too low': `${pct(s.high)}/${pct(s.close)}/${pct(s.low)}`, 'in range': pct(s.inside),
  };
}

const current = Math.max(...rows.map((r) => r.method));
const now = rows.filter((r) => r.method === current);
const span = (list: Row[]) => `${list[0].issued_day} to ${list[list.length - 1].issued_day}`;
console.log(`${rows.length} checked forecasts, issued ${span(rows)} -> ${OUT}`);
const TARGETS: Array<[string, Target]> = [['10:00', 'actual_10'], ['peak', 'actual_peak']];
const LEADS: Array<1 | 2> = [1, 2];
const methods = [...new Set(rows.map((r) => r.method))].sort((a, b) => a - b);
const show = (title: string, groups: Array<[string, Row[], Target]>) => {
  console.log(`\n${title}`);
  console.table(Object.fromEntries(groups.filter(([, list, t]) => list.some((r) => r[t] != null)).map(([k, list, t]) => [k, line(list, t)])));
};

show('By method, lead and target', methods.flatMap((m) => LEADS.flatMap((l) => TARGETS.map(([k, t]): [string, Row[], Target] => [`method ${m}, day +${l}, ${k}`, rows.filter((r) => r.method === m && r.lead === l), t]))));
console.log(`\nBelow: method ${current} only (issued ${span(now)}).`);
const BANDS: Array<[string, number, number]> = [['0-2 mm', 0, 2], ['2-5 mm', 2, 5], ['5-10 mm', 5, 10], ['10-20 mm', 10, 20], ['20+ mm', 20, Infinity]];
const next = now.filter((r) => r.lead === 1);
show('Next day, by rain forecast for it', BANDS.flatMap(([k, a, b]) => TARGETS.map(([tk, t]): [string, Row[], Target] => [`${k}, ${tk}`, next.filter((r) => r.rain_lead >= a && r.rain_lead < b), t])));
const rainMiss = (r: Row) => (r.rain_fell_lead == null ? null : r.rain_lead - r.rain_fell_lead);
show('Next day, by how the rain forecast did (a miss that goes away in the middle row is the weather forecast, not the model)', [
  ['more than 5 mm too much rain forecast, peak', next.filter((r) => (rainMiss(r) ?? 0) > 5), 'actual_peak'],
  ['rain within 5 mm, peak', next.filter((r) => rainMiss(r) != null && Math.abs(rainMiss(r)!) <= 5), 'actual_peak'],
  ['more than 5 mm too little rain forecast, peak', next.filter((r) => (rainMiss(r) ?? 0) < -5), 'actual_peak'],
]);
show('Next day, by what the river was doing at 07:22', [
  ['rising over 24 h (> 5 cm), peak', next.filter((r) => (r.day_change ?? 0) > 0.05), 'actual_peak'],
  ['steady, peak', next.filter((r) => r.day_change != null && Math.abs(r.day_change) <= 0.05), 'actual_peak'],
  ['falling over 24 h (> 5 cm), peak', next.filter((r) => (r.day_change ?? 0) < -0.05), 'actual_peak'],
  ['24 h change not saved (only kept for gauges whose model uses it), peak', next.filter((r) => r.day_change == null), 'actual_peak'],
]);
const byGauge = new Map<string, Row[]>();
for (const r of next) byGauge.set(r.station_no, [...(byGauge.get(r.station_no) ?? []), r]);
const worst = [...byGauge.values()]
  .map((list) => ({ list, s: accuracyStats(checkedOf(list, 'actual_peak')) }))
  .filter((g) => g.s)
  .sort((a, b) => b.s!.miss - a.s!.miss)
  .slice(0, 20);
show('Next day, the 20 gauges with the biggest typical miss of the peak', worst.map(({ list }): [string, Row[], Target] => [`${list[0].gauge} (${list[0].station_no})`, list, 'actual_peak']));
