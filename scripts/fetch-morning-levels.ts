// Fetches each linked gauge's level at 07:00 UK time every day for three years (SEPA 15-minute
// series) -> data/private/morning-levels.json, for fitting the outlook on the input the site
// actually has at 07:22: the latest reading then, which SEPA publishes 15-45 minutes late.
//
// Uses SEPA's public keyless access, never the site's API key: one gauge per request, a pause
// between requests, and it stops at the first refusal or error. Saves after every gauge, so a
// rerun picks up where it stopped.
//
// Usage: node scripts/fetch-morning-levels.ts [--pause=20]

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { KIWIS, parseTable, type SepaStation } from '../src/shared/sepa.ts';

const OUT = 'data/private/morning-levels.json';
const FROM = '2023-10-01';
/** UK clock time sampled: the last reading at or before it, within the hour before. */
const AT_HOUR = 7;
const pauseS = Number(process.argv.find((a) => a.startsWith('--pause='))?.slice(8) ?? 20);

const linked = new Set<string>([
  ...(JSON.parse(readFileSync('data/enrichment.json', 'utf8')) as Array<{ links: Array<{ station_no: string }> }>).flatMap((s) => s.links.map((l) => l.station_no)),
  ...(JSON.parse(readFileSync('data/wtw-import.json', 'utf8')) as { bands: Array<{ station_no: string }> }).bands.map((b) => b.station_no),
]);
const gauges = (JSON.parse(readFileSync('data/gauges.json', 'utf8')) as SepaStation[]).filter((g) => linked.has(g.station_no));

type Store = { from: string; to: string; at_hour: number; levels: Record<string, Record<string, number>> };
const store: Store = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { from: FROM, to: '', at_hour: AT_HOUR, levels: {} };
const to = new Date().toISOString().slice(0, 10);
store.to ||= to;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function get(params: string): Promise<unknown> {
  const res = await fetch(`${KIWIS}&${params}`, { headers: { accept: 'application/json' } });
  const text = await res.text();
  if (!res.ok) throw new Error(`SEPA ${res.status}: ${text.slice(0, 200)}`);
  const body = JSON.parse(text) as unknown;
  if (body && typeof body === 'object' && !Array.isArray(body) && (body as { type?: string }).type === 'error') throw new Error(`SEPA error: ${text.slice(0, 200)}`);
  return body;
}

const ukParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** UK date and minutes past midnight of a UTC timestamp. */
function ukClock(iso: string): [string, number] {
  const p = Object.fromEntries(ukParts.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return [`${p.year}-${p.month}-${p.day}`, Number(p.hour) * 60 + Number(p.minute)];
}

const list = parseTable(await get('request=getTimeseriesList&stationparameter_name=Level&ts_name=15minute&returnfields=station_no,ts_id&format=json'));
const ts = new Map(list.map((r) => [r.station_no, r.ts_id]));
const todo = gauges.filter((g) => ts.has(g.station_no) && !store.levels[g.station_no]);
console.log(`${gauges.length} gauges, ${Object.keys(store.levels).length} done, ${todo.length} to fetch (${pauseS}s apart)`);

for (const [i, g] of todo.entries()) {
  if (i) await sleep(pauseS * 1000);
  let raw: unknown;
  try {
    raw = await get(`request=getTimeseriesValues&ts_id=${ts.get(g.station_no)}&from=${store.from}&to=${store.to}&returnfields=Timestamp,Value&format=json`);
  } catch (e) {
    console.error(`\nstopped at ${g.station_no} (${i}/${todo.length}): ${String(e)}`);
    process.exit(1);
  }
  const points = ((raw as Array<{ data?: Array<[string, number | null]> }>)[0]?.data ?? []).filter((p): p is [string, number] => Number.isFinite(p[1]));
  const byDay: Record<string, number> = {};
  for (const [t, v] of points) {
    const [day, min] = ukClock(t);
    if (min <= AT_HOUR * 60 && min > (AT_HOUR - 1) * 60) byDay[day] = v; // ascending, so the last one up to 07:00 wins
  }
  store.levels[g.station_no] = byDay;
  writeFileSync(OUT, JSON.stringify(store));
  process.stdout.write(`\r${i + 1}/${todo.length} ${g.station_no}: ${Object.keys(byDay).length} days   `);
}
console.log(`\ndone: ${Object.keys(store.levels).length} gauges in ${OUT}`);
