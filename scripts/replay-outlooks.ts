// Replays the live outlooks saved in outlook_snapshots and scores them against the peaks that
// followed: the as-issued test of a model (the level at 07:22, the change over 24 hours and the
// rain forecast, as the site feeds it), which the fit's cross-validation (daily peaks and rain that
// fell) cannot give.
//
// Export the snapshots first (private data, not committed):
//   npx wrangler d1 execute riverguide --remote --json --command "SELECT station_no, issued_day, level_now,
//     day_change, rain_today, rain_tomorrow, rain_day_after, t1, t1_lo, t1_hi, t2, t2_lo, t2_hi, actual_t1,
//     actual_t2, method FROM outlook_snapshots WHERE actual_t1 IS NOT NULL OR actual_t2 IS NOT NULL" > data/private/snapshots-export.json
//
// Usage: node scripts/replay-outlooks.ts [models.json ...]   (default data/gauge-forecast.json)
// Scores the outlooks as they were issued (the saved predictions), then each models file through
// predictLevels as it is now. Only method-1 snapshots (the plain grid from the level now) are used:
// the rain-day outlook (method 3) needs the day's peaks, which the snapshots don't keep.

import { existsSync, readFileSync } from 'node:fs';
import { type ForecastModel, predictLevels } from '../src/shared/forecast.ts';

const SNAPSHOTS = 'data/private/snapshots-export.json';
/** A "wet" outlook: at least this much rain forecast for today or tomorrow (mm). */
const WET_MM = 5;
/** A big rise: the peak tomorrow at least this far above the level when the outlook was made (m). */
const BIG_RISE_M = 0.3;

interface Row {
  station_no: string;
  issued_day: string;
  level_now: number;
  day_change: number | null;
  rain_today: number;
  rain_tomorrow: number;
  rain_day_after: number;
  t1: number | null;
  t1_lo: number | null;
  t1_hi: number | null;
  t2: number | null;
  t2_lo: number | null;
  t2_hi: number | null;
  actual_t1: number | null;
  actual_t2: number | null;
  method: number | null;
}

if (!existsSync(SNAPSHOTS)) throw new Error(`Export the snapshots to ${SNAPSHOTS} first (see the top of this file).`);
const rows = (JSON.parse(readFileSync(SNAPSHOTS, 'utf8')) as Array<{ results: Row[] }>)[0].results.filter((r) => r.method == null || r.method === 1);

interface Pred { level: number; lo: number; hi: number }

function predict(model: ForecastModel, r: Row): { t1: Pred; t2: Pred } {
  const p = predictLevels(model, r.level_now, { yesterday: 0, today: r.rain_today, tomorrow: r.rain_tomorrow, dayAfter: r.rain_day_after }, r.day_change ?? 0);
  return { t1: p.tomorrow, t2: p.dayAfter };
}
const issued = (r: Row): { t1: Pred; t2: Pred } | null =>
  r.t1 == null || r.t2 == null ? null : { t1: { level: r.t1, lo: r.t1_lo!, hi: r.t1_hi! }, t2: { level: r.t2, lo: r.t2_lo!, hi: r.t2_hi! } };

interface Tally { n: number; err: number; persist: number; inside: number; above: number; below: number; width: number; score: number }
const tally = (): Tally => ({ n: 0, err: 0, persist: 0, inside: 0, above: 0, below: 0, width: 0, score: 0 });
function add(t: Tally, p: Pred, actual: number, now: number): void {
  t.n++;
  t.err += Math.abs(actual - p.level);
  t.persist += Math.abs(actual - now);
  if (actual > p.hi) t.above++;
  else if (actual < p.lo) t.below++;
  else t.inside++;
  t.width += p.hi - p.lo;
  t.score += p.hi - p.lo + 10 * Math.max(0, p.lo - actual) + 10 * Math.max(0, actual - p.hi);
}
const pc = (a: number, n: number) => `${((100 * a) / Math.max(1, n)).toFixed(1)}%`;
const show = (t: Tally) => ({
  days: t.n,
  'MAE (cm)': ((100 * t.err) / t.n).toFixed(1),
  skill: (1 - t.err / t.persist).toFixed(3),
  inside: pc(t.inside, t.n),
  above: pc(t.above, t.n),
  below: pc(t.below, t.n),
  'width (cm)': ((100 * t.width) / t.n).toFixed(1),
  'interval score': (t.score / t.n).toFixed(3),
});

/** Score every row a predictor covers; `only` limits it to the rows another one covered too. */
function scoreAll(get: (r: Row) => { t1: Pred; t2: Pred } | null, only?: Set<Row>): Record<string, ReturnType<typeof show>> {
  const groups: Record<string, Tally> = { 'tomorrow, all': tally(), 'tomorrow, wet': tally(), 'tomorrow, dry': tally(), 'tomorrow, big rises': tally(), 'day after, all': tally(), 'day after, wet': tally() };
  for (const r of rows) {
    if (only && !only.has(r)) continue;
    const p = get(r);
    if (!p) continue;
    const wet = r.rain_today >= WET_MM || r.rain_tomorrow >= WET_MM;
    if (r.actual_t1 != null) {
      add(groups['tomorrow, all'], p.t1, r.actual_t1, r.level_now);
      add(groups[wet ? 'tomorrow, wet' : 'tomorrow, dry'], p.t1, r.actual_t1, r.level_now);
      if (r.actual_t1 - r.level_now >= BIG_RISE_M) add(groups['tomorrow, big rises'], p.t1, r.actual_t1, r.level_now);
    }
    if (r.actual_t2 != null) {
      add(groups['day after, all'], p.t2, r.actual_t2, r.level_now);
      if (wet || r.rain_day_after >= WET_MM) add(groups['day after, wet'], p.t2, r.actual_t2, r.level_now);
    }
  }
  return Object.fromEntries(Object.entries(groups).map(([k, t]) => [k, show(t)]));
}

const files = process.argv.slice(2).length ? process.argv.slice(2) : ['data/gauge-forecast.json'];
const all = files.map((file) => (JSON.parse(readFileSync(file, 'utf8')) as { models: Record<string, ForecastModel | null> }).models);
// Compare like with like: only gauge-days every models file (and the issued outlook) has numbers for.
const common = new Set(rows.filter((r) => issued(r) && all.every((m) => m[r.station_no]?.usable && m[r.station_no]?.levels)));
console.log(`${rows.length} snapshots, ${common.size} with numbers from every predictor compared`);
console.log('as issued');
console.table(scoreAll(issued, common));
files.forEach((file, i) => {
  console.log(file);
  console.table(scoreAll((r) => predict(all[i][r.station_no]!, r), common));
});
