// Level outlook for a gauge: where the daily peak is likely to be tomorrow and
// the day after, given the current level and the rain around now.
//
// Each usable gauge has an "analogue" model built offline by
// scripts/fit-forecast.ts: for a grid of situations (level × rain today ×
// rain tomorrow, and for most gauges also how much the peak changed since the
// day before, so a falling river is told apart from a steady one) it stores
// how much the gauge's daily peak typically changed the next day on the most
// similar past days (median, and 10th/90th percentiles for a likely range).
// At runtime the grid is interpolated, which is cheap enough to run for every
// gauge on each poll. Most gauges carry two grids: a morning grid from the
// 07:00 level to tomorrow's peak (the input the site has), and the peak grid
// from one day's peak to the next (for the day after, and the rain-day outlook).
// Replayed on a month of live outlooks the morning grid lifted tomorrow's skill
// from 0.27 to 0.32 (big rises 0.26 to 0.43), with 83% of peaks inside the range.

/** Rain amounts (mm/day) at the grid's rain nodes. */
export const RAIN_NODES = [0, 2, 5, 10, 20, 40];

/** One analogue grid: the typical change in the next day's peak at each node. */
export interface AnalogueGrid {
  /** Level nodes (m), ascending. */
  levels?: number[];
  /** Change-since-yesterday nodes (m), ascending. Present when the grid uses the trend (it gains that dimension). */
  deltas?: number[];
  /** Rain nodes (mm/day) of this grid; RAIN_NODES when absent. */
  rain_nodes?: number[];
  /** Change in daily peak (m) per [level][delta?][rain today][rain tomorrow]: flat arrays of median, p10, p90. */
  med?: number[];
  p10?: number[];
  p90?: number[];
}

export interface ForecastModel extends AnalogueGrid {
  /**
   * From the 07:00 level (what the site has when the outlook is made) to tomorrow's peak. Fitted where
   * morning levels were available; without it, tomorrow comes from the peak grid (the model's own
   * fields), which was fitted from one day's peak to the next. The day after always does.
   */
  morning?: AnalogueGrid;
  usable: boolean;
  /** Mean-absolute-error improvement over "tomorrow = today" on held-out days (cross-validated; all days, wet days). */
  skill: number;
  skill_wet: number | null;
  /** Skill on the worst of the held-out blocks (cross-validated fits only). */
  skill_min?: number;
  days: number;
}

export interface DailyRain {
  /** mm: yesterday, today (observed so far + forecast), tomorrow, the day after. */
  yesterday: number;
  today: number;
  tomorrow: number;
  dayAfter: number;
  /**
   * mm of today's rain the river has yet to show: what is still to fall today plus what fell in the
   * last few hours (worker/outlook.ts). Absent on rain stored before this was added: today's total is used.
   */
  pending?: number;
}

export interface LevelPrediction {
  level: number;
  lo: number;
  hi: number;
}

