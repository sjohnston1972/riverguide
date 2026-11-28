// Rain and outlook layers for the level graph: hourly rain grouped into bars, each day's total,
// and the outlook curve (a smooth spline from the latest reading through the predicted levels).

import type { LevelPoint, RainSeries } from "../shared/types.ts";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

const UK = "Europe/London";

const ukPartsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: UK,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function ukParts(t: number): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  const out = { year: 0, month: 0, day: 0, hour: 0, minute: 0 };
  for (const p of ukPartsFmt.formatToParts(t)) {
    if (p.type === "year") out.year = Number(p.value);
    else if (p.type === "month") out.month = Number(p.value);
    else if (p.type === "day") out.day = Number(p.value);
    else if (p.type === "hour") out.hour = Number(p.value);
    else if (p.type === "minute") out.minute = Number(p.value);
  }
  return out;
}

/**
 * UTC timestamp (ms) for a Europe/London wall time on the UK calendar day of `t` plus `offsetDays`.
 * Handles 23-hour (spring forward) and 25-hour (fall back) UK days accurately.
 */
export function ukTime(t: number, offsetDays = 0, hour = 0): number {
  const { year, month, day } = ukParts(t);
  const utcGuess = Date.UTC(year, month - 1, day + offsetDays, hour, 0, 0, 0);
  const at = ukParts(utcGuess);
  const asUtc = Date.UTC(at.year, at.month - 1, at.day, at.hour, at.minute, 0, 0);
  const candidate = utcGuess - (asUtc - utcGuess);
  // Re-check once in case utcGuess sat across a DST transition from candidate.
  const check = ukParts(candidate);
  const checkAsUtc = Date.UTC(
    check.year,
    check.month - 1,
    check.day,
    check.hour,
    check.minute,
    0,
    0,
  );
  return candidate - (checkAsUtc - utcGuess);
}

/** UK midnight at or before t (ms). */
export function ukMidnight(t: number): number {
  return ukTime(t, 0, 0);
}

/** Bar width for a history period: hourly over 2 days, 6-hourly over a week, daily beyond. */
export const barSize = (days: number): number =>
  days <= 2 ? HOUR : days <= 7 ? 6 * HOUR : DAY;

/** The rain that fills a bar's height, so drizzle never looks like a downpour. */
export const barScaleFloor = (size: number): number =>
  size <= HOUR ? 2 : size <= 6 * HOUR ? 6 : 15;

export interface RainBar {
  /** Start of the bar (ms) and its width. */
  t: number;
  size: number;
  /** Rain that has fallen, and rain still forecast, in this bar. */
  mm: number;
  forecastMm: number;
}

/** Hourly rain from `from` to `to` (ms) grouped into bars of `size`, aligned to UK calendar days. */
export function rainBars(
  rain: RainSeries,
  from: number,
  to: number,
  size: number,
  now: number,
): RainBar[] {
  const start = Date.parse(rain.start);
  const bars = new Map<number, RainBar>();
  rain.mm.forEach((mm, i) => {
    const t = start + i * HOUR;
    if (t + HOUR <= from || t >= to || !(mm > 0)) return;
    let at: number;
    let width: number;
    if (size <= HOUR) {
      at = t;
      width = size;
    } else if (size >= DAY) {
      at = ukTime(t, 0, 0);
      width = ukTime(t, 1, 0) - at;
    } else {
      // Group into fixed UK clock quarters (e.g. 00-06, 06-12, 12-18, 18-24) so 23- and 25-hour days stay aligned.
      const stepHours = Math.max(1, Math.round(size / HOUR));
      const { hour } = ukParts(t);
      const slotStart = Math.floor(hour / stepHours) * stepHours;
      const slotEnd = slotStart + stepHours;
      at = ukTime(t, 0, slotStart);
      const end = slotEnd >= 24 ? ukTime(t, 1, 0) : ukTime(t, 0, slotEnd);
      width = end - at;
    }
    const bar = bars.get(at) ?? { t: at, size: width, mm: 0, forecastMm: 0 };
    if (t + HOUR > now) bar.forecastMm += mm;
    else bar.mm += mm;
    bars.set(at, bar);
  });
  return [...bars.values()].sort((a, b) => a.t - b.t);
}

export interface DayTotal {
  /** UK midnight that starts the day (ms). */
  start: number;
  mm: number;
  forecastMm: number;
}

/** Rain per UK day from `from` to `to`, split into fallen and forecast. */
export function dayTotals(
  rain: RainSeries,
  from: number,
  to: number,
  now: number,
): DayTotal[] {
  return rainBars(rain, from, to, DAY, now).map((b) => ({
    start: b.t,
    mm: b.mm,
    forecastMm: b.forecastMm,
  }));
}

/** Rain in the whole hours from `from` to `to` (ms). */
export function rainBetween(
  rain: RainSeries,
  from: number,
  to: number,
): number {
  const start = Date.parse(rain.start);
  return rain.mm.reduce(
    (sum, mm, i) =>
      start + i * HOUR >= from && start + (i + 1) * HOUR <= to ? sum + mm : sum,
    0,
  );
}

/** The river's rate of change over its last few hours, in metres per hour. */
export function recentSlope(points: LevelPoint[], hours = 3): number {
  if (points.length < 2) return 0;
  const last = points[points.length - 1];
  const tLast = Date.parse(last.t);
  let first = points[points.length - 2];
  for (
    let i = points.length - 2;
    i >= 0 && Date.parse(points[i].t) >= tLast - hours * HOUR;
    i--
  )
    first = points[i];
  const dt = (tLast - Date.parse(first.t)) / HOUR;
  return dt > 0 ? (last.v - first.v) / dt : 0;
}

