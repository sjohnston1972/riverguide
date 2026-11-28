// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GaugeOutlook, LevelPoint, RainSeries } from '../src/shared/types.ts';

// uPlot needs a real canvas: stand in for it, keeping the options the graph builds.
const m = vi.hoisted(() => ({ options: [] as any[] }));
vi.mock('uplot', () => ({
  default: class {
    root = document.createElement('div');
    width = 300;
    height = 220;
    constructor(options: unknown, _data: unknown, el: HTMLElement) {
      m.options.push(options);
      el.append(this.root);
    }
    setSize(): void {}
    destroy(): void {
      this.root.remove();
    }
  },
}));
vi.mock('uplot/dist/uPlot.min.css', () => ({}));

import type uPlot from 'uplot';
import { levelGraph, timeFmt, unzoomCursor, xValues } from '../src/client/graph.ts';

const now = Date.parse('2026-11-28T12:00:00Z');
const points: LevelPoint[] = Array.from({ length: 49 }, (_, i) => ({ t: new Date(now - (48 - i) * 3_600_000).toISOString(), v: 0.6 + i * 0.002 }));
const outlook: GaugeOutlook = { basis: 'model', direction: 'rise', tomorrow: { level: 1, lo: 0.9, hi: 1.2 }, day_after: { level: 0.9, lo: 0.7, hi: 1.1 }, rain_today_mm: 4, rain_tomorrow_mm: 9, at: new Date(now).toISOString() };
const rain: RainSeries = { station_no: 'G1', period: 'P2D', start: new Date(now - 48 * 3_600_000).toISOString(), mm: Array.from({ length: 120 }, () => 0.5) };

/** Where the x axis ends for readings that stop at `now`, in ms. */
const xEnd = () => m.options.at(-1).scales.x.range(null, (now - 48 * 3_600_000) / 1000, now / 1000)[1] * 1000;
const yTop = () => m.options.at(-1).scales.y.range(null, 0.6, 0.7)[1];

describe('levelGraph', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now });
    m.options.length = 0;
  });
  afterEach(() => vi.useRealTimers());

  it('draws the outlook when the rain series failed to load', () => {
    const el = document.createElement('div');
    const g = levelGraph(el, points, { rain: null, outlook, days: 2 });
    // The graph runs on past now to make room for the next two days, and fits the outlook's range.
    expect(xEnd()).toBeGreaterThan(now + 48 * 3_600_000);
    expect(yTop()).toBeGreaterThan(1.2);
    // The key names the outlook, and no rain that isn't there (the short wording: the test page has no width).
    expect(el.querySelector('.graph-key')?.textContent).toBe('Outlook');
    g.destroy();
  });

  it('ends at the latest reading with neither rain nor an outlook', () => {
    const el = document.createElement('div');
    const g = levelGraph(el, points, { rain: null, outlook: null, days: 2 });
    expect(xEnd()).toBe(now);
    expect(el.querySelector('.graph-key')).toBeNull();
    g.destroy();
  });

  it('still shows rain and the outlook together', () => {
    const el = document.createElement('div');
    const g = levelGraph(el, points, { rain, outlook, days: 2 });
    expect(xEnd()).toBeGreaterThan(now + 48 * 3_600_000);
    expect(el.querySelector('.graph-key')?.textContent).toBe('RainForecast rainOutlook');
    g.destroy();
  });
});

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

describe('graph cursor under CSS zoom', () => {
  // A plot 600 px wide drawn at zoom 0.7: 420 px on screen, starting 100 px from the left.
  const plotAt = (scale: number, event?: Partial<MouseEvent>) =>
    ({
      over: { offsetWidth: 600, getBoundingClientRect: () => ({ left: 100, top: 50, width: 600 * scale, height: 200 * scale }) },
      cursor: { event },
    }) as unknown as uPlot;

  it('puts the cursor under the pointer when the page is zoomed out', () => {
    // The pointer halfway across: 310 px on screen, 210 px into the plot on screen.
    const u = plotAt(0.7, { clientX: 310, clientY: 120 });
    expect(unzoomCursor(u, 210, 70)).toEqual([300, 100]);
  });

  it('gives the same answer when uPlot re-applies it to a position it already has', () => {
    const u = plotAt(0.7, { clientX: 310, clientY: 120 });
    const [l, t] = unzoomCursor(u, 210, 70);
    expect(unzoomCursor(u, l, t)).toEqual([300, 100]);
  });

  it('leaves the cursor alone without zoom, and when the pointer has left the plot', () => {
    expect(unzoomCursor(plotAt(1, { clientX: 310, clientY: 120 }), 210, 70)).toEqual([210, 70]);
    expect(unzoomCursor(plotAt(0.7, { clientX: 0, clientY: 0 }), -10, -10)).toEqual([-10, -10]);
  });
});
