// Builds a level-outlook model per SEPA gauge -> data/gauge-forecast.json
//
// Method: analogues. For a situation (a level, rain today, rain tomorrow), find
// the 25 most similar past days at that gauge and look at how much the daily
// peak changed the next day: the median is the prediction, the 10th-90th
// percentiles the likely range. To keep the Worker cheap, this is pre-computed
// on a grid (8 levels x 6 x 6 rain amounts) and interpolated.
//
// Two grids per gauge:
//   - morning: from the level at 07:00 UK (what the site has at 07:22, SEPA
//     publishing 15-45 minutes late) and its change over 24 hours, to
//     tomorrow's peak. This is tomorrow's outlook as the site makes it. Needs
//     data/private/morning-levels.json (scripts/fetch-morning-levels.ts); a
//     gauge without it is fitted on peaks alone, as before.
//   - peak: from one day's peak to the next. Gives the day after (from
//     tomorrow's predicted peak), the rain-day outlook (from today's estimated
//     peak), and tomorrow where there is no morning grid.
// (Until 2026-11-29 tomorrow came from the peak grid fed the 07:22 level, an
// input it was never fitted on; the audit of 28 Nov found the mismatch.)
//
// Each grid is also tried with a fourth input, the change since the day before
// (5 nodes), so a river that is draining away is told apart from one sitting at
// the same level. That version is used only where it scores better than the
// three-input one (decided on training days only).
//
// Tried and dropped (2026-10-07): rain today from the nearest SEPA rain gauges
// (alone or blended with Open-Meteo). Per-gauge skill moved by noise only.
//
// Data: three years of SEPA daily maximum levels, 07:00 levels, and daily
// rainfall at the gauge (Open-Meteo archive), all cached in data/private/.
// Testing (nested, blocked cross-validation): the days are cut into 5
// contiguous blocks and each block is held out in turn, so every season is
// tested on days the grid hasn't seen. Training days within 2 days of the held-out
// block are left out: a day's row reads the peaks of the day before and after,
// so neighbours share observations. Inside each fold the plain-vs-trend choice
// is made by a 2-block cross-validation of that fold's training days only.
// Skill is pooled over all held-out days against persistence ("tomorrow's peak
// = the level the outlook starts from"). A gauge gets numeric predictions on the
// site only if that skill (of the grid that makes tomorrow's outlook) is at
// least MIN_SKILL, it is no worse than persistence on wet days (and has enough
// wet days to tell), and no held-out block is worse than persistence; the
// deployed grids are then rebuilt from all days, with the input the folds chose
// most often. Training blocks include later seasons as well as earlier ones:
// with three years, holding out only the future would leave the first folds
// little to learn from, and how the river responds to rain doesn't drift
// within a few years.
//
// Caveat: the tests use the rain that actually fell. On the site the model is
// fed a rain forecast, so real skill is lower whenever the forecast is wrong;
// scripts/replay-outlooks.ts scores the live outlooks as issued.
//
// Usage: npm run data:forecast [-- --refresh] [--until=YYYY-MM-DD] [--out=file] [--rain-nodes=0,2,5,10,20,40]
//   --refresh       re-download levels and rain
//   --until         last day fitted on (default: what the caches hold, else two days ago)
//   --out           where to write the models (default data/gauge-forecast.json)
//   --rain-nodes    the grids' rain nodes in mm/day (default RAIN_NODES)

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { type AnalogueDay, type AnalogueGrid, buildAnalogueGrid, type ForecastModel, lookupChange, RAIN_NODES } from '../src/shared/forecast.ts';
import { fetchSeriesValues, parseTable, type SepaStation, KIWIS } from '../src/shared/sepa.ts';

