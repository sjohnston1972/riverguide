// Scheduled jobs: latest readings for every gauge (15 min) and gauge metadata (daily).

import type { ForecastModel } from '../shared/forecast.ts';
import { parseJson } from '../shared/json.ts';
import type { LearnedOutlook } from '../shared/learning.ts';
import { mergeRecent, RECENT_HOURS, type StoredRecent, waterDayPeaks } from '../shared/recent.ts';
import { fetchLevelStations, fetchRisingFallingIds, fetchSeriesValues, fetchSeriesWindow, latestAndHourAgo } from '../shared/sepa.ts';
import { dayChange, gaugeTrend, isStale, ukToday } from '../shared/status.ts';
import type { GaugeOutlook, LevelHistory } from '../shared/types.ts';
import { computeOutlook, pendingRain, type StoredRain } from './outlook.ts';

const BATCH = 150; // ts_ids per KiWIS request; keeps URLs well under limits
const RAIN_BATCH = 50; // locations per Open-Meteo request
/** Rain older than this is refetched (it is also refetched as soon as the UK day changes). */
const RAIN_REFRESH_MS = 55 * 60_000;
/** An unchanged outlook is still rewritten this often, so its timestamp stays within the age the API accepts. */
const OUTLOOK_REWRITE_MS = 60 * 60_000;
/** A gauge's level a day ago is refetched once it is this much older than exactly 24 h before now. */
const DAY_AGO_REFRESH_MS = 60 * 60_000;

/** How far back a normal poll asks for levels. */
const LEVELS_PERIOD_MS = 2 * 3_600_000;

/** The gauge columns one poll reads and may rewrite. */
export interface GaugePollRow {
  station_no: string;
  ts_id: string;
  rf_ts_id: string | null;
  lat: number;
  lon: number;
  level: number | null;
  level_at: string | null;
  level_hour_ago: number | null;
  level_day_ago: number | null;
  level_day_ago_at: string | null;
  trend_sepa: number | null;
  trend_sepa_at: string | null;
  forecast_model: string | null;
  rain: string | null;
  outlook: string | null;
  /** Corrections learned from checked outlooks (JSON, shared/learning.ts). */
  learned: string | null;
  recent: string | null;
}

/** What one poll fetched, by station. A station missing from a map keeps its stored value. */
export interface PollFetched {
  levels: Map<string, { level: number; at: string; hourAgo: number | null }>;
  dayAgo: Map<string, { level: number; at: string }>;
  flags: Map<string, { flag: number; at: string }>;
  rain: Map<string, StoredRain | null>;
  /** Raw readings for the gauge's last two days of hourly levels (see shared/recent.ts). */
  readings: Map<string, Array<[string, number]>>;
}

type Written = Pick<
  GaugePollRow,
  'level' | 'level_at' | 'level_hour_ago' | 'level_day_ago' | 'level_day_ago_at' | 'trend_sepa' | 'trend_sepa_at' | 'rain' | 'outlook' | 'recent'
>;

const parse = parseJson;

/** True when a gauge's stored rain is missing, from an earlier UK day, or due a refresh. */
export function rainIsDue(rain: string | null, now: Date): boolean {
  const r = parse<StoredRain>(rain);
  return !r || r.day !== ukToday(now) || now.getTime() - Date.parse(r.at) >= RAIN_REFRESH_MS;
}

/** Same outlook apart from when it was computed. */
function sameOutlook(a: GaugeOutlook | null, b: GaugeOutlook | null): boolean {
  if (!a || !b) return a === b;
  return JSON.stringify({ ...a, at: '' }) === JSON.stringify({ ...b, at: '' });
}

/**
 * A gauge's columns after merging in what this poll fetched and recomputing its
 * outlook, or null when nothing would change (so the row is not rewritten).
 */
