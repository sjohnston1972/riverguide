// Daily learning job (07:22 UK, see index.ts): save every gauge's outlook,
// check earlier ones against the daily peaks SEPA has since published, and
// re-learn each gauge's corrections (the method is in shared/learning.ts).
// About 3 SEPA requests and a few hundred D1 writes a day.

import { type ForecastModel, OUTLOOK_METHOD, predictOutlook } from '../shared/forecast.ts';
import { parseJson } from '../shared/json.ts';
import { type CheckedDay, learnOutlook, type LearnedOutlook, MIN_TRAIN, WINDOW } from '../shared/learning.ts';
import { type StoredRecent, waterDayPeaks } from '../shared/recent.ts';
import { fetchDayMaxIds, fetchSeriesValues } from '../shared/sepa.ts';
import { addDays, dayChange, isStale, ukToday } from '../shared/status.ts';
import type { GaugeOutlook, OutlookAccuracy } from '../shared/types.ts';
import { checkTenOClock, storeForecastAccuracy } from './accuracy.ts';
import type { StoredRain } from './outlook.ts';

const SEPA_BATCH = 150;
const WRITE_BATCH = 100;
/** Snapshots still missing a peak are rechecked for this many days (SEPA publishes a day's peak 1-2 days later). */
const CHECK_DAYS = 8;
/**
 * Days after the day a peak belongs to that it is first known here, for snapshots checked before that
 * was recorded: at 07:22 the newest daily peak SEPA has published is the one from two days before.
 */
export const PEAK_KNOWN_AFTER_DAYS = 2;

export interface SnapshotGaugeRow {
  station_no: string;
  level: number | null;
  level_at: string | null;
  level_day_ago: number | null;
  level_day_ago_at: string | null;
  forecast_model: string | null;
  rain: string | null;
  outlook: string | null;
  recent?: string | null;
}

export interface Snapshot {
  station_no: string;
  issued_day: string;
  issued_at: string;
  level_now: number;
  day_change: number | null;
  rain_today: number;
  rain_tomorrow: number;
  rain_day_after: number;
  shown_basis: string | null;
  shown_direction: string | null;
  t1: number | null;
  t1_lo: number | null;
  t1_hi: number | null;
  t2: number | null;
  t2_lo: number | null;
  t2_hi: number | null;
  /** The predictor that made t1 and t2 (OUTLOOK_METHOD). */
  method: number;
  /** Tomorrow as the site showed it (learned corrections and the rain-day estimate included); null without numbers. */
  shown_t1: number | null;
  shown_t1_lo: number | null;
  shown_t1_hi: number | null;
  /** The day after as the site showed it; null without numbers or when that figure is left out. */
  shown_t2: number | null;
  shown_t2_lo: number | null;
  shown_t2_hi: number | null;
}

/** Today's snapshot for a gauge, or null without a fresh level or today's rain (when there is no outlook either). */
export function snapshotOf(row: SnapshotGaugeRow, now: Date): Snapshot | null {
  const rain = parseJson<StoredRain>(row.rain);
  const today = ukToday(now);
  if (!row.forecast_model || row.level == null || isStale(row.level_at, now.getTime()) || !rain || rain.day !== today) return null;
  const model = parseJson<ForecastModel>(row.forecast_model);
  const dc = dayChange(row.level, row.level_at, row.level_day_ago, row.level_day_ago_at);
  // The raw model, even where the site shows a direction only, so a demoted gauge can show it has recovered.
  const peaks = waterDayPeaks(parseJson<StoredRecent>(row.recent ?? null), today);
  const p = model?.usable && model.levels ? predictOutlook(model, row.level, rain, dc ?? 0, peaks) : null;
  const shown = parseJson<GaugeOutlook>(row.outlook);
  // Only today's: an outlook left over from before midnight was about a different tomorrow.
  const current = shown?.basis === 'model' && shown.at && ukToday(new Date(shown.at)) === today;
  const shownT1 = current ? shown.tomorrow : null;
  const shownT2 = current ? shown.day_after : null;
  return {
    station_no: row.station_no,
    issued_day: today,
    issued_at: now.toISOString(),
    level_now: row.level,
    day_change: dc == null ? null : Math.round(dc * 1000) / 1000,
    rain_today: rain.today,
    rain_tomorrow: rain.tomorrow,
    rain_day_after: rain.dayAfter,
    shown_basis: shown?.basis ?? null,
    shown_direction: shown?.direction ?? null,
    t1: p?.tomorrow.level ?? null,
    t1_lo: p?.tomorrow.lo ?? null,
    t1_hi: p?.tomorrow.hi ?? null,
    t2: p?.dayAfter.level ?? null,
    t2_lo: p?.dayAfter.lo ?? null,
    t2_hi: p?.dayAfter.hi ?? null,
    method: OUTLOOK_METHOD,
    shown_t1: shownT1?.level ?? null,
    shown_t1_lo: shownT1?.lo ?? null,
    shown_t1_hi: shownT1?.hi ?? null,
    shown_t2: shownT2?.level ?? null,
    shown_t2_lo: shownT2?.lo ?? null,
    shown_t2_hi: shownT2?.hi ?? null,
  };
}