const FOLDS = 5;
const INNER_FOLDS = 2;
/** Training days this close (days) to a held-out block are left out of training. */
const FOLD_GAP = 2;
/** "Wet" test days: at least this much rain the next day (mm). */
const WET_MM = 5;
/** Wet test days needed to judge the model on wet days at all. */
const MIN_WET_DAYS = 10;
/** "Big rain" test days, reported separately: at least this much the next day (mm). */
const BIG_RAIN_MM = 30;
const MIN_DAYS = 400;
const MIN_SKILL = 0.15;
const K = 25;
const LEVEL_NODES = 8;
const DELTA_QUANTILES = [0.03, 0.2, 0.5, 0.8, 0.97];
/** The trend version must beat the plain one by this much skill to be used. */
const TREND_MARGIN = 0.01;
const LEVEL_CACHE = 'data/private/daymax-cache.json';
const RAIN_CACHE = 'data/private/rain-archive.json';
const MORNING_CACHE = 'data/private/morning-levels.json';

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const refresh = process.argv.includes('--refresh');
const outFile = arg('out') ?? 'data/gauge-forecast.json';
const rainNodes = arg('rain-nodes')?.split(',').map(Number);
if (rainNodes && (rainNodes[0] !== 0 || rainNodes.some((v, i) => !Number.isFinite(v) || (i && v <= rainNodes[i - 1])))) throw new Error('--rain-nodes: ascending mm values from 0');

// Only gauges that a river section uses.
const linked = new Set<string>([
  ...(JSON.parse(readFileSync('data/enrichment.json', 'utf8')) as Array<{ links: Array<{ station_no: string }> }>).flatMap((s) => s.links.map((l) => l.station_no)),
  ...(JSON.parse(readFileSync('data/wtw-import.json', 'utf8')) as { bands: Array<{ station_no: string }> }).bands.map((b) => b.station_no),
]);
const gauges = (JSON.parse(readFileSync('data/gauges.json', 'utf8')) as SepaStation[]).filter((g) => linked.has(g.station_no));
const add = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

// ---- The days fitted on ----
const cachedRain: { start?: string; end?: string; rain?: Record<string, Record<string, number | null>> } = existsSync(RAIN_CACHE) && !refresh ? JSON.parse(readFileSync(RAIN_CACHE, 'utf8')) : {};
const until = arg('until') ?? cachedRain.end ?? add(new Date().toISOString().slice(0, 10), -2);
const since = add(until, -(3 * 365));

// ---- SEPA daily maxima (3 years), cached ----
let levels: Record<string, Record<string, number>> = existsSync(LEVEL_CACHE) && !refresh ? JSON.parse(readFileSync(LEVEL_CACHE, 'utf8')) : {};
const levelsCover = (s: string) => Object.keys(levels[s] ?? {}).some((d) => d >= until);
if (!gauges.every((g) => levelsCover(g.station_no))) {
  const list = parseTable(await (await fetch(`${KIWIS}&request=getTimeseriesList&stationparameter_name=Level&ts_name=Day.Max&returnfields=station_no,ts_id&format=json`)).json());
  const ts = new Map(list.map((r) => [r.station_no, r.ts_id]));
  const todo = gauges.filter((g) => ts.has(g.station_no) && !levelsCover(g.station_no));
  for (let i = 0; i < todo.length; i += 25) {
    const batch = todo.slice(i, i + 25);
    for (const s of await fetchSeriesValues(batch.map((g) => ts.get(g.station_no)!), 'P3Y')) {
      const g = batch.find((b) => ts.get(b.station_no) === s.ts_id);
      if (g) levels[g.station_no] = Object.fromEntries(s.points.map(([t, v]) => [t.slice(0, 10), v]));
    }
    process.stdout.write(`\rlevels ${Math.min(i + 25, todo.length)}/${todo.length}`);
  }
  writeFileSync(LEVEL_CACHE, JSON.stringify(levels));
  levels = JSON.parse(readFileSync(LEVEL_CACHE, 'utf8'));
}

