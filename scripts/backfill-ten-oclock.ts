// Fills in 10:00 levels (outlook_snapshots.actual10_t1, actual10_t2) the daily job can no longer
// get: it only looks back 8 days (src/worker/accuracy.ts). For the forecasts saved before the
// Accuracy page existed, or after a long SEPA outage.
//
// Uses SEPA's public keyless access, never the site's API key, one short window per day with a
// pause between requests. Writes SQL; nothing changes until it is applied:
//   node scripts/backfill-ten-oclock.ts
//   npx wrangler d1 execute riverguide --remote --file data/private/ten-oclock.sql
// The last line clears the stored page figures, so the next visit works them out afresh.

import { writeFileSync } from 'node:fs';
import { fetchTenLevels, tenOClock } from '../src/shared/accuracy.ts';
import { addDays } from '../src/shared/status.ts';
import { d1Query } from './d1-query.ts';

const OUT = 'data/private/ten-oclock.sql';
const BATCH = 150;
const PAUSE_MS = 1500;

const rows = d1Query<{ station_no: string; ts_id: string; issued_day: string; t1: number; t2: number }>(`
  SELECT s.station_no, g.ts_id, s.issued_day, s.actual10_t1 IS NULL AS t1, s.actual10_t2 IS NULL AS t2
  FROM outlook_snapshots s JOIN gauges g USING (station_no) WHERE s.actual10_t1 IS NULL OR s.actual10_t2 IS NULL`);
const due = new Map<string, Map<string, { station_no: string; ts_id: string }>>();
for (const r of rows) {
  for (const [missing, n] of [[r.t1, 1], [r.t2, 2]]) {
    const day = addDays(r.issued_day, n);
    if (!missing || tenOClock(day).getTime() > Date.now()) continue;
    if (!due.has(day)) due.set(day, new Map());
    due.get(day)!.set(r.station_no, r);
  }
}

const sql: string[] = [];
let found = 0;
for (const [day, gauges] of [...due].sort(([a], [b]) => a.localeCompare(b))) {
  const list = [...gauges.values()];
  for (let i = 0; i < list.length; i += BATCH) {
    for (const [station, level] of await fetchTenLevels(day, list.slice(i, i + BATCH))) {
      found++;
      for (const n of [1, 2]) {
        sql.push(`UPDATE outlook_snapshots SET actual10_t${n} = ${level} WHERE station_no = '${station}' AND issued_day = '${addDays(day, -n)}' AND actual10_t${n} IS NULL;`);
      }
    }
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
  process.stdout.write(`\r${day}: ${found} levels   `);
}
sql.push("DELETE FROM site_stats WHERE key = 'forecast_accuracy';");
writeFileSync(OUT, `${sql.join('\n')}\n`);
console.log(`\n${due.size} days, ${found} levels -> ${OUT}`);
