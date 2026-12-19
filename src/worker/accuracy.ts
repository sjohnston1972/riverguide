// The Accuracy page: each morning's forecast, as the site showed it at 07:22 (outlook_snapshots),
// against the level at 10:00 on the day it was for and that day's peak. The daily job (learning.ts)
// fills in the 10:00 levels and works out the page's figures; scripts/accuracy-report.ts reads the
// same rows for refining the forecast.

import { accuracyStats, type Checked, fetchTenLevels, median, missOf, tenOClock } from '../shared/accuracy.ts';
import { addDays, ukToday } from '../shared/status.ts';
import type { AccuracyLead, AccuracyTarget, ByLeadAndTarget, ForecastAccuracy, GaugeAccuracy, LevelRange } from '../shared/types.ts';

const SEPA_BATCH = 150;
const WRITE_BATCH = 100;
/** A 10:00 level still missing is asked for again for this many days. */
const CHECK_DAYS = 8;
/** Days the totals and a gauge's own chart cover. */
export const TOTAL_DAYS = 30;
/** Days of the all-gauges trend. */
export const TREND_DAYS = 90;
/** Fewer gauges than this on a day and its typical miss isn't worth drawing. */
const TREND_MIN_GAUGES = 20;
export const FORECAST_ACCURACY_KEY = 'forecast_accuracy';

const LEADS: Array<[AccuracyLead, number]> = [['t1', 1], ['t2', 2]];
const TARGETS: AccuracyTarget[] = ['ten', 'peak'];

/** Fill in the 10:00 levels for recent forecasts' days. Usually one day's worth: two SEPA requests. */
export async function checkTenOClock(db: D1Database, now: Date): Promise<number> {
  const { results: pending } = await db
    .prepare(
      `SELECT s.station_no, g.ts_id, s.issued_day, s.actual10_t1, s.actual10_t2
       FROM outlook_snapshots s JOIN gauges g USING (station_no)
       WHERE s.issued_day >= ? AND (s.actual10_t1 IS NULL OR s.actual10_t2 IS NULL)`,
    )
    .bind(addDays(ukToday(now), -CHECK_DAYS))
    .all<{ station_no: string; ts_id: string; issued_day: string; actual10_t1: number | null; actual10_t2: number | null }>();
  const due = new Map<string, Map<string, { station_no: string; ts_id: string }>>();
  for (const r of pending) {
    for (const [lead, n] of LEADS) {
      const day = addDays(r.issued_day, n);
      if (r[`actual10_${lead}`] != null || tenOClock(day).getTime() >= now.getTime()) continue;
      if (!due.has(day)) due.set(day, new Map());
      due.get(day)!.set(r.station_no, r);
    }
  }
  const stmts: D1PreparedStatement[] = [];
  let found = 0;
  for (const [day, gauges] of due) {
    const list = [...gauges.values()];
    for (let i = 0; i < list.length; i += SEPA_BATCH) {
      // A failed batch only waits for tomorrow's run.
      const levels = await fetchTenLevels(day, list.slice(i, i + SEPA_BATCH)).catch((e) => {
        console.error(`10:00 levels for ${day} failed`, e);
        return new Map<string, number>();
      });
      for (const [station, level] of levels) {
        found++;
        for (const [lead, n] of LEADS) {
          stmts.push(
            db.prepare(`UPDATE outlook_snapshots SET actual10_${lead} = ? WHERE station_no = ? AND issued_day = ? AND actual10_${lead} IS NULL`)
              .bind(level, station, addDays(day, -n)),
          );
        }
      }
    }
  }
  for (let i = 0; i < stmts.length; i += WRITE_BATCH) await db.batch(stmts.slice(i, i + WRITE_BATCH));
  return found;
}

/** A saved forecast, as shown, and what followed. */
export interface ForecastRow {
  station_no: string;
  issued_day: string;
  method: number;
  level_now: number;
  t1: number | null;
  t1_lo: number | null;
  t1_hi: number | null;
  t2: number | null;
  t2_lo: number | null;
  t2_hi: number | null;
  t1_ten: number | null;
  t2_ten: number | null;
  t1_peak: number | null;
  t2_peak: number | null;
}

// Tomorrow's shown figures were first saved on 30 Nov 2026 (0020); before that the model's own are the same.
const ROW_COLUMNS = `station_no, issued_day, COALESCE(method, 1) AS method, level_now,
  COALESCE(shown_t1, t1) AS t1, COALESCE(shown_t1_lo, t1_lo) AS t1_lo, COALESCE(shown_t1_hi, t1_hi) AS t1_hi,
  shown_t2 AS t2, shown_t2_lo AS t2_lo, shown_t2_hi AS t2_hi,
  actual10_t1 AS t1_ten, actual10_t2 AS t2_ten, actual_t1 AS t1_peak, actual_t2 AS t2_peak`;

const rangeOf = (r: ForecastRow, lead: AccuracyLead): LevelRange | null => {
  const level = r[lead];
  return level == null ? null : { level, lo: r[`${lead}_lo`] ?? level, hi: r[`${lead}_hi`] ?? level };
};

const byLeadAndTarget = <T>(f: (lead: AccuracyLead, target: AccuracyTarget) => T): ByLeadAndTarget<T> =>
  Object.fromEntries(LEADS.map(([lead]) => [lead, Object.fromEntries(TARGETS.map((t) => [t, f(lead, t)]))])) as ByLeadAndTarget<T>;

