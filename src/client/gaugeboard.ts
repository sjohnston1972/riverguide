// Gauge board for phones: the paddling scale as a column of equal-height bands, each step's name
// and range written inside its band, so every label sits on its band on any screen. Pills for now
// and the outlook's next two days ("Sat", "Sun") point in from the left at each level, placed in proportion between its band's limits.
// Not to scale in metres: each band carries its own numbers.

import type { PaddlerStep, SectionGaugeLink } from '../shared/types.ts';
import { runnableMax } from '../shared/status.ts';
import { h } from './dom.ts';
import { formatLevel, STEP_LABEL, weekdayAfter } from './labels.ts';

interface Band {
  cls: string;
  name: string;
  range: string;
  /** Limits used to place a level inside the band (the open ends use the scale's padded edges). */
  from: number;
  to: number;
  /** True when a level exactly on `to` still belongs to this band (e.g. max_level or typical_high). */
  includeTop: boolean;
  now: boolean;
}

const LADDER: Exclude<PaddlerStep, 'empty'>[] = ['scrape', 'low', 'medium', 'high', 'very_high', 'huge'];

/** "0.38–0.40 m": short enough to fit inside a band. */
const between = (a: number, b: number) => `${a.toFixed(2)}–${formatLevel(b)}`;

/**
 * The board for one linked gauge, or null when there is nothing to draw it against.
 * `onRemove` is given the board's clean-up, to run when the board is taken off the page.
 */