export interface LevelOutlook {
  tomorrow: LevelPrediction;
  dayAfter: LevelPrediction;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const NR = RAIN_NODES.length;

/** Position of x among ascending nodes as (index, fraction), clamped to the ends. */
function locate(nodes: number[], x: number): [number, number] {
  if (x <= nodes[0]) return [0, 0];
  for (let i = 1; i < nodes.length; i++) {
    if (x <= nodes[i]) return [i - 1, (x - nodes[i - 1]) / (nodes[i] - nodes[i - 1] || 1)];
  }
  return [nodes.length - 2, 1];
}

export function gridIndex(li: number, a: number, b: number, di = 0, nd = 1, nr = NR): number {
  return ((li * nd + di) * nr + a) * nr + b;
}

/**
 * Interpolated change (median, p10, p90) for a level, the rain today and tomorrow,
 * and (for grids that use it) how much the level changed since the day before.
 */
export function lookupChange(grid: AnalogueGrid, level: number, rainToday: number, rainTomorrow: number, delta = 0): [number, number, number] {
  const levels = grid.levels!;
  const deltas = grid.deltas ?? [0];
  const nd = deltas.length;
  const sqRain = (grid.rain_nodes ?? RAIN_NODES).map(Math.sqrt);
  const NR = sqRain.length;
  const [li, lf] = locate(levels, level);
  const [di, df] = nd > 1 ? locate(deltas, delta) : [0, 0];
  const [ai, af] = locate(sqRain, Math.sqrt(Math.max(0, rainToday)));
  const [bi, bf] = locate(sqRain, Math.sqrt(Math.max(0, rainTomorrow)));
  const out: [number, number, number] = [0, 0, 0];
  const tables = [grid.med!, grid.p10!, grid.p90!];
  for (let dl = 0; dl < 2; dl++) {
    for (let dd = 0; dd < (nd > 1 ? 2 : 1); dd++) {
      for (let da = 0; da < 2; da++) {
        for (let db = 0; db < 2; db++) {
          const w = (dl ? lf : 1 - lf) * (nd > 1 ? (dd ? df : 1 - df) : 1) * (da ? af : 1 - af) * (db ? bf : 1 - bf);
          if (w === 0) continue;
          const idx = gridIndex(Math.min(li + dl, levels.length - 1), Math.min(ai + da, NR - 1), Math.min(bi + db, NR - 1), Math.min(di + dd, nd - 1), nd, NR);
          for (let t = 0; t < 3; t++) out[t] += w * tables[t][idx];
        }
      }
    }
  }
  return out;
}

/**
 * Predicted daily peak tomorrow and the day after, with likely ranges. Levels never go below the floor.
 * `current`: the level now (the morning grid's input, where the model has one), or with `fromPeak`
 * an estimate of today's peak (the rain-day outlook), which the peak grid takes.
 * `delta`: change in level over the last 24 hours (used by grids that take the trend into account).
 */
export function predictLevels(model: ForecastModel, current: number, rain: DailyRain, delta = 0, fromPeak = false): LevelOutlook {
  // Floor at the gauge's lowest modelled level (or the current one, if lower): some gauges read below 0 m at base flow.
  const floor = Math.min(current, model.levels![0]);
  const clamp = (v: number) => Math.max(floor, v);
  const range = (level: number, lo: number, hi: number) => ({
    level: r3(level), lo: r3(Math.min(level, clamp(lo))), hi: r3(Math.max(level, clamp(hi))),
  });
  const first = !fromPeak && model.morning?.levels ? model.morning : model;
  const [m1, lo1, hi1] = lookupChange(first, current, rain.today, rain.tomorrow, delta);
  const t1 = Math.max(floor, current + m1);
  const tomorrow = range(t1, current + lo1, current + hi1);
  // From tomorrow's peak to the day after's: the peak grid, which was fitted on exactly that.
  const [m2, lo2, hi2] = lookupChange(model, t1, rain.tomorrow, rain.dayAfter, t1 - current);
  const t2 = Math.max(floor, t1 + m2);
  // The day after carries tomorrow's uncertainty as well as its own. Added end to end the range held
  // 87% of a month's live peaks for a claimed 80%; as independent errors (root of the sum of squares) 78%.
  const down = Math.hypot(t1 - tomorrow.lo, Math.max(0, m2 - lo2));
  const up = Math.hypot(tomorrow.hi - t1, Math.max(0, hi2 - m2));
  return { tomorrow, dayAfter: range(t2, t2 - down, t2 + up) };
}

/**
 * Which predictor made an outlook: 1 = the grid from the level now (everything saved before
 * snapshots recorded this); 2 = the rain-day branch as first built (never live); 3 = the rain-day
 * branch phased in from 2 to 5 mm, with part of today's range carried; 4 = tomorrow from a grid
 * fitted on the 07:00 level (the morning grid), the day after's range as independent errors, and
 * the refit of 29 Nov 2026. Raise it whenever `predictOutlook` would give different numbers, so
 * corrections learned from one predictor's misses are never applied to another (worker/learning.ts).
 */
export const OUTLOOK_METHOD = 4;

/**
 * Rain the river has yet to show today (mm): the rain-day prediction is phased in from the first
 * amount and used in full from the second. A ramp, not a step, so an hourly rain update of a
 * fraction of a millimetre cannot move the outlook by much. Scored on a month of live outlooks:
 * ending the ramp above 5 mm did worse on wet days.
 */
export const RAIN_DAY_FROM_MM = 2;
export const RAIN_DAY_FULL_MM = 5;
/**
 * Share of the upside in today's estimated peak that is added to the top of the range. All of it
 * made the range too wide (94% of peaks inside, for a range meant to hold 80%); none left one
 * peak in five above it.
 */
const TODAY_RANGE_SHARE = 0.25;

/**
 * A gauge's peaks by SEPA's day, which runs from 09:00 UTC to 09:00 the next morning (the days the
 * models were fitted to): yesterday's, and today's so far. Null when not known.
 */
export interface DayPeaks {
  yesterday: number | null;
  today: number | null;
}

/**
 * The outlook as shown: `predictLevels`, except on a day with rain still to show in the river.
 *
 * The grid expects today's peak, which already includes today's rain. Fed the level from before
 * the rain it predicts a drop for tomorrow while the river is about to rise. So when there is
 * rain the river has yet to show (`rain.pending`), today's peak is estimated first (from
 * yesterday's peak and the rain, or what has been seen today if higher) and tomorrow is predicted
 * from that. The range also covers the plain prediction, in case the rain does not arrive, and
 * its top allows for today's peak coming in above the estimate. Drier days are left alone: there
 * the level now is the better guide to today's peak (checked against a month of live outlooks).
 * So is a wet day once its rain has fallen and shown: the river is then past its peak, and the
 * level now says more about tomorrow than the peak it has come down from.
 */
export function predictOutlook(model: ForecastModel, current: number, rain: DailyRain, delta = 0, peaks: DayPeaks | null = null): LevelOutlook {
  const plain = predictLevels(model, current, rain, delta);
  const weight = Math.min(1, Math.max(0, ((rain.pending ?? rain.today) - RAIN_DAY_FROM_MM) / (RAIN_DAY_FULL_MM - RAIN_DAY_FROM_MM)));
  if (peaks?.yesterday == null || weight === 0) return plain;
  // The trend passed is today's 24-hour change. The change between the two days' peaks before
  // (what the grid was fitted on) scored no better on the 18 gauges that use it, so it is not fetched.
  const [rise, , riseHi] = lookupChange(model, peaks.yesterday, rain.yesterday, rain.today, delta);
  const today = Math.max(current, peaks.today ?? current, peaks.yesterday + rise);
  if (today <= current) return plain;
  const p = predictLevels(model, today, rain, today - peaks.yesterday, true);
  const blend = (from: number, to: number) => r3(from + weight * (to - from));
  const mix = (wet: LevelPrediction, dry: LevelPrediction, above: number): LevelPrediction => ({
    level: blend(dry.level, wet.level),
    lo: blend(dry.lo, Math.min(wet.lo, dry.lo)),
    hi: blend(dry.hi, Math.max(wet.hi + above, dry.hi)),
  });
  // Tomorrow's range only: the day after's already held more peaks than it claims without it.
  const above = TODAY_RANGE_SHARE * Math.max(0, peaks.yesterday + riseHi - today);
  return { tomorrow: mix(p.tomorrow, plain.tomorrow, above), dayAfter: mix(p.dayAfter, plain.dayAfter, 0) };
}

export type Direction = 'rise' | 'fall' | 'steady';

/**
 * A predicted change of more than this (m) counts as a rise or drop. A fixed amount, not a share of the
 * level: the level is measured from each gauge's own zero, so a share made a gauge with a high zero
 * (the Pattack at 2.1 m needed 21 cm) "steady" through changes that move others. Checked against a
 * month of live outlooks (Oct-Nov 2026): it calls about as many days rising as 10% of the level did,
 * and gets more of them right, on wet days and dry.
 */
export const DIRECTION_CHANGE_M = 0.05;

/** Plain direction: a predicted change of more than DIRECTION_CHANGE_M, or a range wholly above or below the level now. */
export function direction(current: number, p: LevelPrediction): Direction {
  const d = p.level - current;
  const threshold = DIRECTION_CHANGE_M;
  if (d > threshold || p.lo > current) return 'rise';
  if (d < -threshold || p.hi < current) return 'fall';
  return 'steady';
}

// ---- Building a model (scripts/fit-forecast.ts) ----

/** One past day at a gauge: daily peak level, the next day's peak, rain that day and the next, change since the day before. */
export interface AnalogueDay {
  d: number;
  next: number;
  p0: number;
  p1: number;
  dd: number;
}

export interface GridOptions {
  /** Number of most similar past days per grid cell. */
  k: number;
  levelNodes: number;
  deltaQuantiles: number[];
  withTrend: boolean;
  /** Rain nodes (mm/day); RAIN_NODES when absent. */
  rainNodes?: number[];
}

const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
/** Nearest-rank quantile of an ascending array. */
const pct = (sorted: number[], q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/** Strictly increasing nodes at the given quantiles of the values. */
export function nodesAt(values: number[], qs: number[]): number[] {
  const v = [...values].sort((a, b) => a - b);
  const out = qs.map((q) => r4(pct(v, q)));
  for (let i = 1; i < out.length; i++) if (out[i] <= out[i - 1]) out[i] = r4(out[i - 1] + 0.001);
  return out;
}

/**
 * The analogue grid: for each node (level, rain today, rain tomorrow, and optionally the change
 * since yesterday), the median and 10th/90th percentile next-day change over the `k` most
 * similar days in `lib`.
 */
export function buildAnalogueGrid(lib: AnalogueDay[], o: GridOptions): AnalogueGrid {
  const rainNodes = o.rainNodes ?? RAIN_NODES;
  const nr = rainNodes.length;
  const ds = lib.map((r) => r.d).sort((a, b) => a - b);
  const spread = Math.max(0.05, pct(ds, 0.95) - pct(ds, 0.05));
  const lvl = nodesAt(ds, Array.from({ length: o.levelNodes }, (_, i) => 0.02 + (0.96 * i) / (o.levelNodes - 1)));
  const dds = lib.map((r) => r.dd).sort((a, b) => a - b);
  const dSpread = Math.max(0.02, pct(dds, 0.95) - pct(dds, 0.05));
  const deltas = o.withTrend ? nodesAt(dds, o.deltaQuantiles) : [0];
  const nd = deltas.length;
  const n = o.levelNodes * nd * nr * nr;
  const med = Array(n).fill(0);
  const p10 = Array(n).fill(0);
  const p90 = Array(n).fill(0);
  const scored = lib.map((t) => ({ t, s: 0 }));
  lvl.forEach((L, li) =>
    deltas.forEach((dn, di) =>
      rainNodes.forEach((a, ai) =>
        rainNodes.forEach((b, bi) => {
          for (const x of scored) {
            const t = x.t;
            x.s =
              ((t.d - L) / spread) ** 2 +
              ((Math.sqrt(t.p1) - Math.sqrt(b)) / 2) ** 2 +
              ((Math.sqrt(t.p0) - Math.sqrt(a)) / 3) ** 2 +
              (o.withTrend ? ((t.dd - dn) / dSpread) ** 2 : 0);
          }
          const near = scored
            .slice()
            .sort((x, y) => x.s - y.s)
            .slice(0, o.k)
            .map((x) => x.t.next - x.t.d)
            .sort((x, y) => x - y);
          const idx = gridIndex(li, ai, bi, di, nd, nr);
          med[idx] = r4(pct(near, 0.5));
          p10[idx] = r4(pct(near, 0.1));
          p90[idx] = r4(pct(near, 0.9));
        }),
      ),
    ),
  );
  return { levels: lvl, ...(o.withTrend ? { deltas } : {}), ...(o.rainNodes ? { rain_nodes: rainNodes } : {}), med, p10, p90 };
}