async function inChunks(db: D1Database, stmts: D1PreparedStatement[]): Promise<void> {
  for (let i = 0; i < stmts.length; i += WRITE_BATCH) await db.batch(stmts.slice(i, i + WRITE_BATCH));
}

/** Save today's outlooks (once per day), and record yesterday's rain against the snapshots it belongs to. */
export async function takeSnapshots(db: D1Database, now: Date): Promise<number> {
  const { results } = await db
    .prepare('SELECT station_no, level, level_at, level_day_ago, level_day_ago_at, forecast_model, rain, outlook, recent FROM gauges WHERE forecast_model IS NOT NULL')
    .all<SnapshotGaugeRow>();
  const today = ukToday(now);
  const stmts: D1PreparedStatement[] = [];
  let taken = 0;
  for (const row of results) {
    const s = snapshotOf(row, now);
    if (s) {
      taken++;
      stmts.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO outlook_snapshots (station_no, issued_day, issued_at, level_now, day_change, rain_today, rain_tomorrow, rain_day_after,
               shown_basis, shown_direction, t1, t1_lo, t1_hi, t2, t2_lo, t2_hi, method, shown_t1, shown_t1_lo, shown_t1_hi,
               shown_t2, shown_t2_lo, shown_t2_hi)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(s.station_no, s.issued_day, s.issued_at, s.level_now, s.day_change, s.rain_today, s.rain_tomorrow, s.rain_day_after,
            s.shown_basis, s.shown_direction, s.t1, s.t1_lo, s.t1_hi, s.t2, s.t2_lo, s.t2_hi, s.method, s.shown_t1, s.shown_t1_lo, s.shown_t1_hi,
            s.shown_t2, s.shown_t2_lo, s.shown_t2_hi),
      );
    }
    // This morning's "yesterday" is the rain that fell on the day of yesterday's snapshot and the day after the one before.
    const rain = parseJson<StoredRain>(row.rain);
    if (rain && rain.day === today) {
      stmts.push(
        db.prepare('UPDATE outlook_snapshots SET rain_fell_d0 = ? WHERE station_no = ? AND issued_day = ? AND rain_fell_d0 IS NULL').bind(rain.yesterday, row.station_no, addDays(today, -1)),
        db.prepare('UPDATE outlook_snapshots SET rain_fell_t1 = ? WHERE station_no = ? AND issued_day = ? AND rain_fell_t1 IS NULL').bind(rain.yesterday, row.station_no, addDays(today, -2)),
      );
    }
  }
  await inChunks(db, stmts);
  return taken;
}

interface PendingRow {
  station_no: string;
  issued_day: string;
  actual_d0: number | null;
  actual_t1: number | null;
  actual_t2: number | null;
}

/** Peaks to fill in for a snapshot from a gauge's daily peaks (by date), or null when there is nothing new. */
export function newPeaks(row: PendingRow, peaks: Map<string, number>): [number | null, number | null, number | null] | null {
  const d0 = row.actual_d0 ?? peaks.get(row.issued_day) ?? null;
  const t1 = row.actual_t1 ?? peaks.get(addDays(row.issued_day, 1)) ?? null;
  const t2 = row.actual_t2 ?? peaks.get(addDays(row.issued_day, 2)) ?? null;
  return d0 === row.actual_d0 && t1 === row.actual_t1 && t2 === row.actual_t2 ? null : [d0, t1, t2];
}