export function nextGaugeState(row: GaugePollRow, fetched: PollFetched, now: Date): Written | null {
  const lv = fetched.levels.get(row.station_no);
  const da = fetched.dayAgo.get(row.station_no);
  const fl = fetched.flags.get(row.station_no);
  const rn = fetched.rain.get(row.station_no);
  const rd = fetched.readings.get(row.station_no);
  const next: Written = {
    level: lv ? lv.level : row.level,
    level_at: lv ? lv.at : row.level_at,
    level_hour_ago: lv ? lv.hourAgo : row.level_hour_ago,
    level_day_ago: da ? da.level : row.level_day_ago,
    level_day_ago_at: da ? da.at : row.level_day_ago_at,
    trend_sepa: fl ? fl.flag : row.trend_sepa,
    trend_sepa_at: fl ? fl.at : row.trend_sepa_at,
    rain: rn === undefined ? row.rain : rn && JSON.stringify(rn),
    outlook: row.outlook,
    recent: rd ? JSON.stringify(mergeRecent(parse<StoredRecent>(row.recent), rd)) : row.recent,
  };

  if (row.forecast_model) {
    const t = now.getTime();
    const rain = parse<StoredRain>(next.rain);
    const o =
      next.level == null || isStale(next.level_at, t)
        ? null
        : computeOutlook(
            next.level,
            gaugeTrend(next.level, next.level_hour_ago, next.level_at, next.trend_sepa, next.trend_sepa_at),
            parse<ForecastModel>(row.forecast_model),
            rain,
            t,
            dayChange(next.level, next.level_at, next.level_day_ago, next.level_day_ago_at),
            parse<LearnedOutlook>(row.learned),
            rain ? waterDayPeaks(parse<StoredRecent>(next.recent), rain.day) : null,
          );
    const old = parse<GaugeOutlook>(row.outlook);
    const keep = sameOutlook(old, o) && (!old || (ukToday(new Date(old.at)) === ukToday(now) && t - Date.parse(old.at) < OUTLOOK_REWRITE_MS));
    if (!keep) next.outlook = o ? JSON.stringify(o) : null;
  }

  const changed = (Object.keys(next) as Array<keyof Written>).some((k) => next[k] !== row[k]);
  return changed ? next : null;
}

/**
 * Runs `fetchBatch` over `items` in batches. A failed batch is logged and skipped,
 * so one SEPA error doesn't throw away what the other batches fetched.
 */
async function inBatches<I, T>(label: string, items: I[], size: number, fetchBatch: (items: I[]) => Promise<T[]>): Promise<{ results: T[]; failed: number }> {
  const results: T[] = [];
  let failed = 0;
  for (let i = 0; i < items.length; i += size) {
    try {
      results.push(...(await fetchBatch(items.slice(i, i + size))));
    } catch (e) {
      failed++;
      console.error(`${label}: batch ${i / size + 1} failed`, e);
    }
  }
  return { results, failed };
}

/**
 * Gauges whose last reading is older than a normal poll reaches back (after an outage at SEPA, or a slow
 * gauge), grouped by the hour they stopped. Each group is asked for everything since then, so the hourly
 * levels have no gap, starting an hour early so the level an hour before the last reading is there too.
 * Gauges silent for longer than the hourly levels go back are left to the normal poll.
 */
function catchUpGroups(rows: GaugePollRow[], now: Date): Array<{ from: string; ids: string[] }> {
  const groups = new Map<number, string[]>();
  for (const r of rows) {
    const age = r.level_at ? now.getTime() - Date.parse(r.level_at) : NaN;
    if (!(age > LEVELS_PERIOD_MS && age <= RECENT_HOURS * 3_600_000)) continue;
    const hour = Math.floor(Date.parse(r.level_at!) / 3_600_000);
    groups.set(hour, [...(groups.get(hour) ?? []), r.ts_id]);
  }
  return [...groups].map(([hour, ids]) => ({ from: new Date((hour - 1) * 3_600_000).toISOString(), ids }));
}

export interface PollSummary {
  levels: number;
  empty: number;
  written: number;
  failedBatches: number;
  rain: number | null;
}

/**
 * The 15-minute job: latest levels, levels a day ago, SEPA's rising/falling flags and
 * (hourly, or when the UK day changes) rain, fetched together; outlooks recomputed;
 * then one UPDATE per gauge whose values actually changed. A gauge with no last two days of
 * hourly levels yet (a new column or a new gauge) has its last 48 hours fetched once.
 */