// ---- Daily rainfall at each gauge (Open-Meteo archive), cached; small batches to respect the free API ----
// The cache is reused only if it covers the days fitted on; a day the archive has no value for stays
// missing (that day is not fitted on) rather than counting as dry.
const rainCovers = cachedRain.start != null && cachedRain.end != null && cachedRain.start <= since && cachedRain.end >= until;
const rain: Record<string, Record<string, number | null>> = rainCovers ? cachedRain.rain ?? {} : {};
const rainStart = rainCovers ? cachedRain.start! : since;
const rainEnd = rainCovers ? cachedRain.end! : until;
const needRain = gauges.filter((g) => !rain[g.station_no]);
for (let i = 0; i < needRain.length; i += 10) {
  const batch = needRain.slice(i, i + 10);
  const url =
    `https://archive-api.open-meteo.com/v1/archive?latitude=${batch.map((g) => g.lat.toFixed(3)).join(',')}` +
    `&longitude=${batch.map((g) => g.lon.toFixed(3)).join(',')}&start_date=${rainStart}&end_date=${rainEnd}&daily=precipitation_sum&timezone=Europe%2FLondon`;
  for (let attempt = 0; ; attempt++) {
    const body = (await (await fetch(url)).json()) as unknown;
    const arr = (Array.isArray(body) ? body : [body]) as Array<{ reason?: string; daily?: { time: string[]; precipitation_sum: Array<number | null> } }>;
    if (arr[0]?.daily) {
      arr.forEach((loc, j) => (rain[batch[j].station_no] = Object.fromEntries(loc.daily!.time.map((t, k) => [t, loc.daily!.precipitation_sum[k] ?? null]))));
      break;
    }
    if (attempt >= 8) throw new Error(`Open-Meteo archive: ${arr[0]?.reason ?? 'no data'}`);
    await new Promise((r) => setTimeout(r, 65_000));
  }
  writeFileSync(RAIN_CACHE, JSON.stringify({ start: rainStart, end: rainEnd, rain }));
  process.stdout.write(`\rrain ${Math.min(i + 10, needRain.length)}/${needRain.length}   `);
}

// ---- 07:00 levels (scripts/fetch-morning-levels.ts), if fetched ----
const morning: Record<string, Record<string, number>> = existsSync(MORNING_CACHE) && !process.argv.includes('--no-morning') ?(JSON.parse(readFileSync(MORNING_CACHE, 'utf8')) as { levels: Record<string, Record<string, number>> }).levels : {};

// ---- Analogue model (grid building and scoring live in src/shared/forecast.ts) ----
const GRID = { k: K, levelNodes: LEVEL_NODES, deltaQuantiles: DELTA_QUANTILES, ...(rainNodes ? { rainNodes } : {}) };
const buildGrid = (lib: AnalogueDay[], withTrend: boolean) => buildAnalogueGrid(lib, { ...GRID, withTrend });

/** A day's row, with its date (for the gap around held-out blocks). */
type Row = AnalogueDay & { day: string };

// ---- Cross-validation ----
/** Contiguous blocks, in date order. */
function blocks<T>(rows: T[], n: number): T[][] {
  const size = Math.ceil(rows.length / n);
  return Array.from({ length: n }, (_, i) => rows.slice(i * size, (i + 1) * size)).filter((b) => b.length > 0);
}

/** Training rows for a held-out block: the others, less those within FOLD_GAP days of it. */
function trainFor(all: Row[][], i: number): Row[] {
  const test = all[i];
  const from = add(test[0].day, -FOLD_GAP);
  const to = add(test[test.length - 1].day, FOLD_GAP);
  return all.filter((_, j) => j !== i).flat().filter((r) => r.day < from || r.day > to);
}