/** Fill in the daily peaks SEPA has published for recent snapshots, noting the day each was first known. */
export async function checkSnapshots(db: D1Database, now: Date): Promise<number> {
  const { results: pending } = await db
    .prepare(
      `SELECT station_no, issued_day, actual_d0, actual_t1, actual_t2 FROM outlook_snapshots
       WHERE issued_day >= ? AND (actual_d0 IS NULL OR actual_t1 IS NULL OR actual_t2 IS NULL)`,
    )
    .bind(addDays(ukToday(now), -CHECK_DAYS))
    .all<PendingRow>();
  if (!pending.length) return 0;
  const ids = await fetchDayMaxIds();
  const stations = [...new Set(pending.map((r) => r.station_no))].filter((s) => ids.has(s));
  const byTs = new Map(stations.map((s) => [ids.get(s)!, s]));
  const peaks = new Map<string, Map<string, number>>();
  for (let i = 0; i < stations.length; i += SEPA_BATCH) {
    const series = await fetchSeriesValues(stations.slice(i, i + SEPA_BATCH).map((s) => ids.get(s)!), `P${CHECK_DAYS + 3}D`);
    for (const s of series) {
      const station = byTs.get(s.ts_id);
      // Day.Max is stamped 09:00Z on its day; the date part is the day, as in the data the models were fitted to.
      if (station) peaks.set(station, new Map(s.points.map(([t, v]) => [t.slice(0, 10), v])));
    }
  }
  const today = ukToday(now);
  const stmts: D1PreparedStatement[] = [];
  for (const row of pending) {
    const fill = newPeaks(row, peaks.get(row.station_no) ?? new Map());
    if (fill) {
      stmts.push(
        db
          .prepare(
            `UPDATE outlook_snapshots SET actual_d0 = ?1, actual_t1 = ?2, actual_t2 = ?3,
               actual_t1_known = COALESCE(actual_t1_known, CASE WHEN ?2 IS NOT NULL THEN ?6 END),
               actual_t2_known = COALESCE(actual_t2_known, CASE WHEN ?3 IS NOT NULL THEN ?6 END)
             WHERE station_no = ?4 AND issued_day = ?5`,
          )
          .bind(...fill, row.station_no, row.issued_day, today),
      );
    }
  }
  await inChunks(db, stmts);
  return stmts.length;
}

interface CheckedRow {
  station_no: string;
  issued_day: string;
  t1_known: string;
  t2_known: string;
  level_now: number;
  t1: number;
  t1_lo: number;
  t1_hi: number;
  t2: number;
  t2_lo: number;
  t2_hi: number;
  actual_t1: number | null;
  actual_t2: number | null;
}

/** Same corrections and state, ignoring when they were computed. */
const sameLearned = (a: LearnedOutlook | null, b: LearnedOutlook | null) => JSON.stringify(a && { ...a, at: '' }) === JSON.stringify(b && { ...b, at: '' });

/**
 * Re-learn every gauge's corrections from its checked snapshots; writes only the gauges that changed.
 * Only snapshots made by the current predictor count (ones from before the column have no method):
 * another predictor's misses say nothing about this one's. After a change of method a gauge
 * therefore starts again with no corrections, keeping only whether it was demoted.
 */
export async function relearn(db: D1Database, now: Date): Promise<number> {
  const since = addDays(ukToday(now), -(WINDOW + MIN_TRAIN + CHECK_DAYS));
  const [{ results: rows }, { results: current }] = await Promise.all([
    db
      .prepare(
        `SELECT station_no, issued_day, level_now, t1, t1_lo, t1_hi, t2, t2_lo, t2_hi, actual_t1, actual_t2,
                COALESCE(actual_t1_known, date(issued_day, '+' || (1 + ?3) || ' days')) AS t1_known,
                COALESCE(actual_t2_known, date(issued_day, '+' || (2 + ?3) || ' days')) AS t2_known
         FROM outlook_snapshots
         WHERE issued_day >= ?1 AND method = ?2 AND t1 IS NOT NULL AND (actual_t1 IS NOT NULL OR actual_t2 IS NOT NULL) ORDER BY issued_day`,
      )
      .bind(since, OUTLOOK_METHOD, PEAK_KNOWN_AFTER_DAYS)
      .all<CheckedRow>(),
    // The lowest modelled level: shown ranges are clamped at it (computeOutlook), so they are scored that way.
    db
      .prepare(
        `SELECT station_no, learned, json_extract(CASE WHEN json_valid(forecast_model) THEN forecast_model END, '$.levels[0]') AS floor
         FROM gauges WHERE forecast_model IS NOT NULL OR learned IS NOT NULL`,
      )
      .all<{ station_no: string; learned: string | null; floor: number | null }>(),
  ]);
  const prev = new Map(current.map((r) => [r.station_no, parseJson<LearnedOutlook>(r.learned)]));
  const floors = new Map(current.map((r) => [r.station_no, r.floor]));
  const byStation = new Map<string, CheckedRow[]>();
  for (const r of rows) byStation.set(r.station_no, [...(byStation.get(r.station_no) ?? []), r]);

  const stmts: D1PreparedStatement[] = [];
  for (const [station, list] of byStation) {
    const tomorrow: CheckedDay[] = list
      .filter((r) => r.actual_t1 != null)
      .map((r) => ({ issued: r.issued_day, known: r.t1_known, now: r.level_now, pred: r.t1, lo: r.t1_lo, hi: r.t1_hi, actual: r.actual_t1! }));
    const dayAfter: CheckedDay[] = list
      .filter((r) => r.actual_t2 != null)
      .map((r) => ({ issued: r.issued_day, known: r.t2_known, now: r.level_now, pred: r.t2, lo: r.t2_lo, hi: r.t2_hi, actual: r.actual_t2! }));
    const old = prev.get(station) ?? null;
    const was = { demoted: old?.demoted ?? false, day_after_demoted: old?.day_after_demoted ?? false };
    const next: LearnedOutlook = { ...learnOutlook(tomorrow, dayAfter, was, now, floors.get(station) ?? undefined), method: OUTLOOK_METHOD };
    if (!sameLearned(old, next)) stmts.push(db.prepare('UPDATE gauges SET learned = ? WHERE station_no = ?').bind(JSON.stringify(next), station));
  }
  await inChunks(db, stmts);
  return stmts.length;
}