export async function pollReadings(db: D1Database, now = new Date()): Promise<PollSummary> {
  const { results: rows } = await db
    .prepare(
      `SELECT station_no, ts_id, rf_ts_id, lat, lon, level, level_at, level_hour_ago, level_day_ago, level_day_ago_at,
              trend_sepa, trend_sepa_at, forecast_model, rain, outlook, recent, learned FROM gauges`,
    )
    .all<GaugePollRow>();

  const byTs = new Map(rows.map((r) => [r.ts_id, r.station_no]));
  const byRfTs = new Map(rows.filter((r) => r.rf_ts_id).map((r) => [r.rf_ts_id!, r.station_no]));
  const rainCells = new Map<string, { station_no: string; lat: number; lon: number; stations: string[]; stored: StoredRain | null }>();
  for (const row of rows) {
    if (!row.forecast_model) continue;
    const lat = Math.round(row.lat * 100) / 100;
    const lon = Math.round(row.lon * 100) / 100;
    const cell = `${lat},${lon}`;
    const group = rainCells.get(cell) ?? { station_no: cell, lat, lon, stations: [], stored: null };
    if (rainIsDue(row.rain, now)) group.stations.push(row.station_no);
    else {
      const stored = parse<StoredRain>(row.rain);
      if (stored && (!group.stored || stored.at > group.stored.at)) group.stored = stored;
    }
    rainCells.set(cell, group);
  }
  const rainDue = [...rainCells.values()].filter((cell) => cell.stations.length);
  const rainFetch = rainDue.filter((cell) => !cell.stored);
  const dayAgoAt = now.getTime() - 24 * 3_600_000;
  const dayFrom = new Date(dayAgoAt - 30 * 60_000).toISOString();
  const dayTo = new Date(dayAgoAt).toISOString();
  const dayAgo = new Map<string, { level: number; at: string }>();
  const dayAgoDue: string[] = [];
  const trendModels = new Set<string>();
  const fromRecent = (station: string, recent: StoredRecent | null) => {
    const hour = Math.floor(dayAgoAt / 3_600_000);
    const point = recent?.find(([h]) => h === hour);
    if (point) dayAgo.set(station, { level: point[1], at: new Date(hour * 3_600_000).toISOString() });
    return Boolean(point);
  };
  for (const row of rows) {
    const model = parse<ForecastModel>(row.forecast_model);
    if (!model?.usable || !model.deltas?.length) continue;
    // The daily learning check also needs this input for demoted models.
    trendModels.add(row.station_no);
    // The normal 48-hour bootstrap can supply this reading for a new gauge.
    if (row.recent == null || fromRecent(row.station_no, parse<StoredRecent>(row.recent))) continue;
    if (!row.level_day_ago_at || dayAgoAt - Date.parse(row.level_day_ago_at) > DAY_AGO_REFRESH_MS) dayAgoDue.push(row.ts_id);
  }

  const recentDue = rows.filter((r) => r.recent == null).map((r) => r.ts_id);

  const catchUp = catchUpGroups(rows, now);
  const behind = new Set(catchUp.flatMap((g) => g.ids));

  const [levelRes, dayRes, flagRes, rainRes, lastDaysRes, ...catchUpRes] = await Promise.all([
    // Two hours is enough to find the latest reading (SEPA lags up to ~45 min) and the one an hour before it.
    inBatches('SEPA levels', [...byTs.keys()].filter((id) => !behind.has(id)), BATCH, (ids) => fetchSeriesValues(ids, 'PT2H')),
    inBatches('SEPA level a day ago', dayAgoDue, BATCH, (ids) => fetchSeriesWindow(ids, dayFrom, dayTo)),
    inBatches('SEPA rising/falling', [...byRfTs.keys()], BATCH, (ids) => fetchSeriesValues(ids, 'PT1H')),
    rainFetch.length ? inBatches('Open-Meteo rain', rainFetch, RAIN_BATCH, (cells) => fetchRain(cells, now)) : Promise.resolve(null),
    inBatches('SEPA last two days', recentDue, BATCH, (ids) => fetchSeriesValues(ids, 'P2D')),
    ...catchUp.map((g) => inBatches('SEPA levels since the last reading', g.ids, BATCH, (ids) => fetchSeriesWindow(ids, g.from, now.toISOString()))),
  ]);

  const fetched: PollFetched = { levels: new Map(), dayAgo, flags: new Map(), rain: new Map(), readings: new Map() };
  const addReadings = (station: string, points: Array<[string, number]>) =>
    fetched.readings.set(station, [...(fetched.readings.get(station) ?? []), ...points]);
  // A gauge fetched for its last two days is recorded even when SEPA had nothing, so it isn't fetched again.
  for (const s of lastDaysRes.results) {
    const station = byTs.get(s.ts_id);
    if (!station) continue;
    addReadings(station, s.points);
    if (trendModels.has(station)) fromRecent(station, mergeRecent(null, s.points));
  }
  let empty = 0;
  for (const s of [levelRes, ...catchUpRes].flatMap((r) => r.results)) {
    const station = byTs.get(s.ts_id);
    if (!station) continue;
    const { latest, hourAgo } = latestAndHourAgo(s.points);
    if (s.points.length) addReadings(station, s.points);
    if (!latest) empty++;
    else fetched.levels.set(station, { level: latest[1], at: latest[0], hourAgo });
  }
  for (const s of dayRes.results) {
    const last = s.points[s.points.length - 1];
    const station = byTs.get(s.ts_id);
    if (last && station) fetched.dayAgo.set(station, { level: last[1], at: last[0] });
  }
  for (const s of flagRes.results) {
    const last = s.points[s.points.length - 1];
    const station = byRfTs.get(s.ts_id);
    if (last && station) fetched.flags.set(station, { flag: Math.sign(last[1]), at: last[0] });
  }
  for (const cell of rainDue) {
    if (cell.stored) for (const station of cell.stations) fetched.rain.set(station, cell.stored);
  }
  for (const [cell, rain] of rainRes?.results ?? []) {
    for (const station of rainCells.get(cell)!.stations) fetched.rain.set(station, rain);
  }

  const stmts: D1PreparedStatement[] = [];
  for (const row of rows) {
    const n = nextGaugeState(row, fetched, now);
    if (!n) continue;
    stmts.push(
      db
        .prepare(
          `UPDATE gauges SET level = ?, level_at = ?, level_hour_ago = ?, level_day_ago = ?, level_day_ago_at = ?,
                  trend_sepa = ?, trend_sepa_at = ?, rain = ?, outlook = ?, recent = ? WHERE station_no = ?`,
        )
        .bind(n.level, n.level_at, n.level_hour_ago, n.level_day_ago, n.level_day_ago_at, n.trend_sepa, n.trend_sepa_at, n.rain, n.outlook, n.recent, row.station_no),
    );
  }
  if (stmts.length) await db.batch(stmts);

  return {
    levels: fetched.levels.size,
    empty,
    written: stmts.length,
    failedBatches: levelRes.failed + dayRes.failed + flagRes.failed + (rainRes?.failed ?? 0) + lastDaysRes.failed + catchUpRes.reduce((n, r) => n + r.failed, 0),
    rain: rainDue.length ? [...fetched.rain.values()].filter(Boolean).length : null,
  };
}