interface Errors {
  model: number;
  persist: number;
  wetModel: number;
  wetPersist: number;
  wetDays: number;
  bigModel: number;
  bigPersist: number;
  bigDays: number;
}
const noErrors = (): Errors => ({ model: 0, persist: 0, wetModel: 0, wetPersist: 0, wetDays: 0, bigModel: 0, bigPersist: 0, bigDays: 0 });
const sumErrors = (a: Errors, b: Errors): Errors => Object.fromEntries(Object.keys(a).map((k) => [k, a[k as keyof Errors] + b[k as keyof Errors]])) as unknown as Errors;
const skillOf = (e: Errors) => (e.persist > 0 ? 1 - e.model / e.persist : 0);
const wetSkillOf = (e: Errors) => (e.wetDays >= MIN_WET_DAYS && e.wetPersist > 0 ? 1 - e.wetModel / e.wetPersist : null);

/** Absolute errors of a grid built on `train`, and of persistence, over `test`. */
function heldOut(train: Row[], test: Row[], withTrend: boolean): Errors {
  const g: AnalogueGrid = buildGrid(train, withTrend);
  const e = noErrors();
  for (const r of test) {
    const err = Math.abs(r.next - (r.d + lookupChange(g, r.d, r.p0, r.p1, r.dd)[0]));
    const per = Math.abs(r.next - r.d);
    e.model += err;
    e.persist += per;
    if (r.p1 >= WET_MM) {
      e.wetModel += err;
      e.wetPersist += per;
      e.wetDays++;
    }
    if (r.p1 >= BIG_RAIN_MM) {
      e.bigModel += err;
      e.bigPersist += per;
      e.bigDays++;
    }
  }
  return e;
}

/** Whether the change-since-yesterday input helps, judged only on `train` (blocked CV within it). */
function trendHelps(train: Row[]): boolean {
  const inner = blocks(train, INNER_FOLDS);
  let plain = noErrors();
  let trend = noErrors();
  inner.forEach((test, i) => {
    const rest = trainFor(inner, i);
    plain = sumErrors(plain, heldOut(rest, test, false));
    trend = sumErrors(trend, heldOut(rest, test, true));
  });
  return skillOf(trend) >= skillOf(plain) + TREND_MARGIN;
}

interface Fit {
  grid: AnalogueGrid;
  pooled: Errors;
  skill: number;
  skillWet: number | null;
  skillMin: number;
  trendFolds: number;
}

