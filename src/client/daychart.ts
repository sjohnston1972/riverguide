// A small chart with one slot per day, for the Accuracy page: gridlines, dates, whatever marks the
// caller draws, and a readout for the day under the pointer, finger or arrow keys. Redrawn to fit its width.

import { h } from './dom.ts';

const SVG = 'http://www.w3.org/2000/svg';
export function svgEl(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text != null) e.textContent = text;
  return e;
}

/** A round step giving about `want` gridlines over a span. */
export function niceStep(span: number, want = 4): number {
  const raw = span / want;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw * 0.999)!;
}

const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const dayLabel = (day: string) => shortDate.format(new Date(`${day}T12:00:00Z`));

export interface DayChart {
  days: string[];
  /** The values the scale has to take in. */
  min: number;
  max: number;
  /** A gridline's label. */
  tick: (v: number, step: number) => string;
  draw: (svg: SVGElement, x: (i: number) => number, y: (v: number) => number, box: { left: number; right: number; top: number; bottom: number; slot: number }) => void;
  /** What the chart shows, for screen readers. */
  label: string;
  /** What to say about one day. */
  readout: (i: number) => string;
}

const HEIGHT = 220;

export function dayChart(c: DayChart): { el: HTMLElement; destroy: () => void } {
  const plot = h('div', { class: 'daychart-plot', tabindex: '0', role: 'group', 'aria-label': `${c.label} Use the left and right arrow keys to read each day.` });
  const readout = h('p', { class: 'daychart-readout', 'aria-live': 'polite' });
  const el = h('div', { class: 'daychart' }, readout, plot);
  const n = c.days.length;
  let at = n - 1;
  let x = (_i: number) => 0;
  let cursor: SVGElement | null = null;
  let geometry = { left: 0, slot: 1 };

  const select = (i: number) => {
    at = Math.min(n - 1, Math.max(0, i));
    readout.textContent = c.readout(at);
    cursor?.setAttribute('transform', `translate(${x(at)},0)`);
  };

  const render = () => {
    const w = Math.max(240, plot.clientWidth || 600);
    const box = { left: 46, right: w - 8, top: 8, bottom: HEIGHT - 24, slot: 0 };
    box.slot = (box.right - box.left) / n;
    geometry = { left: box.left, slot: box.slot };
    x = (i) => box.left + (i + 0.5) * box.slot;
    const step = niceStep(Math.max(c.max - c.min, 1e-6));
    const lo = Math.floor(c.min / step + 1e-9) * step;
    const hi = Math.max(lo + step, Math.ceil(c.max / step - 1e-9) * step);
    const y = (v: number) => box.bottom - ((v - lo) / (hi - lo)) * (box.bottom - box.top);
    const svg = svgEl('svg', { width: w, height: HEIGHT, viewBox: `0 0 ${w} ${HEIGHT}`, 'aria-hidden': 'true' });
    for (let k = 0; lo + k * step <= hi + step / 2; k++) {
      const v = lo + k * step;
      svg.append(
        svgEl('path', { class: 'daychart-grid', d: `M${box.left},${y(v)}H${box.right}` }),
        svgEl('text', { class: 'daychart-tick', x: box.left - 6, y: y(v) + 4, 'text-anchor': 'end' }, c.tick(v, step)),
      );
    }
    // Dates counted back from the newest, about 80 px apart.
    const every = Math.max(1, Math.ceil(80 / box.slot));
    for (let i = n - 1; i >= 0; i -= every) {
      if (x(i) - 18 < box.left) break;
      svg.append(svgEl('text', { class: 'daychart-tick', x: Math.min(x(i), box.right - 18), y: HEIGHT - 6, 'text-anchor': 'middle' }, dayLabel(c.days[i])));
    }
    cursor = svgEl('path', { class: 'daychart-cursor', d: `M0,${box.top}V${box.bottom}` });
    svg.append(cursor);
    c.draw(svg, x, y, box);
    plot.replaceChildren(svg);
    select(at);
  };

  const point = (e: PointerEvent) => select(Math.floor((e.clientX - plot.getBoundingClientRect().left - geometry.left) / geometry.slot));
  plot.addEventListener('pointermove', point);
  plot.addEventListener('pointerdown', point);
  plot.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (by == null) return;
    e.preventDefault();
    select(at + by);
  });
  let width = -1;
  const ro = new ResizeObserver(() => {
    if (plot.clientWidth === width) return;
    width = plot.clientWidth;
    render();
  });
  ro.observe(plot);
  return { el, destroy: () => ro.disconnect() };
}