/** Checked days the published accuracy covers. */
export const ACCURACY_DAYS = 30;
/** Fewer checked outlooks than this and there is nothing worth publishing. */
const ACCURACY_MIN = 200;
export const ACCURACY_KEY = 'outlook_accuracy';

/** How tomorrow's outlook, as shown, did over the most recent ACCURACY_DAYS checked days; null with too few. */
export function outlookAccuracy(rows: Array<{ level_now: number; p: number; lo: number; hi: number; actual: number }>, days: number, now: Date): OutlookAccuracy | null {
  if (rows.length < ACCURACY_MIN) return null;
  const misses = rows.map((r) => Math.abs(r.actual - r.p)).sort((a, b) => a - b);
  const share = (n: number) => Math.round((n / rows.length) * 100) / 100;
  return {
    days,
    checked: rows.length,
    inside: share(rows.filter((r) => r.actual >= r.lo && r.actual <= r.hi).length),
    median_miss: Math.round(misses[Math.floor(misses.length / 2)] * 1000) / 1000,
    beat_same: share(rows.filter((r) => Math.abs(r.actual - r.p) < Math.abs(r.actual - r.level_now)).length),
    at: now.toISOString(),
  };
}

/** Work out the published accuracy from checked snapshots that showed numbers, and store it (site_stats). */
export async function storeAccuracy(db: D1Database, now: Date): Promise<OutlookAccuracy | null> {
  const last = await db.prepare('SELECT max(issued_day) AS day FROM outlook_snapshots WHERE actual_t1 IS NOT NULL').first<{ day: string | null }>();
  if (!last?.day) return null;
  const from = addDays(last.day, -(ACCURACY_DAYS - 1));
  const { results } = await db
    .prepare(
      `SELECT level_now, COALESCE(shown_t1, t1) AS p, COALESCE(shown_t1_lo, t1_lo) AS lo, COALESCE(shown_t1_hi, t1_hi) AS hi, actual_t1 AS actual
       FROM outlook_snapshots WHERE issued_day >= ? AND shown_basis = 'model' AND actual_t1 IS NOT NULL AND COALESCE(shown_t1, t1) IS NOT NULL`,
    )
    .bind(from)
    .all<{ level_now: number; p: number; lo: number; hi: number; actual: number }>();
  const stats = outlookAccuracy(results, ACCURACY_DAYS, now);
  if (stats) {
    await db
      .prepare('INSERT INTO site_stats (key, value, at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at')
      .bind(ACCURACY_KEY, JSON.stringify(stats), stats.at)
      .run();
  }
  return stats;
}

export async function runDailyLearning(db: D1Database, now = new Date()): Promise<string> {
  const taken = await takeSnapshots(db, now);
  // A SEPA failure only delays the checks to tomorrow; learning still runs on what is already checked.
  const checked = await checkSnapshots(db, now).catch((e) => {
    console.error('outlook check failed', e);
    return 0;
  });
  const ten = await checkTenOClock(db, now).catch((e) => {
    console.error('10:00 level check failed', e);
    return 0;
  });
  const learned = await relearn(db, now);
  await storeForecastAccuracy(db, now).catch((e) => console.error('forecast accuracy failed', e));
  const accuracy = await storeAccuracy(db, now).catch((e) => {
    console.error('outlook accuracy failed', e);
    return null;
  });
  return `${taken} outlooks saved, ${checked} checked, ${ten} levels at 10:00, ${learned} gauges' corrections changed` +
    (accuracy ? `, accuracy ${Math.round(accuracy.inside * 100)}% inside over ${accuracy.checked}` : '');
}
