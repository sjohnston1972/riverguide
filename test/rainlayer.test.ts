import { describe, expect, it } from "vitest";
import {
  barSize,
  DAY,
  dayTotals,
  HOUR,
  outlookCurve,
  rainBars,
  rainBetween,
  recentSlope,
  ukMidnight,
  ukTime,
} from "../src/client/rainlayer.ts";
import type { RainSeries } from "../src/shared/types.ts";

// 9 October 2026 is BST: UK midnight is 23:00 UTC the evening before.
const series = (start: string, mm: number[]): RainSeries => ({
  station_no: "1",
  period: "P2D",
  start,
  mm,
});

describe("ukMidnight", () => {
  it("finds the UK day start in summer time and winter time", () => {
    expect(
      new Date(ukMidnight(Date.parse("2026-10-09T08:15:00Z"))).toISOString(),
    ).toBe("2026-10-08T23:00:00.000Z");
    expect(
      new Date(ukMidnight(Date.parse("2026-12-09T08:15:00Z"))).toISOString(),
    ).toBe("2026-12-09T00:00:00.000Z");
  });

  it("handles both UK clock-change days (23-hour spring forward and 25-hour fall back)", () => {
    // 29 Mar 2026: clocks spring forward at 01:00Z (GMT -> BST). Day is 00:00Z..23:00Z (23 h).
    const springNoon = Date.parse("2026-03-29T11:00:00Z");
    expect(new Date(ukMidnight(springNoon)).toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(new Date(ukTime(springNoon, 1, 0)).toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(ukTime(springNoon, 1, 0) - ukMidnight(springNoon)).toBe(23 * HOUR);
    expect(new Date(ukTime(springNoon, 1, 12)).toISOString()).toBe("2026-03-30T11:00:00.000Z");

    // 25 Oct 2026: clocks fall back at 01:00Z (BST -> GMT). Day is 24 Oct 23:00Z..26 Oct 00:00Z (25 h).
    const autumnNoon = Date.parse("2026-10-25T12:00:00Z");
    expect(new Date(ukMidnight(autumnNoon)).toISOString()).toBe("2026-10-24T23:00:00.000Z");
    expect(new Date(ukTime(autumnNoon, 1, 0)).toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(ukTime(autumnNoon, 1, 0) - ukMidnight(autumnNoon)).toBe(25 * HOUR);
    expect(new Date(ukTime(autumnNoon, 1, 12)).toISOString()).toBe("2026-10-26T12:00:00.000Z");
  });
});

describe("clock-change rain grouping", () => {
  it("groups all 23 hours of spring-forward day and all 25 hours of fall-back day into one day total", () => {
    const springStart = "2026-03-29T00:00:00Z";
    const springRain = series(springStart, new Array(23).fill(1));
    const springFrom = Date.parse(springStart);
    const springTo = springFrom + 23 * HOUR;
    expect(dayTotals(springRain, springFrom, springTo, springTo)).toEqual([
      { start: springFrom, mm: 23, forecastMm: 0 },
    ]);
    const spring6h = rainBars(springRain, springFrom, springTo, 6 * HOUR, springTo);
    expect(spring6h.map((b) => [new Date(b.t).toISOString(), b.size / HOUR, b.mm])).toEqual([
      ["2026-03-29T00:00:00.000Z", 5, 5],
      ["2026-03-29T05:00:00.000Z", 6, 6],
      ["2026-03-29T11:00:00.000Z", 6, 6],
      ["2026-03-29T17:00:00.000Z", 6, 6],
    ]);

    const autumnStart = "2026-10-24T23:00:00Z";
    const autumnRain = series(autumnStart, new Array(25).fill(1));
    const autumnFrom = Date.parse(autumnStart);
    const autumnTo = autumnFrom + 25 * HOUR;
    expect(dayTotals(autumnRain, autumnFrom, autumnTo, autumnTo)).toEqual([
      { start: autumnFrom, mm: 25, forecastMm: 0 },
    ]);
    const autumn6h = rainBars(autumnRain, autumnFrom, autumnTo, 6 * HOUR, autumnTo);
    expect(autumn6h.map((b) => [new Date(b.t).toISOString(), b.size / HOUR, b.mm])).toEqual([
      ["2026-10-24T23:00:00.000Z", 7, 7],
      ["2026-10-25T06:00:00.000Z", 6, 6],
      ["2026-10-25T12:00:00.000Z", 6, 6],
      ["2026-10-25T18:00:00.000Z", 6, 6],
    ]);
  });
});

describe("rainBars", () => {
  const rain = series("2026-10-08T23:00:00Z", [1, 2, 0, 0, 0, 0, 3, 0.5]);
  const now = Date.parse("2026-10-09T06:30:00Z");

  it("keeps hourly bars and splits off rain still to come", () => {
    const bars = rainBars(
      rain,
      Date.parse(rain.start),
      Date.parse(rain.start) + DAY,
      HOUR,
      now,
    );
    expect(bars.map((b) => [b.mm, b.forecastMm])).toEqual([
      [1, 0],
      [2, 0],
      [3, 0],
      [0, 0.5],
    ]);
  });

  it("groups into 6-hour bars from UK midnight", () => {
    const bars = rainBars(
      rain,
      Date.parse(rain.start),
      Date.parse(rain.start) + DAY,
      barSize(7),
      now,
    );
    expect(bars).toHaveLength(2);
    expect(bars[0]).toMatchObject({
      t: Date.parse("2026-10-08T23:00:00Z"),
      mm: 3,
      forecastMm: 0,
    });
    expect(bars[1]).toMatchObject({
      t: Date.parse("2026-10-09T05:00:00Z"),
      mm: 3,
      forecastMm: 0.5,
    });
  });

  it("totals by UK day and sums whole hours in a window", () => {
    expect(
      dayTotals(
        rain,
        Date.parse(rain.start),
        Date.parse(rain.start) + DAY,
        now,
      ),
    ).toEqual([
      { start: Date.parse("2026-10-08T23:00:00Z"), mm: 6, forecastMm: 0.5 },
    ]);
    expect(rainBetween(rain, Date.parse(rain.start), now)).toBe(6);
  });
});

describe("recentSlope", () => {
  it("is the change per hour over the last three hours", () => {
    const pts = [0, 1, 2, 3, 4].map((h) => ({
      t: new Date(Date.parse("2026-10-09T00:00:00Z") + h * HOUR).toISOString(),
      v: 0.7 + h * 0.01,
    }));
    expect(recentSlope(pts)).toBeCloseTo(0.01, 6);
    expect(recentSlope(pts.slice(0, 1))).toBe(0);
  });
});

describe("outlookCurve", () => {
  const t0 = Date.parse("2026-10-09T08:00:00Z");
  const knots: Array<[number, number]> = [
    [t0, 0.76],
    [t0 + 28 * HOUR, 0.77],
    [t0 + 52 * HOUR, 0.74],
  ];

  it("passes through every knot", () => {
    const c = outlookCurve(knots, 0.003, 24);
    for (const [t, v] of knots) {
      const p = c.find(([ct]) => Math.abs(ct - t) < 1);
      expect(p?.[1]).toBeCloseTo(v, 9);
    }
  });

  it("leaves the latest reading at the river’s current rate and has no kink at the middle knot", () => {
    const c = outlookCurve(knots, 0.003, 2400);
    const slope = (i: number) =>
      (c[i + 1][1] - c[i][1]) / ((c[i + 1][0] - c[i][0]) / HOUR);
    expect(slope(0)).toBeCloseTo(0.003, 4);
    const mid = c.findIndex(([t]) => Math.abs(t - knots[1][0]) < 1);
    expect(slope(mid - 1)).toBeCloseTo(slope(mid), 5);
    // Curvature matches either side of the knot too (C2).
    const bend = (i: number) =>
      (slope(i + 1) - slope(i)) / ((c[i + 1][0] - c[i][0]) / HOUR);
    expect(bend(mid - 2) / bend(mid)).toBeCloseTo(1, 1);
  });

  it("caps a fast rising or falling entry slope so the curve stays near the levels it joins", () => {
    // Issue #71 evidence: 0.60 m rising at +0.10 m/h toward 0.50 m 30 hours on used to peak at 1.155 m.
    const rising = outlookCurve(
      [
        [t0, 0.6],
        [t0 + 30 * HOUR, 0.5],
      ],
      0.1,
      48,
    );
    expect(Math.max(...rising.map(([, v]) => v))).toBeLessThanOrEqual(0.621);
    expect(Math.min(...rising.map(([, v]) => v))).toBeGreaterThanOrEqual(0.479);

    // Fast falling river headed for a slightly higher level must not plunge below zero.
    const falling = outlookCurve(
      [
        [t0, 0.5],
        [t0 + 30 * HOUR, 0.6],
      ],
      -0.1,
      48,
    );
    expect(Math.min(...falling.map(([, v]) => v))).toBeGreaterThanOrEqual(0.479);
    expect(Math.max(...falling.map(([, v]) => v))).toBeLessThanOrEqual(0.621);

    // Three knots stay C2 smooth even when the entry slope is clamped.
    const three = outlookCurve(
      [
        [t0, 0.6],
        [t0 + 30 * HOUR, 0.5],
        [t0 + 54 * HOUR, 0.45],
      ],
      0.1,
      600,
    );
    expect(Math.max(...three.map(([, v]) => v))).toBeLessThanOrEqual(0.621);
    expect(Math.min(...three.map(([, v]) => v))).toBeGreaterThanOrEqual(0.429);
    const slope = (i: number) =>
      (three[i + 1][1] - three[i][1]) / ((three[i + 1][0] - three[i][0]) / HOUR);
    const mid = three.findIndex(([t]) => Math.abs(t - (t0 + 30 * HOUR)) < 1);
    expect(slope(mid - 1)).toBeCloseTo(slope(mid), 4);
  });

  it("guards zero and negative time intervals without producing NaN", () => {
    expect(
      outlookCurve(
        [
          [t0, 0.6],
          [t0, 0.5],
        ],
        0.05,
      ),
    ).toEqual([]);
    expect(
      outlookCurve(
        [
          [t0, 0.6],
          [t0 - HOUR, 0.5],
        ],
        0.05,
      ),
    ).toEqual([]);
    const skipped = outlookCurve(
      [
        [t0, 0.6],
        [t0 - HOUR, 0.5],
        [t0 + 24 * HOUR, 0.45],
      ],
      0.01,
      12,
    );
    expect(skipped.length).toBeGreaterThan(2);
    expect(skipped.every(([t, v]) => Number.isFinite(t) && Number.isFinite(v))).toBe(true);
  });
});