/** The page's figures from saved forecasts. `today`: the UK date it is worked out on. */
export function forecastAccuracy(rows: ForecastRow[], gauges: Array<{ station_no: string; name: string; river: string | null }>, now: Date): ForecastAccuracy {
  const from = addDays(ukToday(now), -TOTAL_DAYS);
  const recent = new Map<string, Checked[]>();
  const trend = new Map<string, Array<[miss: number, same: number]>>();
  const firstDay = new Map<number, string>();
  const push = <T>(map: Map<string, T[]>, key: string, v: T) => {
    const list = map.get(key);
    if (list) list.push(v);
    else map.set(key, [v]);
  };
  for (const r of rows) {
    for (const [lead, n] of LEADS) {
      const p = rangeOf(r, lead);
      if (!p) continue;
      const day = addDays(r.issued_day, n);
      if (lead === 't1' && day < (firstDay.get(r.method) ?? '9999')) firstDay.set(r.method, day);
      for (const target of TARGETS) {
        const actual = r[`${lead}_${target}`];
        if (actual == null) continue;
        const c: Checked = { forecast: p.level, lo: p.lo, hi: p.hi, now: r.level_now, actual };
        push(trend, `${day}|${lead}|${target}`, [Math.abs(missOf(c)), Math.abs(actual - r.level_now)]);
        if (day < from) continue;
        push(recent, `|${lead}|${target}`, c);
        push(recent, `${r.station_no}|${lead}|${target}`, c);
      }
    }
  }
  const trendDays = [...new Set([...trend.keys()].map((k) => k.slice(0, 10)))].sort();
  const changes = [...firstDay.values()].sort().slice(1);
  return {
    at: now.toISOString(),
    days: TOTAL_DAYS,
    totals: byLeadAndTarget((lead, t) => accuracyStats(recent.get(`|${lead}|${t}`) ?? [])),
    daily: trendDays.map((day) => {
      const typical = (which: 0 | 1) =>
        byLeadAndTarget((lead, t) => {
          const all = trend.get(`${day}|${lead}|${t}`) ?? [];
          return all.length < TREND_MIN_GAUGES ? null : Math.round(median(all.map((m) => m[which])) * 1000) / 1000;
        });
      return { day, miss: typical(0), same: typical(1) };
    }),
    // Two changes within days of each other are one to look at: keep the one that lasted.
    method_changes: changes.filter((d, i) => !changes[i + 1] || changes[i + 1] > addDays(d, 3)),
    gauges: gauges
      .filter((g) => LEADS.some(([lead]) => TARGETS.some((t) => recent.has(`${g.station_no}|${lead}|${t}`))))
      .map((g) => ({
        station_no: g.station_no,
        name: g.name,
        river: g.river,
        ...byLeadAndTarget((lead, t) => {
          const s = accuracyStats(recent.get(`${g.station_no}|${lead}|${t}`) ?? []);
          return s && { n: s.n, miss: s.miss, bias: s.bias };
        }),
      })),
  };
}

/** Work out the page's figures and store them (site_stats). Only forecasts that showed numbers count. */
export async function storeForecastAccuracy(db: D1Database, now: Date): Promise<ForecastAccuracy> {
  const [{ results: rows }, { results: gauges }] = await Promise.all([
    db
      .prepare(`SELECT ${ROW_COLUMNS} FROM outlook_snapshots WHERE issued_day >= ? AND shown_basis = 'model'`)
      .bind(addDays(ukToday(now), -TREND_DAYS - 1))
      .all<ForecastRow>(),
    db.prepare('SELECT station_no, name, river FROM gauges WHERE forecast_model IS NOT NULL').all<{ station_no: string; name: string; river: string | null }>(),
  ]);
  const stats = forecastAccuracy(rows, gauges, now);
  await db
    .prepare('INSERT INTO site_stats (key, value, at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, at = excluded.at')
    .bind(FORECAST_ACCURACY_KEY, JSON.stringify(stats), stats.at)
    .run();
  return stats;
}

/** The stored figures; worked out now if the daily job hasn't yet (the first visit after a deploy). */
export async function getForecastAccuracy(db: D1Database, now = new Date()): Promise<ForecastAccuracy> {
  const row = await db.prepare('SELECT value FROM site_stats WHERE key = ?').bind(FORECAST_ACCURACY_KEY).first<{ value: string }>();
  return row ? (JSON.parse(row.value) as ForecastAccuracy) : storeForecastAccuracy(db, now);
}

/** One gauge's last TOTAL_DAYS days, oldest first, by the day each forecast was for; null for an unknown gauge. */
export async function gaugeAccuracy(db: D1Database, station: string, now = new Date()): Promise<GaugeAccuracy | null> {
  const gauge = await db.prepare('SELECT station_no, name, river FROM gauges WHERE station_no = ?').bind(station).first<{ station_no: string; name: string; river: string | null }>();
  if (!gauge) return null;
  const today = ukToday(now);
  const from = addDays(today, -TOTAL_DAYS);
  const { results: rows } = await db
    .prepare(`SELECT ${ROW_COLUMNS} FROM outlook_snapshots WHERE station_no = ? AND issued_day >= ? AND shown_basis = 'model'`)
    .bind(station, addDays(from, -2))
    .all<ForecastRow>();
  const byIssued = new Map(rows.map((r) => [r.issued_day, r]));
  const days: GaugeAccuracy['days'] = [];
  for (let day = from; day < today; day = addDays(day, 1)) {
    const r1 = byIssued.get(addDays(day, -1));
    const r2 = byIssued.get(addDays(day, -2));
    if (!r1 && !r2) continue;
    days.push({
      day,
      t1: r1 ? rangeOf(r1, 't1') : null,
      t2: r2 ? rangeOf(r2, 't2') : null,
      ten: r1?.t1_ten ?? r2?.t2_ten ?? null,
      peak: r1?.t1_peak ?? r2?.t2_peak ?? null,
    });
  }
  return { ...gauge, days };
}
