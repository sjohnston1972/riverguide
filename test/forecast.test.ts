import { describe, expect, it } from 'vitest';
import { type AnalogueDay, buildAnalogueGrid, direction, type ForecastModel, gridIndex, lookupChange, nodesAt, predictLevels, RAIN_NODES } from '../src/shared/forecast.ts';

// Synthetic gauge: level nodes 0.2..1.6 m; next-day change = 0.05 per mm of rain tomorrow (capped by the grid),
// minus a recession of 10% of the level; range ±0.1 m.
const levels = [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6];
const n = levels.length * RAIN_NODES.length * RAIN_NODES.length;
const med = Array(n).fill(0);
const p10 = Array(n).fill(0);
const p90 = Array(n).fill(0);
levels.forEach((L, li) =>
  RAIN_NODES.forEach((_, ai) =>
    RAIN_NODES.forEach((b, bi) => {
      const i = gridIndex(li, ai, bi);
      med[i] = 0.01 * b - 0.1 * L;
      p10[i] = med[i] - 0.1;
      p90[i] = med[i] + 0.1;
    }),
  ),
);
const model: ForecastModel = { usable: true, skill: 0.3, skill_wet: 0.2, days: 1000, levels, med, p10, p90 };

describe('lookupChange', () => {
  it('returns grid values at nodes and interpolates between them', () => {
    expect(lookupChange(model, 1.0, 0, 10)[0]).toBeCloseTo(0.1 - 0.1, 6);
    expect(lookupChange(model, 0.9, 0, 0)[0]).toBeCloseTo(-0.09, 6); // halfway between 0.8 and 1.0
    // Rain is interpolated on a square-root scale: 7 mm sits between the 5 and 10 mm nodes.
    const c = lookupChange(model, 1.0, 0, 7)[0];
    expect(c).toBeGreaterThan(0.05 - 0.1);
    expect(c).toBeLessThan(0.1 - 0.1);
  });

  it('clamps outside the grid', () => {
    expect(lookupChange(model, 5, 0, 0)[0]).toBeCloseTo(-0.16, 6);
    expect(lookupChange(model, 1.0, 0, 200)[0]).toBeCloseTo(0.4 - 0.1, 6);
  });

  it("uses a grid's own rain nodes", () => {
    const nodes = [0, 10, 80];
    const nr = nodes.length;
    const g = { levels: [0, 1], rain_nodes: nodes, med: Array(2 * nr * nr).fill(0), p10: Array(2 * nr * nr).fill(0), p90: Array(2 * nr * nr).fill(0) };
    for (let li = 0; li < 2; li++) for (let a = 0; a < nr; a++) nodes.forEach((b, bi) => (g.med[gridIndex(li, a, bi, 0, 1, nr)] = b / 100));
    expect(lookupChange(g, 0.5, 0, 80)[0]).toBeCloseTo(0.8, 6);
    expect(lookupChange(g, 0.5, 0, 10)[0]).toBeCloseTo(0.1, 6);
    // Built with custom nodes, a grid says so.
    const lib: AnalogueDay[] = Array.from({ length: 50 }, (_, i) => ({ d: 0.5 + i / 100, next: 0.5 + i / 100 + (i % 7) / 10, p0: i % 3, p1: (i % 7) * 10, dd: 0 }));
    expect(buildAnalogueGrid(lib, { k: 5, levelNodes: 2, deltaQuantiles: [0.5], withTrend: false, rainNodes: nodes })).toMatchObject({ rain_nodes: nodes });
    expect(buildAnalogueGrid(lib, { k: 5, levelNodes: 2, deltaQuantiles: [0.5], withTrend: false }).rain_nodes).toBeUndefined();
  });
});

