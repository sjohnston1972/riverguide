// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Gauge, PaddlerLevels, SectionGaugeLink } from '../src/shared/types.ts';
import { linkStatus, sectionStatus, typicalStatus } from '../src/shared/status.ts';
import { gaugeBoard } from '../src/client/gaugeboard.ts';

const gauge = (over: Partial<Gauge> = {}): Gauge =>
  ({ station_no: '1', name: 'Test', level: 0.8, level_at: '2026-10-08T12:00:00Z', stale: false, trend: 'steady', typical_low: 0.2, typical_high: 1.8, outlook: null, ...over }) as Gauge;

const link = (over: Partial<SectionGaugeLink> = {}): SectionGaugeLink =>
  ({ station_no: '1', relation: 'on-section', min_level: 0.5, max_level: 1.5, basis: 'duration', confidence: 'medium', levels: null, step: null, step_tomorrow: null, gauge: gauge(), ...over }) as SectionGaugeLink;

const LEVELS: PaddlerLevels = { scrape: 0.78, low: 0.9, medium: 1.0, high: 1.3, very_high: 1.6, huge: 2.0 };

describe('gaugeBoard (#110)', () => {
  it('draws the band in force and thin step marks for manual and community bands with a ladder', () => {
    // At 0.85 m (above scrape 0.78 m, below manual min 0.95 m), status is Low and the board puts Now in Low.
    const manual = link({ basis: 'manual', min_level: 0.95, max_level: 2.0, levels: LEVELS, gauge: gauge({ level: 0.85 }) });
    expect(linkStatus(0.85, false, manual.min_level, manual.max_level, manual.levels)).toBe('low');
    const el = gaugeBoard(manual)!;
    expect([...el.querySelectorAll('.gb-band .gb-name')].map((n) => n.textContent)).toEqual(['Low', 'Runnable', 'Too high']);
    expect([...el.querySelectorAll('.gb-band .gb-range')].map((n) => n.textContent)).toEqual(['under 0.95 m', '0.95–1.60 m', 'from 1.60 m']);
    expect([...el.querySelectorAll('.gb-step-mark .gb-step-name')].map((n) => n.textContent)).toEqual(['Scrape', 'Low', 'Medium', 'High', 'Very high', 'Huge']);
    expect(el.getAttribute('aria-label')).toContain('Current level 0.85 m. Low (under 0.95 m).');
    // Now pill sits inside the bottom third (Low band).
    expect(Number(el.querySelector<HTMLElement>('.gb-pill')!.dataset.at)).toBeLessThan(100 / 3);

    // At 1.60 m (exactly on Very high, which caps runnableMax), status is High and the board says Too high.
    expect(linkStatus(1.6, false, manual.min_level, manual.max_level, manual.levels)).toBe('high');
    const atVeryHigh = gaugeBoard(link({ basis: 'manual', min_level: 0.95, max_level: 2.0, levels: LEVELS, gauge: gauge({ level: 1.6 }) }))!;
    expect(atVeryHigh.getAttribute('aria-label')).toContain('Current level 1.60 m. Too high (from 1.60 m).');

    // Community band with max_level (1.20 m) below Very high (1.60 m): at 1.20 m it is still Runnable.
    const comm = link({ basis: 'community', min_level: 0.9, max_level: 1.2, levels: LEVELS, gauge: gauge({ level: 1.2 }) });
    expect(linkStatus(1.2, false, comm.min_level, comm.max_level, comm.levels)).toBe('runnable');
    const commEl = gaugeBoard(comm)!;
    expect([...commEl.querySelectorAll('.gb-band .gb-range')].map((n) => n.textContent)).toEqual(['under 0.90 m', '0.90–1.20 m', 'above 1.20 m']);
    expect(commEl.querySelectorAll('.gb-step-mark')).toHaveLength(6);
    expect(commEl.getAttribute('aria-label')).toContain('Current level 1.20 m. Runnable (0.90–1.20 m).');
  });

  it('keeps the paddler ladder unchanged when basis is paddler', () => {
    const el = gaugeBoard(link({ basis: 'paddler', min_level: 0.78, max_level: 2.0, levels: LEVELS, gauge: gauge({ level: 1.0 }) }))!;
    expect([...el.querySelectorAll('.gb-band .gb-name')].map((n) => n.textContent)).toEqual(['Empty', 'Scrape', 'Low', 'Medium', 'High', 'Very high', 'Huge']);
    expect(el.querySelectorAll('.gb-step-mark')).toHaveLength(0);
    expect(el.getAttribute('aria-label')).toContain('Current level 1.00 m. Medium (1.00–1.30 m).');
  });

  it('agrees with sectionStatus at the maximum when there is no ladder', () => {
    expect(sectionStatus(1.5, false, 0.5, 1.5)).toBe('runnable');
    const atMax = gaugeBoard(link({ min_level: 0.5, max_level: 1.5, levels: null, gauge: gauge({ level: 1.5 }) }))!;
    expect(atMax.getAttribute('aria-label')).toContain('Current level 1.50 m. Runnable (0.50–1.50 m).');
    expect([...atMax.querySelectorAll('.gb-band .gb-range')].map((n) => n.textContent)).toEqual(['under 0.50 m', '0.50–1.50 m', 'above 1.50 m']);

    expect(sectionStatus(1.51, false, 0.5, 1.5)).toBe('high');
    const overMax = gaugeBoard(link({ min_level: 0.5, max_level: 1.5, levels: null, gauge: gauge({ level: 1.51 }) }))!;
    expect(overMax.getAttribute('aria-label')).toContain('Current level 1.51 m. Too high (above 1.50 m).');
  });

  it('agrees with typicalStatus at the top of the typical range when there is no band', () => {
    expect(typicalStatus(1.8, 0.2, 1.8)).toBe('typical');
    const atTop = gaugeBoard(link({ min_level: null, max_level: null, levels: null, gauge: gauge({ level: 1.8, typical_low: 0.2, typical_high: 1.8 }) }))!;
    expect(atTop.getAttribute('aria-label')).toContain('Current level 1.80 m. Typical range (0.20–1.80 m).');
    expect([...atTop.querySelectorAll('.gb-band .gb-range')].map((n) => n.textContent)).toEqual(['under 0.20 m', '0.20–1.80 m', 'above 1.80 m']);

    expect(typicalStatus(1.81, 0.2, 1.8)).toBe('above');
    const aboveTop = gaugeBoard(link({ min_level: null, max_level: null, levels: null, gauge: gauge({ level: 1.81, typical_low: 0.2, typical_high: 1.8 }) }))!;
    expect(aboveTop.getAttribute('aria-label')).toContain('Current level 1.81 m. Above typical (above 1.80 m).');
  });
});