/** Cross-validate one grid's rows, then build it from all of them. */
function fit(rows: Row[]): Fit {
  const folds = blocks(rows, FOLDS);
  let pooled = noErrors();
  const foldSkills: number[] = [];
  let trendFolds = 0;
  folds.forEach((test, i) => {
    const train = trainFor(folds, i);
    const useTrend = trendHelps(train);
    if (useTrend) trendFolds++;
    const e = heldOut(train, test, useTrend);
    foldSkills.push(skillOf(e));
    pooled = sumErrors(pooled, e);
  });
  return { grid: buildGrid(rows, trendFolds > folds.length / 2), pooled, skill: skillOf(pooled), skillWet: wetSkillOf(pooled), skillMin: Math.min(...foldSkills), trendFolds };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;
// The models being replaced, to report what changed.
const previous: Record<string, ForecastModel | null> = existsSync(outFile)
  ? (JSON.parse(readFileSync(outFile, 'utf8')) as { models: Record<string, ForecastModel | null> }).models
  : {};

const models: Record<string, ForecastModel | null> = {};
const comparison: Array<Record<string, unknown>> = [];
let bigTotals = { peak: noErrors(), morning: noErrors() };
for (const g of gauges) {
  const D = levels[g.station_no];
  const P = rain[g.station_no];
  const M = morning[g.station_no];
  if (!D || !P) {
    models[g.station_no] = null;
    continue;
  }
  const peakRows: Row[] = [];
  const morningRows: Row[] = [];
  for (const day of Object.keys(D).sort()) {
    if (day < since || day > until) continue;
    const nx = add(day, 1);
    const pv = add(day, -1);
    if (D[nx] == null || P[nx] == null || P[day] == null) continue;
    if (D[pv] != null) peakRows.push({ day, d: D[day], next: D[nx], p0: P[day]!, p1: P[nx]!, dd: D[day] - D[pv] });
    if (M?.[day] != null && M[pv] != null) morningRows.push({ day, d: M[day], next: D[nx], p0: P[day]!, p1: P[nx]!, dd: M[day] - M[pv] });
  }
  if (peakRows.length < MIN_DAYS) {
    models[g.station_no] = null;
    continue;
  }
  const peak = fit(peakRows);
  const first = morningRows.length >= MIN_DAYS ? fit(morningRows) : null;
  bigTotals.peak = sumErrors(bigTotals.peak, peak.pooled);
  if (first) bigTotals.morning = sumErrors(bigTotals.morning, first.pooled);
  // Judged on the grid that makes tomorrow's outlook on the site.
  const shown = first ?? peak;
  const usable = shown.skill >= MIN_SKILL && shown.skillWet != null && shown.skillWet >= 0 && shown.skillMin >= 0;
  models[g.station_no] = {
    usable,
    skill: r3(shown.skill),
    skill_wet: shown.skillWet == null ? null : r3(shown.skillWet),
    skill_min: r3(shown.skillMin),
    days: shown === first ? morningRows.length : peakRows.length,
    ...(usable ? peak.grid : {}),
    ...(usable && first ? { morning: first.grid } : {}),
  };
  const was = previous[g.station_no];
  comparison.push({
    station: g.station_no,
    name: g.name,
    from: first ? 'morning' : 'peak',
    skill: r3(shown.skill),
    skill_wet: shown.skillWet == null ? null : r3(shown.skillWet),
    skill_min: r3(shown.skillMin),
    peak_skill: r3(peak.skill),
    trend_folds: shown.trendFolds,
    usable,
    was_usable: was ? was.usable : null,
    was_skill: was ? was.skill : null,
  });
  process.stdout.write(`\rmodels ${Object.keys(models).length}/${gauges.length}   `);
}

writeFileSync(outFile.replace(/\.json$/, '.comparison.json'), JSON.stringify(comparison, null, 1));
{
  const med = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor((v.length - 1) / 2)] ?? NaN;
  const nowUsable = comparison.filter((c) => c.usable);
  const lost = comparison.filter((c) => c.was_usable && !c.usable);
  const gained = comparison.filter((c) => c.was_usable === false && c.usable);
  const big = (e: Errors) => (e.bigPersist > 0 ? (1 - e.bigModel / e.bigPersist).toFixed(3) : 'n/a');
  console.log(
    `\nfitted ${since} to ${until}${rainNodes ? `, rain nodes ${rainNodes.join(',')}` : ''}: ${nowUsable.length} usable (was ${comparison.filter((c) => c.was_usable).length}); ` +
      `${lost.length} no longer usable, ${gained.length} newly usable; ${comparison.filter((c) => c.from === 'morning').length} from 07:00 levels; ` +
      `median skill ${med(comparison.map((c) => c.skill as number)).toFixed(3)} (was ${med(comparison.map((c) => (c.was_skill as number) ?? NaN).filter(Number.isFinite)).toFixed(3)}); ` +
      `skill on days with ${BIG_RAIN_MM} mm or more next day: peak grid ${big(bigTotals.peak)} (${bigTotals.peak.bigDays} days), morning grid ${big(bigTotals.morning)} (${bigTotals.morning.bigDays} days)`,
  );
}
// One model per line, so a refit shows which gauges changed instead of one long line.
const meta = JSON.stringify({ built: new Date().toISOString().slice(0, 10), fitted: { since, until }, method: 'analogue grid', k: K, validation: `nested blocked CV, ${FOLDS} folds, ${FOLD_GAP}-day gap`, min_skill: MIN_SKILL, rain_nodes: rainNodes ?? RAIN_NODES });
const modelLines = Object.entries(models).map(([no, m]) => `${JSON.stringify(no)}:${JSON.stringify(m)}`);
writeFileSync(outFile, `${meta.slice(0, -1)},"models":{\n${modelLines.join(',\n')}\n}}\n`);
