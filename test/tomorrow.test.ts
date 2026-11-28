// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tomorrowTag } from '../src/client/components.ts';
import { applyFilters, DEFAULT_FILTERS, activeFilterCount, filtersFromQuery, filtersToQuery, runningTomorrow } from '../src/client/filters.ts';
import { detailNow, summaryNow } from '../src/client/freshness.ts';
import { linkStatusRange, tomorrowUnsure } from '../src/shared/status.ts';
import type { Gauge, PaddlerLevels, SectionDetail, SectionGaugeLink, SectionSummary } from '../src/shared/types.ts';

const now = Date.parse('2026-11-28T12:00:00Z');
const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

const summary = (over: Partial<SectionSummary> = {}): SectionSummary =>
  ({
    slug: 'test', name: 'Test Gorge', river: 'Test', region: 'West Highlands', grade_min: 3, grade_max: 3, station_no: 'G1', level: 0.4, level_at: ago(1), stale: false,
    status: 'low', trend: 'rising', step: null, outlook: 'rise', status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'runnable', hi: 'runnable' }, step_tomorrow: null,
    min_level: 0.5, max_level: 1.5, tomorrow: { level: 0.8, lo: 0.6, hi: 1 }, tomorrow_date: '2026-11-29',
    ...over,
  }) as SectionSummary;

beforeEach(() => {
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('linkStatusRange / tomorrowUnsure (#68)', () => {
  it('gives the status at each end of the range, by the same band rules as linkStatus', () => {
    expect(linkStatusRange({ lo: 0.6, hi: 1 }, 0.5, 1.5, null)).toEqual({ lo: 'runnable', hi: 'runnable' });
    expect(linkStatusRange({ lo: 0.4, hi: 1 }, 0.5, 1.5, null)).toEqual({ lo: 'low', hi: 'runnable' });
    expect(linkStatusRange({ lo: 0.4, hi: 1.6 }, 0.5, 1.5, null)).toEqual({ lo: 'low', hi: 'high' });
    // The paddler scale's Very high caps the band, and a level exactly on it is already high.
    const levels = { scrape: 0.3, low: 0.5, medium: 0.7, high: 0.9, very_high: 1.2, huge: 1.6 } as PaddlerLevels;
    expect(linkStatusRange({ lo: 1, hi: 1.2 }, 0.5, 1.5, levels)).toEqual({ lo: 'runnable', hi: 'high' });
    // No range, no band or a broken number: nothing to say.
    expect(linkStatusRange(null, 0.5, 1.5, null)).toBeNull();
    expect(linkStatusRange({ lo: 0.4, hi: 1 }, null, null, null)).toBeNull();
    expect(linkStatusRange({ lo: Number.NaN, hi: 1 }, 0.5, 1.5, null)).toBeNull();
  });

  it('is unsure only when an end of the range has a different status from the middle', () => {
    expect(tomorrowUnsure({ status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'runnable', hi: 'runnable' } })).toBe(false);
    expect(tomorrowUnsure({ status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'low', hi: 'runnable' } })).toBe(true);
    expect(tomorrowUnsure({ status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'runnable', hi: 'high' } })).toBe(true);
    // A response saved before the field existed reads as sure.
    expect(tomorrowUnsure({ status_tomorrow: 'runnable' })).toBe(false);
    expect(tomorrowUnsure({ status_tomorrow: 'runnable', status_tomorrow_range: null })).toBe(false);
    expect(tomorrowUnsure({ status_tomorrow: null, status_tomorrow_range: { lo: 'low', hi: 'runnable' } })).toBe(false);
  });
});

describe('tomorrowTag (#68)', () => {
  const texts = (el: HTMLElement | null) => [el?.querySelector('.tomorrow-long')?.textContent, el?.querySelector('.tomorrow-short')?.textContent];

  it('keeps the flat wording when the whole range is on one side of the thresholds', () => {
    const tag = tomorrowTag(summary())!;
    expect(tag.textContent).toBe('↗ Runnabletomorrowtmrw');
    expect(tag.title).toBe('Rough estimate of the peak level on tomorrow');
  });

  it('keeps the flat wording for a response without the range statuses', () => {
    const { status_tomorrow_range: _, ...old } = summary();
    expect(tomorrowTag(old)!.textContent).toBe('↗ Runnabletomorrowtmrw');
  });

  it('says "May be" when the range crosses a threshold, with a short form for phone rows', () => {
    const runnable = tomorrowTag(summary({ status_tomorrow_range: { lo: 'low', hi: 'runnable' }, tomorrow: { level: 0.8, lo: 0.45, hi: 1 } }))!;
    expect(texts(runnable)).toEqual(['↗ May be runnable tomorrow', 'May run tmrw']);
    expect(runnable.title).toBe('Rough estimate of the peak level on tomorrow: likely between 0.45 m and 1.00 m, so it could be low or runnable');

    const low = tomorrowTag(summary({ status: 'runnable', outlook: 'steady', status_tomorrow: 'low', status_tomorrow_range: { lo: 'low', hi: 'runnable' } }))!;
    expect(texts(low)).toEqual(['→ May be low tomorrow', 'May be low tmrw']);

    const high = tomorrowTag(summary({ status: 'runnable', status_tomorrow: 'high', status_tomorrow_range: { lo: 'low', hi: 'high' }, tomorrow: { level: 1.6, lo: 0.4, hi: 2 } }))!;
    expect(texts(high)).toEqual(['↗ May be high tomorrow', 'May be high tmrw']);
    expect(high.title).toBe('Rough estimate of the peak level on tomorrow: likely between 0.40 m and 2.00 m, so it could be low, runnable or high');
  });

  it('names the weekday when the saved outlook is not for tomorrow', () => {
    const tag = tomorrowTag(summary({ tomorrow_date: '2026-11-30', status_tomorrow_range: { lo: 'low', hi: 'runnable' } }))!;
    expect(texts(tag)).toEqual(['↗ May be runnable Mon', 'May run Mon']);
  });

  it('shows no tag when the middle estimate keeps the status, even if the range crosses', () => {
    expect(tomorrowTag(summary({ status: 'runnable', status_tomorrow_range: { lo: 'low', hi: 'runnable' } }))).toBeNull();
  });

  it('keeps the paddler-step wording when only the step changes', () => {
    const tag = tomorrowTag(summary({ status: 'runnable', step: 'medium', step_tomorrow: 'high', status_tomorrow_range: { lo: 'low', hi: 'runnable' } }))!;
    expect(tag.textContent).toBe('↗ Hightomorrowtmrw');
  });
});

