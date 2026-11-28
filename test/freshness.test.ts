import { describe, expect, it } from 'vitest';
import { detailNow, gaugeNow, summaryNow } from '../src/client/freshness.ts';
import { clockDate } from '../src/client/labels.ts';
import type { Gauge, SectionDetail, SectionGaugeLink, SectionSummary } from '../src/shared/types.ts';

const now = Date.parse('2026-11-28T12:00:00Z');
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

const outlook = { basis: 'model', direction: 'rise', tomorrow: { level: 1, lo: 0.9, hi: 1.2 }, day_after: null, rain_today_mm: 4, rain_tomorrow_mm: 9, at: ago(26) } as const;
const gauge = (over: Partial<Gauge> = {}): Gauge =>
  ({ station_no: 'G1', name: 'Test Bridge', level: 0.8, level_at: ago(1), trend: 'rising', typical_status: 'typical', days_reached_pct: 40, stale: false, outlook, ...over }) as Gauge;
const link = (g: Gauge): SectionGaugeLink =>
  ({ station_no: g.station_no, min_level: 0.5, max_level: 1.5, gauge: g, status: 'runnable', step: 'medium', status_tomorrow: 'high', step_tomorrow: 'high' }) as SectionGaugeLink;
const summary = (over: Partial<SectionSummary> = {}): SectionSummary =>
  ({ slug: 'test', station_no: 'G1', level: 0.8, level_at: ago(1), stale: false, status: 'runnable', trend: 'rising', step: 'medium', outlook: 'rise', status_tomorrow: 'high', step_tomorrow: 'high', tomorrow: outlook.tomorrow, ...over }) as SectionSummary;

describe('summaryNow', () => {
  it('leaves a reading under three hours old alone', () => {
    const s = summary();
    expect(summaryNow(s, now)).toBe(s);
  });

  it('turns a day-old saved copy from Runnable to Unknown, with no trend or outlook', () => {
    const s = summaryNow(summary({ level_at: ago(26) }), now);
    expect(s).toMatchObject({ stale: true, status: 'unknown', trend: 'unknown', step: null, outlook: null, status_tomorrow: null, step_tomorrow: null, tomorrow: null });
    // The reading itself is kept: it is shown as old, not hidden.
    expect(s.level).toBe(0.8);
  });

  it('goes stale just past three hours, and leaves sections without a gauge alone', () => {
    expect(summaryNow(summary({ level_at: ago(3) }), now).stale).toBe(false);
    expect(summaryNow(summary({ level_at: ago(3.01) }), now).stale).toBe(true);
    const none = summary({ station_no: null, level: null, level_at: null, status: 'unknown' });
    expect(summaryNow(none, now)).toBe(none);
  });
});

describe('detailNow', () => {
  const detail = (g: Gauge, nearby: Gauge[] = []): SectionDetail => ({ ...summary({ level_at: g.level_at }), links: [link(g)], nearby_gauges: nearby }) as SectionDetail;

  it('returns the same object while every reading is current', () => {
    const d = detail(gauge(), [gauge({ station_no: 'G2' })]);
    expect(detailNow(d, now)).toBe(d);
  });

  it('ages the headline, each linked gauge and the nearby gauges', () => {
    const d = detailNow(detail(gauge({ level_at: ago(26) }), [gauge({ station_no: 'G2', level_at: ago(5) }), gauge({ station_no: 'G3' })]), now);
    expect(d).toMatchObject({ stale: true, status: 'unknown', outlook: null });
    expect(d.links[0]).toMatchObject({ status: 'unknown', step: null, status_tomorrow: null, step_tomorrow: null });
    expect(d.links[0].gauge).toMatchObject({ stale: true, trend: 'unknown', typical_status: 'unknown', days_reached_pct: null, outlook: null });
    expect(d.nearby_gauges.map((g) => g.stale)).toEqual([true, false]);
  });

  it('never makes a reading the server called stale current again', () => {
    const g = gauge({ stale: true, level_at: ago(1) });
    expect(gaugeNow(g, now)).toBe(g);
  });
});

describe('clockDate', () => {
  it('gives the time alone today, and the date as well on another day', () => {
    expect(clockDate('2026-11-28T09:32:00Z', now)).toBe('09:32');
    const other = clockDate('2026-11-27T14:32:00Z', now);
    expect(other).toMatch(/^14:32 on Fri,? 27 Nov$/);
  });
});
