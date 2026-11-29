// Writes data/private/forecast-models.sql: one UPDATE per gauge setting gauges.forecast_model from
// data/gauge-forecast.json, so a refit reaches the live database without a full reseed.
//
// Order: deploy the Worker that understands the new models first, then apply this:
//   node scripts/forecast-models-sql.ts
//   npx wrangler d1 execute riverguide --remote --file data/private/forecast-models.sql

import { readFileSync, writeFileSync } from 'node:fs';

const OUT = 'data/private/forecast-models.sql';
const { models } = JSON.parse(readFileSync('data/gauge-forecast.json', 'utf8')) as { models: Record<string, unknown | null> };
const sql = (v: string) => `'${v.replace(/'/g, "''")}'`;
const lines = Object.entries(models).map(
  ([station, m]) => `UPDATE gauges SET forecast_model = ${m == null ? 'NULL' : sql(JSON.stringify(m))} WHERE station_no = ${sql(station)};`,
);
writeFileSync(OUT, `${lines.join('\n')}\n`);
console.log(`${lines.length} gauges -> ${OUT}`);
