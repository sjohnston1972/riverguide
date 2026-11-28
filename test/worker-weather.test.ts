import { afterEach, expect, it, vi } from 'vitest';
import { fetchRain } from '../src/worker/poll.ts';
import { getRainSeries, getWeather, summariseWeather } from '../src/worker/weather.ts';

afterEach(() => vi.unstubAllGlobals());

it.each([getWeather, (lat: number, lon: number, ctx: ExecutionContext) => getRainSeries('1', lat, lon, 'P2D', ctx)])(
  'rejects a 200 error body without caching it', async (load) => {
    const put = vi.fn();
    vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: true })));
    const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
    await expect(load(57, -5, ctx)).rejects.toMatchObject({ source: 'Open-Meteo' });
    expect(put).not.toHaveBeenCalled();
  },
);

it('leaves a gauge without daily rain when tomorrow is missing', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    daily: { time: ['2026-07-10', '2026-07-11', '2026-07-12', '2026-07-13'], precipitation_sum: [1, 2, null, 4] },
  })));
  expect(await fetchRain([{ station_no: '1', lat: 57, lon: -5 }], new Date('2026-07-11T11:00:00Z'))).toEqual([['1', null]]);
});

it('ignores missing temperatures in the daily range', () => {
  const start = Date.parse('2026-02-11T00:00:00Z');
  const time = Array.from({ length: 24 }, (_, i) => new Date(start + i * 3_600_000).toISOString().slice(0, 16));
  const weather = summariseWeather(57, -5, {
    hourly: { time, precipitation: time.map(() => 0), temperature_2m: time.map((_, i) => i === 0 ? null : 6),
      wind_speed_10m: time.map(() => 10), weather_code: time.map(() => 3) },
  }, start);
  expect(weather.now).toBeNull();
  expect(weather.days?.[0]).toMatchObject({ min_c: 6, max_c: 6 });
});

it('keeps all three UK weather days just after summer midnight', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-07-10T23:30:00Z'));
  const put = vi.fn();
  vi.stubGlobal('caches', { default: { match: async () => undefined, put } });
  const upstream = vi.fn(async (url: string) => {
    const params = new URL(url).searchParams;
    const days = Number(params.get('forecast_days'));
    const past = Number(params.get('past_days'));
    const start = Date.parse('2026-07-10T00:00:00Z') - past * 86_400_000;
    const time = Array.from({ length: (days + past) * 24 }, (_, i) => new Date(start + i * 3_600_000).toISOString().slice(0, 16));
    return Response.json({ hourly: { time, precipitation: time.map(() => 1), temperature_2m: time.map(() => 6),
      wind_speed_10m: time.map(() => 10), weather_code: time.map(() => 3), is_day: time.map(() => 1) } });
  });
  vi.stubGlobal('fetch', upstream);
  const ctx = { waitUntil: () => {} } as unknown as ExecutionContext;
  try {
    const weather = await getWeather(57, -5, ctx);
    expect(weather.days?.map((d) => [d.date, d.rain_mm])).toEqual([
      ['2026-07-11', 24], ['2026-07-12', 24], ['2026-07-13', 24],
    ]);
    const rain = await getRainSeries('1', 57, -5, 'P2D', ctx);
    expect(Date.parse(rain.start) + rain.mm.length * 3_600_000).toBe(Date.parse('2026-07-13T23:00:00Z'));
    expect(upstream.mock.calls.every(([url]) => new URL(url).searchParams.get('forecast_days') === '4')).toBe(true);
  } finally {
    vi.restoreAllMocks();
  }
});