describe('predictLevels', () => {
  it('clamps both first-day bounds before compounding the second day', () => {
    const changes = med.map((_, i) => i % RAIN_NODES.length === 0 ? -0.15 : 0.3);
    const floorModel = {
      ...model, med: changes, p10: changes.map((v) => v - 0.05), p90: changes.map((v) => v + 0.05),
    };
    const outlook = predictLevels(floorModel, 0.2, { yesterday: 0, today: 0, tomorrow: 0, dayAfter: 2 });
    expect(outlook.tomorrow).toEqual({ level: 0.2, lo: 0.2, hi: 0.2 });
    expect(outlook.dayAfter).toEqual({ level: 0.5, lo: 0.45, hi: 0.55 });
  });

  it('recedes when dry, rises with rain, and widens the range for the day after', () => {
    const dry = predictLevels(model, 1.0, { yesterday: 0, today: 0, tomorrow: 0, dayAfter: 0 });
    expect(dry.tomorrow.level).toBeCloseTo(0.9, 3);
    expect(dry.tomorrow.lo).toBeCloseTo(0.8, 3);
    expect(dry.tomorrow.hi).toBeCloseTo(1.0, 3);
    expect(dry.dayAfter.level).toBeCloseTo(0.81, 3);
    expect(dry.dayAfter.hi - dry.dayAfter.lo).toBeGreaterThan(dry.tomorrow.hi - dry.tomorrow.lo);

    const wet = predictLevels(model, 0.6, { yesterday: 0, today: 5, tomorrow: 20, dayAfter: 0 });
    expect(wet.tomorrow.level).toBeCloseTo(0.6 + 0.2 - 0.06, 3);
  });

  it("combines the two days' uncertainty as independent errors, not end to end", () => {
    // Tomorrow ±0.1 and the day after's own step ±0.1: about ±0.14, not ±0.2.
    const dry = predictLevels(model, 1.0, { yesterday: 0, today: 0, tomorrow: 0, dayAfter: 0 });
    expect(dry.dayAfter.hi - dry.dayAfter.level).toBeCloseTo(Math.hypot(0.1, 0.1), 3);
    expect(dry.dayAfter.level - dry.dayAfter.lo).toBeCloseTo(Math.hypot(0.1, 0.1), 3);
  });

  it('takes tomorrow from the morning grid where there is one, and the day after from the peak grid', () => {
    // The morning grid: a steady +0.2 m, whatever the rain.
    const flat = (v: number) => med.map(() => v);
    const withMorning: ForecastModel = { ...model, morning: { levels, med: flat(0.2), p10: flat(0.15), p90: flat(0.3) } };
    const dry = { yesterday: 0, today: 0, tomorrow: 0, dayAfter: 0 };
    const o = predictLevels(withMorning, 1.0, dry);
    expect(o.tomorrow).toEqual({ level: 1.2, lo: 1.15, hi: 1.3 });
    // From tomorrow's peak: the peak grid's recession of 10% of the level.
    expect(o.dayAfter.level).toBeCloseTo(1.2 - 0.12, 3);
    // An estimate of today's peak (the rain-day outlook) goes to the peak grid.
    expect(predictLevels(withMorning, 1.0, dry, 0, true)).toEqual(predictLevels(model, 1.0, dry));
  });

  it('never predicts below the lower of the current level and the lowest modelled level', () => {
    const o = predictLevels(model, 0, { yesterday: 0, today: 0, tomorrow: 0, dayAfter: 0 });
    expect(o.tomorrow.level).toBeGreaterThanOrEqual(0);
    expect(o.tomorrow.lo).toBe(0);
  });

  it('handles gauges that read below 0 m at base flow without inventing a rise', () => {
    // Same gauge with its datum 0.3 m higher: base flow reads about -0.1 m.
    const shifted: ForecastModel = { ...model, levels: levels.map((l) => Math.round((l - 0.3) * 10) / 10) };
    const dry = { yesterday: 0, today: 0, tomorrow: 0, dayAfter: 0 };
    const o = predictLevels(shifted, -0.05, dry);
    expect(o.tomorrow.level).toBeLessThan(-0.05);
    expect(o.tomorrow.lo).toBeGreaterThanOrEqual(-0.1);
    expect(direction(-0.05, o.tomorrow)).not.toBe('rise');
  });
});

describe('direction', () => {
  it('counts changes over 5 cm as rise or fall, or a range wholly above or below the level', () => {
    expect(direction(1.0, { level: 1.3, lo: 1.1, hi: 1.5 })).toBe('rise');
    expect(direction(1.0, { level: 0.7, lo: 0.6, hi: 0.9 })).toBe('fall');
    expect(direction(1.0, { level: 1.04, lo: 0.9, hi: 1.15 })).toBe('steady');
    expect(direction(0.445, { level: 0.538, lo: 0.42, hi: 0.809 })).toBe('rise');
    expect(direction(0.2, { level: 0.22, lo: 0.15, hi: 0.3 })).toBe('steady');
    expect(direction(0.2, { level: 0.22, lo: 0.21, hi: 0.3 })).toBe('rise');
  });

  it("doesn't depend on the gauge's zero", () => {
    // The Pattack on 28 Nov: 2.111 m now, 2.271 m expected, a rise into runnable. Was "steady" (it needed 21 cm).
    expect(direction(2.111, { level: 2.271, lo: 2.05, hi: 2.5 })).toBe('rise');
    // The same change on a gauge with its zero 2 m lower reads the same.
    expect(direction(0.111, { level: 0.271, lo: 0.05, hi: 0.5 })).toBe('rise');
    expect(direction(3.5, { level: 3.46, lo: 3.3, hi: 3.6 })).toBe('steady');
  });
});