/** Solve a C2 cubic spline's second derivatives M (clamped start via rhs[0], natural end M[n-1] = 0). */
function solveSplineM(hs: number[], r: number[]): number[] {
  const n = hs.length + 1;
  const a = new Array<number>(n).fill(0);
  const b = new Array<number>(n).fill(1);
  const c = new Array<number>(n).fill(0);
  const rhs = r.slice();
  b[0] = 2 * hs[0];
  c[0] = hs[0];
  for (let i = 1; i < n - 1; i++) {
    a[i] = hs[i - 1];
    b[i] = 2 * (hs[i - 1] + hs[i]);
    c[i] = hs[i];
  }
  for (let i = 1; i < n; i++) {
    const w = a[i] / b[i - 1];
    b[i] -= w * c[i - 1];
    rhs[i] -= w * rhs[i - 1];
  }
  const M = new Array<number>(n).fill(0);
  M[n - 1] = rhs[n - 1] / b[n - 1];
  for (let i = n - 2; i >= 0; i--) M[i] = (rhs[i] - c[i] * M[i + 1]) / b[i];
  return M;
}

/**
 * Points along a cubic spline through `knots` ([ms, m]) that is smooth in both slope and curvature
 * (C2). It leaves the first knot near `slope` (m per hour), limited so a fast current rise or fall
 * cannot swing far outside the levels being joined, and runs straight out of the last knot.
 */
export function outlookCurve(
  knots: Array<[number, number]>,
  slope: number,
  steps = 48,
): Array<[number, number]> {
  const valid: Array<[number, number]> = [];
  for (const k of knots) {
    if (!Number.isFinite(k[0]) || !Number.isFinite(k[1])) continue;
    if (valid.length === 0 || k[0] > valid[valid.length - 1][0]) valid.push(k);
  }
  const n = valid.length;
  if (n < 2) return [];
  const nSteps = Math.max(1, Math.round(steps));
  const x = valid.map(([t]) => t / HOUR);
  const y = valid.map(([, v]) => v);
  const hs = x.slice(1).map((xi, i) => xi - x[i]);
  const d = hs.map((hi, i) => (y[i + 1] - y[i]) / hi);

  // Because the spline is linear in the entry slope (v(x; s) = v0(x) + s * phi(x)), solve the
  // zero-slope curve and the unit-slope response once, then clamp `slope` to the widest range
  // that keeps every segment within its knot envelope plus a small allowance.
  const r0 = new Array<number>(n).fill(0);
  r0[0] = 6 * d[0];
  for (let i = 1; i < n - 1; i++) r0[i] = 6 * (d[i] - d[i - 1]);
  const M0 = solveSplineM(hs, r0);

  const targetSlope = Number.isFinite(slope) ? slope : 0;
  let M = M0;
  if (targetSlope !== 0) {
    const r1 = new Array<number>(n).fill(0);
    r1[0] = -6;
    const M1 = solveSplineM(hs, r1);
    const checkSteps = Math.max(nSteps, 24);
    let sLo = -Infinity;
    let sHi = Infinity;
    for (let i = 0; i < n - 1; i++) {
      const hi = hs[i];
      const segLo = Math.min(y[i], y[i + 1]);
      const segHi = Math.max(y[i], y[i + 1]);
      const allow = Math.min(0.05, Math.max(0.02, (segHi - segLo) * 0.1));
      const bandLo = segLo - allow;
      const bandHi = segHi + allow;
      for (let k = 1; k < checkSteps; k++) {
        const xi = x[i] + (k / checkSteps) * hi;
        const A = x[i + 1] - xi;
        const B = xi - x[i];
        const v0 =
          (M0[i] * A ** 3 + M0[i + 1] * B ** 3) / (6 * hi) +
          (y[i] / hi - (M0[i] * hi) / 6) * A +
          (y[i + 1] / hi - (M0[i + 1] * hi) / 6) * B;
        const phi =
          (M1[i] * A ** 3 + M1[i + 1] * B ** 3) / (6 * hi) -
          ((M1[i] * hi) / 6) * A -
          ((M1[i + 1] * hi) / 6) * B;
        const lo = Math.min(bandLo, v0);
        const hiBound = Math.max(bandHi, v0);
        if (phi > 1e-12) {
          sLo = Math.max(sLo, (lo - v0) / phi);
          sHi = Math.min(sHi, (hiBound - v0) / phi);
        } else if (phi < -1e-12) {
          sLo = Math.max(sLo, (hiBound - v0) / phi);
          sHi = Math.min(sHi, (lo - v0) / phi);
        }
      }
    }
    const clamped = Math.max(sLo, Math.min(sHi, targetSlope));
    M = M0.map((m, i) => m + clamped * M1[i]);
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < n - 1; i++) {
    const hi = hs[i];
    for (let k = i === 0 ? 0 : 1; k <= nSteps; k++) {
      const xi = x[i] + (k / nSteps) * hi;
      const A = x[i + 1] - xi;
      const B = xi - x[i];
      const v =
        (M[i] * A ** 3 + M[i + 1] * B ** 3) / (6 * hi) +
        (y[i] / hi - (M[i] * hi) / 6) * A +
        (y[i + 1] / hi - (M[i + 1] * hi) / 6) * B;
      out.push([xi * HOUR, v]);
    }
  }
  return out;
}