export function gaugeBoard(link: SectionGaugeLink, onRemove?: (cleanup: () => void) => void): HTMLElement | null {
  const g = link.gauge;
  const level = g.stale ? null : g.level;
  // The outlook's predicted peaks: tomorrow, then the day after, each labelled by weekday.
  const o = g.outlook;
  const ahead = level != null && o
    ? [o.tomorrow && { r: o.tomorrow, day: weekdayAfter(o.tomorrow_date ?? o.at, o.tomorrow_date ? 0 : 1) }, o.day_after && { r: o.day_after, day: weekdayAfter(o.day_after_date ?? o.at, o.day_after_date ? 0 : 2) }].filter((d) => !!d)
    : [];
  const { min_level: min, max_level: max } = link;
  const tLow = g.typical_low;
  const tHigh = g.typical_high;
  const pl = link.levels;
  const useLadder = link.basis === 'paddler' && pl != null;
  const showStepMarks = (link.basis === 'manual' || link.basis === 'community') && pl != null;
  const top = runnableMax(min, max, pl);
  // Matches linkStatus: when the runnable top is where Very high starts, a level on it is already too high.
  const topIsExclusive = top != null && pl != null && top === pl.very_high;
  const hasBand = useLadder || min != null || top != null;
  if (!hasBand && (tLow == null || tHigh == null)) return null;

  // Open-ended bands (the bottom and top ones) run to the readings' padded extremes.
  const values = [level, min, max, top, tLow, tHigh, ...ahead.map((d) => d.r.level), ...(pl ? Object.values(pl) : [])].filter((v): v is number => v != null && Number.isFinite(v));
  const span = Math.max(...values) - Math.min(...values);
  const lo = Math.min(...values) - Math.max(span * 0.1, 0.1);
  const hi = Math.max(...values) + Math.max(span * 0.1, 0.1);

  const bands: Band[] = [];
  const add = (cls: string, name: string, range: string, from: number, to: number, includeTop = false) =>
    bands.push({ cls, name, range, from, to, includeTop, now: false });
  if (useLadder) {
    add('s-empty', STEP_LABEL.empty, `under ${formatLevel(pl.scrape)}`, Math.min(lo, pl.scrape), pl.scrape);
    LADDER.forEach((s, i) => {
      const from = pl[s];
      const next = LADDER[i + 1];
      const to = next ? pl[next] : Math.max(hi, from);
      add(`s-${s}`, STEP_LABEL[s], next ? between(from, to) : `from ${formatLevel(from)}`, from, to, !next);
    });
  } else if (min != null || top != null) {
    if (min != null) add('gb-low', 'Low', `under ${formatLevel(min)}`, Math.min(lo, min), min);
    const runTo = top ?? Math.max(hi, min!);
    const runRange =
      min != null && top != null
        ? between(min, top)
        : min != null
          ? `from ${formatLevel(min)}`
          : `${topIsExclusive ? 'under' : 'up to'} ${formatLevel(top!)}`;
    add('gb-run', 'Runnable', runRange, min ?? Math.min(lo, top!), runTo, top == null || !topIsExclusive);
    if (top != null) add('gb-high', 'Too high', `${topIsExclusive ? 'from' : 'above'} ${formatLevel(top)}`, top, Math.max(hi, top), true);
  } else {
    // No paddling band: where the level sits against the gauge's typical range.
    add('gb-below', 'Below typical', `under ${formatLevel(tLow!)}`, Math.min(lo, tLow!), tLow!);
    add('gb-typical', 'Typical range', between(tLow!, tHigh!), tLow!, tHigh!, true);
    add('gb-above', 'Above typical', `above ${formatLevel(tHigh!)}`, tHigh!, Math.max(hi, tHigh!), true);
  }

  /** Whether `v` falls in band `i`, honouring inclusive upper bounds so boundaries match status rules. */
  const inBand = (v: number, i: number) => {
    const b = bands[i];
    const lowOk = i === 0 || (bands[i - 1].includeTop ? v > b.from : v >= b.from);
    const highOk = i === bands.length - 1 || (b.includeTop ? v <= b.to : v < b.to);
    return lowOk && highOk;
  };
  if (level != null) {
    const curIdx = bands.findIndex((_, i) => inBand(level, i));
    if (curIdx >= 0) bands[curIdx].now = true;
  }

  /** A level's position, % from the bottom: its band's slot plus how far it is through the band. */
  const pos = (v: number) => {
    const n = bands.length;
    let i = bands.findIndex((_, j) => inBand(v, j));
    if (i < 0) i = v < bands[0].from ? 0 : n - 1;
    const b = bands[i];
    const f = Math.min(1, Math.max(0, (v - b.from) / (b.to - b.from || 1)));
    return ((i + f) / n) * 100;
  };

  const stepMarks = showStepMarks
    ? LADDER.map((s) => {
        const at = pos(pl[s]);
        return h('div', { class: 'gb-step-mark', style: `bottom:${at.toFixed(2)}%`, 'data-at': String(at) }, h('span', { class: 'gb-step-name' }, STEP_LABEL[s]));
      })
    : [];

  const column = h(
    'div',
    { class: `gb-bands${stepMarks.length ? ' has-step-marks' : ''}` },
    bands.map((b) =>
      h(
        'div',
        { class: `gb-band ${b.cls}` },
        h('span', { class: 'gb-text' }, h('span', { class: 'gb-name' }, b.name), h('span', { class: 'gb-range' }, b.range)),
      ),
    ),
    stepMarks,
  );
  const pills = h(
    'div',
    { class: 'gb-pills' },
    level != null ? h('span', { class: 'gb-pill', 'data-at': String(pos(level)) }, `Now ${formatLevel(level)}`) : null,
    ahead.map((d) => h('span', { class: 'gb-pill gb-pill-next', 'data-at': String(pos(d.r.level)) }, `${d.day} ${formatLevel(d.r.level)}`)),
  );

  const parts: string[] = [level != null ? `Current level ${formatLevel(level)}.` : 'No current reading.'];
  const cur = bands.find((b) => b.now);
  if (cur) parts.push(`${cur.name} (${cur.range}).`);
  for (const d of ahead) parts.push(`${d.day} about ${formatLevel(d.r.level)}, likely ${formatLevel(d.r.lo)} to ${formatLevel(d.r.hi)}.`);
  for (const b of [...bands].reverse()) parts.push(`${b.name}: ${b.range}.`);
  if (showStepMarks) parts.push(`Paddler steps: ${LADDER.map((s) => `${STEP_LABEL[s]} ${formatLevel(pl[s])}`).join(', ')}.`);
  if (!hasBand) parts.push('No paddling band for this gauge yet.');

  const el = h(
    'figure',
    { class: 'gauge-board', role: 'img', 'aria-label': parts.join(' ') },
    h('div', { class: 'gb-body', 'aria-hidden': 'true' }, pills, column),
    !hasBand ? h('figcaption', { class: 'gb-key', 'aria-hidden': 'true' }, 'No paddling band yet') : null,
  );

  // Pills at their levels, in order (Now first, so it stays on its level): each later pill moves
  // clear of the ones already placed, towards its own level, or the other way when it hits an end.
  const place = () => {
    const H = pills.clientHeight;
    if (!H) return;
    const placed: number[] = [];
    for (const p of [...pills.children] as HTMLElement[]) {
      const half = p.offsetHeight / 2;
      const space = p.offsetHeight + 4;
      const clamp = (y: number) => Math.min(H - half, Math.max(half, y));
      let y = clamp(H - (Number(p.dataset.at) / 100) * H);
      for (let tries = 0; tries < placed.length * 2; tries++) {
        const q = placed.find((qy) => Math.abs(y - qy) < space - 0.5);
        if (q == null) break;
        const up = clamp(q - space);
        const down = clamp(q + space);
        const fits = (v: number) => Math.abs(v - q) >= space - 0.5;
        y = y <= q ? (fits(up) ? up : down) : fits(down) ? down : up;
      }
      placed.push(y);
      p.style.top = `${y}px`;
    }
    if (stepMarks.length) {
      const cH = column.clientHeight;
      if (!cH) return;
      const ys = stepMarks.map((m) => cH - (Number(m.dataset.at) / 100) * cH);
      const hs = stepMarks.map((m) => (m.firstElementChild as HTMLElement).offsetHeight || 14);
      const posY = ys.map((y, i) => Math.min(cH - hs[i] / 2, Math.max(hs[i] / 2, y)));
      // Keep step names in ascending order (bottom to top) without overlapping.
      for (let i = 1; i < posY.length; i++) {
        const minGap = (hs[i - 1] + hs[i]) / 2 + 2;
        if (posY[i] > posY[i - 1] - minGap) posY[i] = posY[i - 1] - minGap;
      }
      for (let i = posY.length - 1; i >= 0; i--) {
        const topLimit = hs[i] / 2;
        if (posY[i] < topLimit) posY[i] = topLimit;
        if (i < posY.length - 1) {
          const minGap = (hs[i] + hs[i + 1]) / 2 + 2;
          if (posY[i] < posY[i + 1] + minGap) posY[i] = posY[i + 1] + minGap;
        }
      }
      stepMarks.forEach((m, i) => {
        (m.firstElementChild as HTMLElement).style.top = `${(posY[i] - ys[i]).toFixed(1)}px`;
      });
    }
  };
  if ('ResizeObserver' in window) {
    const ro = new ResizeObserver(place);
    ro.observe(pills);
    onRemove?.(() => ro.disconnect());
  }
  requestAnimationFrame(place);
  void document.fonts?.ready.then(() => requestAnimationFrame(place));
  return el;
}