export async function refreshRisingFallingIds(db: D1Database): Promise<number> {
  const ids = await fetchRisingFallingIds();
  const stmts = [...ids].map(([station, ts]) =>
    db.prepare('UPDATE gauges SET rf_ts_id = ? WHERE station_no = ? AND rf_ts_id IS NOT ?').bind(ts, station, ts));
  const results = stmts.length ? await db.batch(stmts) : [];
  return results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
}

export async function refreshGaugeMetadata(db: D1Database): Promise<number> {
  const stations = await fetchLevelStations();
  const stmts = stations.map((s) =>
    db
      .prepare(
        `INSERT INTO gauges (station_no, name, river, catchment, lat, lon, ts_id, typical_low, typical_high)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(station_no) DO UPDATE SET name = excluded.name, river = excluded.river,
           catchment = excluded.catchment, lat = excluded.lat, lon = excluded.lon, ts_id = excluded.ts_id,
           typical_low = COALESCE(excluded.typical_low, gauges.typical_low),
           typical_high = COALESCE(excluded.typical_high, gauges.typical_high)
         WHERE gauges.name IS NOT excluded.name OR gauges.river IS NOT excluded.river
           OR gauges.catchment IS NOT excluded.catchment OR gauges.lat IS NOT excluded.lat OR gauges.lon IS NOT excluded.lon
           OR gauges.ts_id IS NOT excluded.ts_id
           OR gauges.typical_low IS NOT COALESCE(excluded.typical_low, gauges.typical_low)
           OR gauges.typical_high IS NOT COALESCE(excluded.typical_high, gauges.typical_high)`,
      )
      .bind(s.station_no, s.name, s.river, s.catchment, s.lat, s.lon, s.ts_id, s.typical_low, s.typical_high),
  );
  const results = stmts.length ? await db.batch(stmts) : [];
  return results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
}

export const HISTORY_PERIODS = ['P1D', 'P2D', 'P7D', 'P30D'] as const;
export type HistoryPeriod = (typeof HISTORY_PERIODS)[number];

/** Keep the extremes of each bucket plus the endpoints, in chronological order. */
export function thinHistory(points: LevelHistory['points']): LevelHistory['points'] {
  if (points.length <= 400) return points;
  const step = Math.ceil((points.length - 2) / 199);
  const kept = [points[0]];
  for (let start = 1; start < points.length - 1; start += step) {
    let min = start;
    let max = start;
    for (let i = start + 1; i < Math.min(start + step, points.length - 1); i++) {
      if (points[i].v < points[min].v) min = i;
      if (points[i].v > points[max].v) max = i;
    }
    kept.push(points[Math.min(min, max)]);
    if (min !== max) kept.push(points[Math.max(min, max)]);
  }
  kept.push(points[points.length - 1]);
  return kept;
}
/**
 * A gauge's recent readings from SEPA, cached 15 minutes. The last good answer is also kept for a
 * week: when SEPA fails or returns nothing (an outage), that is served instead, marked unavailable,
 * so the graph still shows the readings up to the outage rather than nothing.
 */
