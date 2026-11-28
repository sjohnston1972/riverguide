import { afterEach, expect, it, vi } from 'vitest';
import { refreshGaugeMetadata } from '../src/worker/poll.ts';
import { sqliteD1 } from './sqlite-d1.ts';

afterEach(() => vi.unstubAllGlobals());

it('keeps typical ranges when the SEPA metadata response omits them', async () => {
  const db = await sqliteD1();
  db.sql.exec("INSERT INTO gauges (station_no, name, lat, lon, ts_id, typical_low, typical_high) VALUES ('1', 'Old', 57, -5, 't1', 0.2, 1.5)");
  vi.stubGlobal('fetch', vi.fn(async (url: string) => Response.json(
    url.includes('getTimeseriesList') ? [['station_no', 'ts_id'], ['1', 't1']] :
    url.includes('format=objson') ? [null] :
    [['station_no', 'station_name', 'station_latitude', 'station_longitude'], ['1', 'New', '57', '-5']],
  )));
  expect(await refreshGaugeMetadata(db as unknown as D1Database)).toBe(1);
  expect(db.sql.prepare("SELECT name, typical_low, typical_high FROM gauges").get()).toMatchObject({
    name: 'New', typical_low: 0.2, typical_high: 1.5,
  });
});