describe('trend-aware models', () => {
  // Same synthetic gauge, plus a trend dimension: the next day's change carries on half of the last day's change.
  const deltas = [-0.2, -0.05, 0, 0.05, 0.2];
  const nd = deltas.length;
  const size = levels.length * nd * RAIN_NODES.length * RAIN_NODES.length;
  const tmed = Array(size).fill(0);
  levels.forEach((L, li) =>
    deltas.forEach((d, di) =>
      RAIN_NODES.forEach((_, ai) =>
        RAIN_NODES.forEach((b, bi) => {
          tmed[gridIndex(li, ai, bi, di, nd)] = 0.01 * b - 0.1 * L + 0.5 * d;
        }),
      ),
    ),
  );
  const trendModel: ForecastModel = { ...model, deltas, med: tmed, p10: tmed.map((v) => v - 0.1), p90: tmed.map((v) => v + 0.1) };

  it('uses the change since yesterday when the model has it', () => {
    expect(lookupChange(trendModel, 1.0, 0, 0, -0.2)[0]).toBeCloseTo(-0.1 - 0.1, 6);
    expect(lookupChange(trendModel, 1.0, 0, 0, 0)[0]).toBeCloseTo(-0.1, 6);
    expect(lookupChange(trendModel, 1.0, 0, 0, -0.1)[0]).toBeCloseTo(-0.1 - 0.05, 6); // interpolated
  });

  it('a falling river is predicted lower than a steady one at the same level and rain', () => {
    const rain = { yesterday: 0, today: 1, tomorrow: 9, dayAfter: 0 };
    expect(predictLevels(trendModel, 0.8, rain, -0.1).tomorrow.level).toBeLessThan(predictLevels(trendModel, 0.8, rain, 0).tomorrow.level);
  });

  it('plain models ignore the trend', () => {
    expect(lookupChange(model, 1.0, 0, 0, -0.2)[0]).toBeCloseTo(lookupChange(model, 1.0, 0, 0, 0)[0], 9);
  });
});

describe('nodesAt', () => {
  it('places nodes at quantiles and keeps them strictly increasing', () => {
    expect(nodesAt([0.1, 0.2, 0.3, 0.4, 0.5], [0, 0.5, 1])).toEqual([0.1, 0.3, 0.5]);
    const flat = nodesAt([0.2, 0.2, 0.2, 0.2], [0.1, 0.5, 0.9]);
    expect(flat[1]).toBeGreaterThan(flat[0]);
    expect(flat[2]).toBeGreaterThan(flat[1]);
  });
});

describe('buildAnalogueGrid', () => {
  // Synthetic gauge: recedes 10% a day, rises 1 cm per mm of rain tomorrow.
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const lib: AnalogueDay[] = Array.from({ length: 600 }, () => {
    const d = 0.2 + rand() * 1.4;
    const p0 = rand() < 0.5 ? 0 : rand() * 30;
    const p1 = rand() < 0.5 ? 0 : rand() * 30;
    return { d, p0, p1, dd: (rand() - 0.5) * 0.2, next: d * 0.9 + 0.01 * p1 };
  });
  const opts = { k: 25, levelNodes: 8, deltaQuantiles: [0.03, 0.2, 0.5, 0.8, 0.97], withTrend: false };

  it('learns recession when dry and a rise with rain, with p10 <= median <= p90', () => {
    const g = buildAnalogueGrid(lib, opts);
    const m: ForecastModel = { usable: true, skill: 0, skill_wet: null, days: lib.length, ...g };
    expect(g.levels).toHaveLength(8);
    expect(lookupChange(m, 1.2, 0, 0)[0]).toBeLessThan(-0.05);
    expect(lookupChange(m, 1.2, 0, 20)[0]).toBeGreaterThan(lookupChange(m, 1.2, 0, 0)[0] + 0.1);
    g.med!.forEach((v, i) => {
      expect(g.p10![i]).toBeLessThanOrEqual(v);
      expect(g.p90![i]).toBeGreaterThanOrEqual(v);
    });
  });

  it('adds the change-since-yesterday dimension only when asked', () => {
    expect(buildAnalogueGrid(lib, opts).deltas).toBeUndefined();
    const t = buildAnalogueGrid(lib, { ...opts, withTrend: true });
    expect(t.deltas).toHaveLength(5);
    expect(t.med).toHaveLength(8 * 5 * RAIN_NODES.length * RAIN_NODES.length);
  });
});
