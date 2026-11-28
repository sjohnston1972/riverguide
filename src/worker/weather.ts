// Open-Meteo forecast (CC BY 4.0) with the past day's rain, cached 30 minutes per ~1 km cell.

import type { RainSeries, Weather, WeatherDay } from '../shared/types.ts';
import { UpstreamError } from '../shared/upstream.ts';

interface RainHourly {
  time: string[];
  precipitation: number[];
}

interface OpenMeteo {
  hourly: RainHourly & { temperature_2m: (number | null)[]; wind_speed_10m: number[]; weather_code?: number[]; is_day?: number[] };
}

const ukDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' });
const endOfForecast = (now: number) => new Date(Date.parse(ukDate.format(now)) + 3 * 86_400_000).toISOString().slice(0, 10);

const TTL_SECONDS = 30 * 60;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

function validRain(data: unknown): data is { hourly: RainHourly } {
  const h = (data as { hourly?: Partial<RainHourly> } | null)?.hourly;
  if (!Array.isArray(h?.time) || !h.time.length || !Array.isArray(h.precipitation) || h.precipitation.length !== h.time.length) return false;
  const start = Date.parse(h.time[0] + ':00Z');
  return h.time.every((t, i) => typeof t === 'string' && Date.parse(t + ':00Z') === start + i * 3_600_000) &&
    h.precipitation.every((v) => finite(v) && v >= 0);
}

function validWeather(data: unknown): data is OpenMeteo {
  if (!validRain(data)) return false;
  const h = data.hourly as Partial<OpenMeteo['hourly']> & RainHourly;
  const valid = (values: unknown, check: (v: unknown) => boolean) =>
    Array.isArray(values) && values.length === h.time.length && values.every(check);
  return valid(h.temperature_2m, (v) => v === null || finite(v)) && valid(h.wind_speed_10m, finite) &&
    valid(h.weather_code, finite) && valid(h.is_day, finite);
}

const FORECAST_DAYS = 4;

async function cachedForecast<T extends { hourly: RainHourly }>(
  url: string, pastDays: number, ctx: ExecutionContext, valid: (value: unknown) => value is T,
): Promise<T> {
  const cache = caches.default;
  const key = new Request(url);
  const complete = (value: unknown): value is T => valid(value) && value.hourly.time.length === (pastDays + FORECAST_DAYS) * 24;
  const hit = await cache.match(key);
  const cached: unknown = await hit?.json().catch(() => null);
  if (complete(cached)) return cached;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    if (!complete(data)) throw new Error('Incomplete forecast');
    ctx.waitUntil(cache.put(key, new Response(JSON.stringify(data), { headers: { 'cache-control': `public, max-age=${TTL_SECONDS}` } })));
    return data;
  } catch (err) {
    throw new UpstreamError('Open-Meteo', `Open-Meteo: ${String(err)}`);
  }
}

export function summariseWeather(lat: number, lon: number, data: OpenMeteo, now = Date.now()): Weather {
  const h = data.hourly;
  // Open-Meteo returns local times without an offset when timezone=GMT; treat as UTC.
  const times = h.time.map((t) => Date.parse(`${t}:00Z`));
  const sum = (from: number, to: number) =>
    Math.round(times.reduce((acc, t, i) => (t >= from && t < to ? acc + h.precipitation[i] : acc), 0) * 10) / 10;
  const hourStart = now - (now % 3_600_000);
  const hours = times
    .map((t, i) => ({ t, i, temp: h.temperature_2m[i] }))
    .filter((hour): hour is { t: number; i: number; temp: number } =>
      hour.t >= hourStart && hour.t < hourStart + 48 * 3_600_000 && finite(hour.temp))
    .map(({ i, temp }) => ({
      time: `${h.time[i]}:00Z`,
      temp_c: temp,
      rain_mm: h.precipitation[i],
      wind_kmh: h.wind_speed_10m[i],
    }));
  const codes = h.weather_code;
  const n = times.indexOf(hourStart);
  const current =
    codes && n >= 0 && finite(h.temperature_2m[n])
      ? { temp_c: h.temperature_2m[n], code: codes[n], is_day: (h.is_day?.[n] ?? 1) === 1, wind_kmh: h.wind_speed_10m[n] }
      : null;
  // Today, tomorrow and the day after, by UK date, from every hour we have of each.
  const days: WeatherDay[] = [];
  if (codes) {
    const byDate = new Map<string, number[]>();
    times.forEach((t, i) => {
      const d = ukDate.format(t);
      byDate.set(d, [...(byDate.get(d) ?? []), i]);
    });
    const today = ukDate.format(hourStart);
    const end = endOfForecast(hourStart);
    for (const [date, idx] of byDate) {
      if (date < today || date >= end || idx.length < 18) continue;
      const temps = idx.map((i) => h.temperature_2m[i]).filter(finite);
      if (!temps.length) continue;
      days.push({
        date,
        code: Math.max(...idx.map((i) => codes[i])),
        max_c: Math.max(...temps),
        min_c: Math.min(...temps),
        rain_mm: Math.round(idx.reduce((s, i) => s + h.precipitation[i], 0) * 10) / 10,
      });
    }
  }
  return {
    lat,
    lon,
    rain_past_24h_mm: sum(hourStart - 24 * 3_600_000, hourStart),
    rain_next_24h_mm: sum(hourStart, hourStart + 24 * 3_600_000),
    rain_next_48h_mm: sum(hourStart, hourStart + 48 * 3_600_000),
    hours,
    now: current,
    days,
  };
}

export async function getWeather(latIn: number, lonIn: number, ctx: ExecutionContext): Promise<Weather> {
  const lat = Math.round(latIn * 100) / 100;
  const lon = Math.round(lonIn * 100) / 100;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=temperature_2m,precipitation,wind_speed_10m,weather_code,is_day&past_days=1&forecast_days=${FORECAST_DAYS}&timezone=GMT`;

  return summariseWeather(lat, lon, await cachedForecast(url, 1, ctx, validWeather));
}

/** Days of past rain fetched for each history period (a day spare, so the period's start is covered). */
const RAIN_PAST_DAYS: Record<string, number> = { P1D: 2, P2D: 3, P7D: 8, P30D: 31 };

/** Hourly rain at a gauge for the level graph: the history period plus the forecast to the end of the day after tomorrow. */
export async function getRainSeries(stationNo: string, latIn: number, lonIn: number, period: string, ctx: ExecutionContext): Promise<RainSeries> {
  const lat = Math.round(latIn * 100) / 100;
  const lon = Math.round(lonIn * 100) / 100;
  const pastDays = RAIN_PAST_DAYS[period] ?? 3;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&hourly=precipitation&past_days=${pastDays}&forecast_days=${FORECAST_DAYS}&timezone=GMT`;
  const { hourly } = await cachedForecast(url, pastDays, ctx, validRain);
  const end = endOfForecast(Date.now());
  const endIndex = hourly.time.findIndex((t) => ukDate.format(Date.parse(t + ':00Z')) >= end);
  return {
    station_no: stationNo,
    period,
    start: `${hourly.time[0]}:00Z`,
    mm: hourly.precipitation.slice(0, endIndex < 0 ? undefined : endIndex).map((v) => Math.round(v * 10) / 10),
  };
}
