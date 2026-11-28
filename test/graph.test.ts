// @vitest-environment happy-dom
import type uPlot from 'uplot';
import { describe, expect, it } from 'vitest';
import { timeFmt, xValues } from '../src/client/graph.ts';

describe('graph time formatting', () => {
  it('formats x-axis ticks and tooltips in Europe/London regardless of device time zone', () => {
    const fakePlot = { scales: { x: { min: 0, max: 2 * 86400 } } } as unknown as uPlot;
    // 2026-10-08T23:00Z is midnight BST (Fri 9 Oct); 05:00Z is 06:00 BST.
    const labels = xValues(2)(fakePlot, [
      Date.parse('2026-10-08T23:00:00Z') / 1000,
      Date.parse('2026-10-09T05:00:00Z') / 1000,
    ]);
    expect(labels).toEqual(['Fri', '06:00']);
    const tooltip = timeFmt.format(new Date('2026-10-08T23:00:00Z'));
    expect(tooltip).toContain('Fri');
    expect(tooltip).toContain('00:00');
  });

  it('uses UK calendar date for long periods across BST midnight', () => {
    const fakePlot = { scales: { x: { min: 0, max: 14 * 86400 } } } as unknown as uPlot;
    const labels = xValues(14)(fakePlot, [Date.parse('2026-10-08T23:00:00Z') / 1000]);
    expect(labels).toEqual(['9 Oct']);
  });
});