export async function levelHistory(stationNo: string, tsId: string, period: HistoryPeriod, ctx: ExecutionContext,
  onFresh?: (points: LevelHistory['points']) => Promise<void>, requireRaw = false,
): Promise<LevelHistory> {
  const key = new Request(`https://cache.riverguide/history/${tsId}/${period}`);
  const lastGoodKey = new Request(`https://cache.riverguide/history-last-good/${tsId}/${period}`);
  const empty = (): LevelHistory => ({ station_no: stationNo, period, points: [], unavailable: true });
  const read = async (response: Response): Promise<LevelHistory> => {
    // Existing cache entries can be thinned. Allow them to expire without another SEPA request.
    if (requireRaw && !response.headers.has('x-raw-history')) return empty();
    return (await response.json()) as LevelHistory;
  };
  const cached = await caches.default.match(key);
  if (cached) return read(cached);

  const put = (k: Request, body: LevelHistory, seconds: number, raw: boolean) => {
    const headers = new Headers({ 'cache-control': `public, max-age=${seconds}` });
    if (raw) headers.set('x-raw-history', '1');
    ctx.waitUntil(caches.default.put(k, new Response(JSON.stringify(body), { headers })));
  };
  let pts: Array<[string, number]> = [];
  let failure: unknown = null;
  try {
    pts = (await fetchSeriesValues([tsId], period))[0]?.points ?? [];
  } catch (e) {
    failure = e;
  }
  if (pts.length) {
    const history: LevelHistory = { station_no: stationNo, period, points: pts.map(([t, v]) => ({ t, v })) };
    if (onFresh) ctx.waitUntil(onFresh(history.points).catch((e) => console.error('report level retry failed', e)));
    put(key, history, 900, true);
    put(lastGoodKey, history, 7 * 86400, true);
    return history;
  }
  // Nothing fresh: the last good readings, re-checked with SEPA every 2 minutes.
  const lastGood = await caches.default.match(lastGoodKey);
  const fallback: LevelHistory = lastGood
    ? { ...((await lastGood.json()) as LevelHistory), unavailable: true }
    : empty();
  if (!fallback.points.length && failure) throw failure;
  const raw = !lastGood || lastGood.headers.has('x-raw-history');
  put(key, fallback, 120, raw);
  return requireRaw && !raw ? empty() : fallback;
}

/**
 * Daily rainfall around now (yesterday, today, tomorrow, the day after) for up to
 * 50 gauges, from one Open-Meteo multi-location request. Feeds the level outlook.
 * The hourly values are only used to tell how much of today's rain the river has yet to show.
 */
export async function fetchRain(gauges: Array<{ station_no: string; lat: number; lon: number }>, now: Date): Promise<Array<[string, StoredRain | null]>> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${gauges.map((g) => g.lat.toFixed(3)).join(',')}` +
    `&longitude=${gauges.map((g) => g.lon.toFixed(3)).join(',')}&daily=precipitation_sum&hourly=precipitation&past_days=1&forecast_days=3&timezone=Europe%2FLondon`;
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Open-Meteo ${res.status}`);
  const body = (await res.json()) as unknown;
  const locs = (Array.isArray(body) ? body : [body]) as Array<{
    daily?: { time: string[]; precipitation_sum: Array<number | null> };
    hourly?: { time: string[]; precipitation: Array<number | null> };
  }>;
  const at = now.toISOString();
  const day = ukToday(now);
  const dates = [-1, 0, 1, 2].map((offset) => new Date(Date.parse(day) + offset * 86_400_000).toISOString().slice(0, 10));
  return gauges.map(({ station_no }, j) => {
    const loc = locs.length === gauges.length ? locs[j] : null;
    const d = loc?.daily;
    if (!Array.isArray(d?.time) || !Array.isArray(d?.precipitation_sum)) return [station_no, null];
    const p = dates.map((date) => d.precipitation_sum[d.time.indexOf(date)]);
    if (!p.every((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)) return [station_no, null];
    const rain: StoredRain = { day, yesterday: p[0], today: p[1], tomorrow: p[2], dayAfter: p[3], at };
    // Without the hourly values the outlook falls back to today's total.
    if (Array.isArray(loc?.hourly?.time) && Array.isArray(loc?.hourly?.precipitation)) rain.pending = pendingRain(loc.hourly.time, loc.hourly.precipitation, day, now);
    return [station_no, rain];
  });
}
