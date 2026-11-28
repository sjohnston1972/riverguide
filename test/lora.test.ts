// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { classifyLoraDay, validIsoDate } from '../src/client/pages/lora.ts';
import type { LoraEbb, LoraOverview } from '../src/shared/types.ts';

const ebb = (day: string, hourUtc: number): LoraEbb => {
  const hw = Date.parse(`${day}T${String(hourUtc).padStart(2, '0')}:00:00Z`);
  const iso = (ms: number) => new Date(ms).toISOString();
  return {
    high_water: iso(hw),
    ebb_start: iso(hw + 130 * 60_000),
    main_wave: iso(hw + 250 * 60_000),
    low_water: iso(hw + 370 * 60_000),
    ebb_end: iso(hw + 540 * 60_000),
    range_m: 3.6,
    size: 'big',
    daylight: true,
  };
};

describe('validIsoDate', () => {
  it('accepts real calendar dates and rejects impossible ones', () => {
    expect(validIsoDate('2026-10-18')).toBe('2026-10-18');
    expect(validIsoDate('2028-02-29')).toBe('2028-02-29');
    expect(validIsoDate('2026-99-99')).toBeNull();
    expect(validIsoDate('2026-02-30')).toBeNull();
    expect(validIsoDate('2026-02-29')).toBeNull();
    expect(validIsoDate('not-a-date')).toBeNull();
    expect(validIsoDate(null)).toBeNull();
  });
});

describe('classifyLoraDay', () => {
  const finishedEbb = ebb('2026-06-15', 3); // wave ~07:10Z, ends 12:00Z
  const upcomingEbb = ebb('2026-06-17', 6);
  const overview: LoraOverview = {
    from: '2026-06-15',
    to: '2026-08-14',
    ebbs: [upcomingEbb],
    earlier_today: [finishedEbb],
    min_range: 3.2,
    big_range: 3.5,
    station: 'Oban',
  };
  const now = Date.parse('2026-06-15T15:00:00Z');

  it('tells apart dates outside the forecast, finished today, small tide, and upcoming ebbs', () => {
    expect(classifyLoraDay(overview, '2026-06-14', now)).toEqual({ kind: 'before', from: '2026-06-15', to: '2026-08-14' });
    expect(classifyLoraDay(overview, '2026-09-01', now)).toEqual({ kind: 'after', from: '2026-06-15', to: '2026-08-14' });
    expect(classifyLoraDay(overview, '2026-06-15', now)).toEqual({ kind: 'finished', finished: [finishedEbb] });
    expect(classifyLoraDay(overview, '2026-06-16', now)).toEqual({ kind: 'small' });
    expect(classifyLoraDay(overview, '2026-06-17', now)).toEqual({ kind: 'ebbs', ebbs: [upcomingEbb] });
  });
});