describe('freshness (#68)', () => {
  it('clears the range statuses with the rest of tomorrow when a reading is stale', () => {
    const s = summary({ level_at: ago(26), status_tomorrow_range: { lo: 'low', hi: 'runnable' } });
    expect(summaryNow(s, now)).toMatchObject({ status_tomorrow: null, status_tomorrow_range: null, tomorrow: null });
    const gauge = { station_no: 'G1', level: 0.4, level_at: ago(26), stale: false } as Gauge;
    const link = { station_no: 'G1', gauge, status: 'low', status_tomorrow: 'runnable', status_tomorrow_range: { lo: 'low', hi: 'runnable' } } as SectionGaugeLink;
    const d = detailNow({ ...s, links: [link], nearby_gauges: [] } as unknown as SectionDetail, now);
    expect(d.links[0]).toMatchObject({ status_tomorrow: null, status_tomorrow_range: null });
  });
});

describe('Running tomorrow filter (#84)', () => {
  const on = { ...DEFAULT_FILTERS, tomorrow: true };
  const sure = summary({ slug: 'sure', name: 'Sure' });
  const maybe = summary({ slug: 'maybe', name: 'Maybe', status_tomorrow_range: { lo: 'low', hi: 'runnable' } });

  it('is kept in the URL and counted as a panel filter', () => {
    expect(filtersToQuery(on)).toBe('?tomorrow=1&fav=0');
    expect(filtersFromQuery('?tomorrow=1', true)).toMatchObject({ tomorrow: true, fav: false });
    expect(filtersFromQuery('').tomorrow).toBe(false);
    expect(activeFilterCount(on)).toBe(1);
  });

  it('shows sections predicted runnable tomorrow, and none without a numeric outlook', () => {
    expect(runningTomorrow(sure)).toBe(true);
    expect(runningTomorrow(maybe)).toBe(true);
    expect(runningTomorrow(summary({ status_tomorrow: 'low' }))).toBe(false);
    expect(runningTomorrow(summary({ status_tomorrow: null, tomorrow: null }))).toBe(false);
    expect(runningTomorrow(summary({ tomorrow: null }))).toBe(false);
    expect(runningTomorrow(summary({ stale: true }))).toBe(false);
    // A saved outlook whose "tomorrow" has become today.
    expect(runningTomorrow(summary({ tomorrow_date: '2026-11-28' }))).toBe(false);
    // An older response without the date.
    expect(runningTomorrow(summary({ tomorrow_date: undefined }))).toBe(true);
  });

  it('lists the sure ones first, then the may-be ones, each in the chosen order', () => {
    const all = [
      summary({ slug: 'm2', name: 'Bravo', status_tomorrow_range: { lo: 'low', hi: 'runnable' } }),
      summary({ slug: 'm1', name: 'Alpha', status: 'runnable', status_tomorrow_range: { lo: 'runnable', hi: 'high' } }),
      summary({ slug: 's2', name: 'Delta', status: 'runnable' }),
      summary({ slug: 's1', name: 'Charlie' }),
      summary({ slug: 'no', name: 'Aardvark', status_tomorrow: 'high' }),
      summary({ slug: 'none', name: 'Abacus', outlook: null, status_tomorrow: null, status_tomorrow_range: null, tomorrow: null }),
    ];
    // Runnable-now first within each group.
    expect(applyFilters(all, on).shown.map((s) => s.slug)).toEqual(['s2', 's1', 'm1', 'm2']);
    expect(applyFilters(all, { ...on, sort: 'name' }).shown.map((s) => s.slug)).toEqual(['s1', 's2', 'm1', 'm2']);
    // Without the chip the order is untouched by sureness.
    expect(applyFilters(all, { ...DEFAULT_FILTERS, sort: 'name' }).shown.map((s) => s.slug)).toEqual(['no', 'none', 'm1', 'm2', 's1', 's2']);
  });

  it('narrows further with Running now, the Status select and the other filters', () => {
    const all = [
      summary({ slug: 'now-and-tomorrow', status: 'runnable' }),
      summary({ slug: 'tomorrow-only', status: 'low' }),
      summary({ slug: 'now-only', status: 'runnable', status_tomorrow: 'high' }),
      summary({ slug: 'elsewhere', region: 'Far North' }),
    ];
    expect(applyFilters(all, { ...on, status: 'runnable' }).shown.map((s) => s.slug)).toEqual(['now-and-tomorrow']);
    expect(applyFilters(all, { ...on, status: 'low', region: 'West Highlands' }).shown.map((s) => s.slug)).toEqual(['tomorrow-only']);
    expect(applyFilters(all, { ...on, fav: true }, new Set(['elsewhere'])).shown.map((s) => s.slug)).toEqual(['elsewhere']);
  });
});
