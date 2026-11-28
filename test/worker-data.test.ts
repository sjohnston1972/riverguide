import { describe, expect, it } from 'vitest';
import type { BandBasis, Confidence, Gauge, Relation, SectionGaugeLink, SectionStatus } from '../src/shared/types.ts';
import { getSection, headline, listSections, toGauge, toLink } from '../src/worker/data.ts';
import { sqliteD1 } from './sqlite-d1.ts';

it('flags fresh, above-typical headline readings only when the effective band has no upper limit', async () => {
  const { sql, ...fake } = await sqliteD1();
  const db = fake as unknown as D1Database;
  sql.exec(`
    INSERT INTO sections (slug, name, river, region, grade_text, ukrgb_url)
    VALUES ('test', 'Test', 'Test', 'Test', '3', 'https://example.com');
    INSERT INTO gauges (station_no, name, lat, lon, ts_id, level, level_at, typical_low, typical_high)
    VALUES ('1', 'Test gauge', 57, -5, 't1', 2, '${new Date().toISOString()}', 0.2, 1.5);
    INSERT INTO section_gauges (slug, station_no, relation, basis, confidence, reason, min_level)
    VALUES ('test', '1', 'on-section', 'duration', 'high', 'test', 0.5);
  `);
  const summary = async () => (await listSections(db))[0];
  expect(await summary()).toMatchObject({ status: 'runnable', very_high_for_gauge: true });
  expect((await getSection(db, 'test'))?.detail.very_high_for_gauge).toBe(true);
  sql.exec("UPDATE section_gauges SET levels = '{\"very_high\": 3}'");
  expect((await summary()).very_high_for_gauge).toBeUndefined();
  sql.exec('UPDATE section_gauges SET levels = NULL; UPDATE gauges SET level = 1.5;');
  expect((await summary()).very_high_for_gauge).toBeUndefined();
  sql.exec("UPDATE gauges SET level = 2, level_at = '2000-01-01T00:00:00Z'");
  expect(await summary()).toMatchObject({ status: 'unknown' });
  expect((await summary()).very_high_for_gauge).toBeUndefined();
});

const link = (station_no: string, basis: BandBasis, confidence: Confidence, relation: Relation, status: SectionStatus, banded = true): SectionGaugeLink =>
  ({
    station_no,
    relation,
    basis,
    confidence,
    min_level: banded ? 0.5 : null,
    max_level: banded ? 1.5 : null,
    status,
    gauge: { name: station_no },
  }) as SectionGaugeLink;

describe('headline', () => {
  it('takes the highest-precedence banded link, even when it is the least confident and furthest away', () => {
    const links = [
      link('est', 'duration', 'high', 'on-section', 'low'),
      link('wtw', 'paddler', 'low', 'proxy', 'runnable'),
      link('comm', 'community', 'medium', 'downstream', 'high'),
    ];
    expect(headline(links)).toMatchObject({ status: 'high', status_basis: 'community', link: { station_no: 'comm' } });
    expect(headline([...links, link('man', 'manual', 'low', 'proxy', 'runnable')])).toMatchObject({ status_basis: 'manual', link: { station_no: 'man' } });
    expect(headline(links.slice(0, 2))).toMatchObject({ status_basis: 'paddler', link: { station_no: 'wtw' } });
  });

  it('skips unbanded links, and is unknown when no link has a band', () => {
    const unbandedPaddler = link('wtw', 'paddler', 'medium', 'on-section', 'unknown', false);
    expect(headline([unbandedPaddler, link('est', 'duration', 'low', 'proxy', 'low')])).toMatchObject({ status: 'low', status_basis: 'estimate' });
    expect(headline([unbandedPaddler])).toMatchObject({ status: 'unknown', status_basis: 'typical' });
    expect(headline([])).toMatchObject({ status: 'unknown', status_basis: 'none', link: null });
  });
});

it('drops a recent outlook at UK midnight and dates the targets from its issue day', () => {
  const at = '2026-07-10T22:50:00Z';
  const row = { level: 0.5, level_at: at, outlook: JSON.stringify({ at }) } as Parameters<typeof toGauge>[0];
  expect(toGauge(row, Date.parse('2026-07-10T22:59:00Z')).outlook).toMatchObject({
    tomorrow_date: '2026-07-11', day_after_date: '2026-07-12',
  });
  expect(toGauge(row, Date.parse('2026-07-10T23:00:00Z')).outlook).toBeNull();
});

it("sends the status at each end of tomorrow's likely range on a gauge link (#68)", () => {
  const row = { station_no: 'G1', relation: 'on-section', min_level: 0.5, max_level: 1.5, basis: 'manual', confidence: 'high', reason: '', levels: null } as unknown as Parameters<typeof toLink>[0];
  const gauge = (tomorrow: { level: number; lo: number; hi: number } | null) => ({ station_no: 'G1', level: 0.4, stale: false, outlook: tomorrow ? { tomorrow } : null }) as unknown as Gauge;
  expect(toLink(row, gauge({ level: 0.8, lo: 0.45, hi: 1 }))).toMatchObject({ status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'low', hi: 'runnable' } });
  expect(toLink(row, gauge({ level: 0.8, lo: 0.6, hi: 1 }))).toMatchObject({ status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'runnable', hi: 'runnable' } });
  expect(toLink(row, gauge(null))).toMatchObject({ status_tomorrow: null, status_tomorrow_range: null });
});
