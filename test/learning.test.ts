import { describe, expect, it } from 'vitest';
import { type CheckedDay, correctRange, intervalScore, learnHorizon, learnOutlook, MIN_SKILL_DAYS, NO_CORRECTION } from '../src/shared/learning.ts';

/** Deterministic noise in [-1, 1). */
function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2 ** 31;
    return (s / 2 ** 31) * 2 - 1;
  };
}

/** A UK date `n` days after 1 Oct 2026. */
const day = (n: number) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString().slice(0, 10);

/**
 * `n` checked days, one a day: the model predicts near 1 m, the peak lands at pred + offset + noise, the
 * level then was `nowGap` away. Each peak is known `lag` days after the prediction (1: by the next one).
 */
function days(n: number, o: { offset?: number; spread?: number; halfRange?: number; nowGap?: number; seed?: number; lag?: number } = {}): CheckedDay[] {
  const r = noise(o.seed ?? 1);
  const { offset = 0, spread = 0.05, halfRange = 0.08, nowGap = 0.1, lag = 1 } = o;
  return Array.from({ length: n }, (_, i) => {
    const pred = 1 + 0.3 * r();
    const actual = pred + offset + spread * r();
    return { issued: day(i), known: day(i + lag), now: actual - nowGap * (r() < 0 ? -1 : 1), pred, lo: pred - halfRange, hi: pred + halfRange, actual };
  });
}

const fresh = { demoted: false };
const demoted = { demoted: true };

describe('learnHorizon', () => {
  it('learns nothing without enough checked days', () => {
    expect(learnHorizon([]).correction).toEqual(NO_CORRECTION);
    expect(learnHorizon(days(MIN_SKILL_DAYS - 1, { offset: 0.2 })).correction).toEqual(NO_CORRECTION);
  });

  it('corrects a gauge the model consistently under-predicts, shrunk towards no correction', () => {
    const c = learnHorizon(days(40, { offset: 0.2 })).correction;
    // Median miss 0.2 m over 40 days, shrunk by 40 / (40 + 10).
    expect(c.bias).toBeGreaterThan(0.14);
    expect(c.bias).toBeLessThan(0.2);
  });

  it('leaves an unbiased, well-calibrated gauge alone', () => {
    // Misses uniform within ±0.1 and a range of ±0.08 around the prediction: about 80% inside.
    expect(learnHorizon(days(80, { spread: 0.1, halfRange: 0.08 })).correction).toEqual(NO_CORRECTION);
  });

  it('widens a range that the peaks keep landing outside, and narrows one that is far too wide', () => {
    expect(learnHorizon(days(60, { spread: 0.3, halfRange: 0.05 })).correction.scale).toBeGreaterThan(1.5);
    expect(learnHorizon(days(60, { spread: 0.02, halfRange: 0.3 })).correction.scale).toBeLessThan(0.7);
  });

  it('learns each day only from peaks that had been published by then', () => {
    // A strong, steady miss, but every peak arrives long after the next few predictions: on no day
    // were there MIN_TRAIN published peaks to learn from, so nothing could have been shown to help.
    expect(learnHorizon(days(40, { offset: 0.2, lag: 30 })).correction).toEqual(NO_CORRECTION);
    // Published two days on (as SEPA does), there is still enough to learn from.
    expect(learnHorizon(days(40, { offset: 0.2, lag: 3 })).correction.bias).toBeGreaterThan(0.14);
  });

  it('replays the bias as it would have been shown: not before it had proved itself', () => {
    const p = learnHorizon(days(60, { offset: 0.2 }));
    expect(p.correction.bias).toBeGreaterThan(0.14);
    // The first days in the window had too little behind them to use it; the last ones did.
    expect(p.centres[0]).toBe(p.recent[0].pred);
    expect(p.centres.at(-1)).toBeGreaterThan(p.recent.at(-1)!.pred + 0.1);
  });

  it('scores a range as shown, clamped at the floor', () => {
    // No typical miss (most peaks land on the prediction), but the others well below the range.
    // Widening the low side would catch more of them, unless it can't go below the level at the time.
    const misses: CheckedDay[] = Array.from({ length: 60 }, (_, i) => {
      const actual = i % 5 < 2 ? 0.7 : 1;
      return { issued: day(i), known: day(i + 1), now: 0.95, pred: 1, lo: 0.95, hi: 1.05, actual };
    });
    expect(learnHorizon(misses).correction.scale).toBeGreaterThan(1);
    expect(learnHorizon(misses, 10).correction.scale).toBe(1);
  });
});

describe('learnOutlook', () => {
  it('reports live skill against "stays at the level now" and demotes a gauge that loses to it', () => {
    // Persistence misses by 0.1, the model by up to 0.05: skilful.
    const good = learnOutlook(days(40), days(40), fresh);
    expect(good.skill).toBeGreaterThan(0.3);
    expect(good.demoted).toBe(false);
    // Persistence misses by 0.01, the model by up to 0.3: worse than no change.
    const bad = learnOutlook(days(40, { spread: 0.3, nowGap: 0.01 }), [], fresh);
    expect(bad.skill).toBeLessThan(0);
    expect(bad.demoted).toBe(true);
  });

  it('needs a clearly positive skill to undo a demotion', () => {
    // Model and persistence about equally good.
    const even = days(60, { spread: 0.1, nowGap: 0.05, seed: 7 });
    const l = learnOutlook(even, [], fresh);
    expect(l.skill).not.toBeNull();
    expect(Math.abs(l.skill!)).toBeLessThan(0.05);
    expect(learnOutlook(even, [], demoted).demoted).toBe(true);
  });

  it('judges the day after on its own: a poor one is dropped without hiding tomorrow', () => {
    const l = learnOutlook(days(40), days(40, { spread: 0.3, nowGap: 0.01 }), fresh);
    expect(l).toMatchObject({ demoted: false, day_after_demoted: true });
    expect(l.day_after_skill).toBeLessThan(0);
    // It needs a clearly positive skill to come back, as tomorrow does.
    const even = days(60, { spread: 0.1, nowGap: 0.05, seed: 7 });
    expect(learnOutlook(days(40), even, { demoted: false, day_after_demoted: true }).day_after_demoted).toBe(true);
    expect(learnOutlook(days(40), days(40), { demoted: false, day_after_demoted: true }).day_after_demoted).toBe(false);
  });

  it('keeps the current state until there are enough days to judge', () => {
    expect(learnOutlook(days(5), [], demoted)).toMatchObject({ skill: null, demoted: true, days: 5 });
    expect(learnOutlook([], [], fresh)).toMatchObject({ skill: null, demoted: false, days: 0 });
  });
});

describe('correctRange', () => {
  it('shifts the prediction and scales each side of the range, never below the floor', () => {
    expect(correctRange({ level: 1, lo: 0.9, hi: 1.2 }, { bias: 0.1, scale: 2 }, 0)).toEqual({ level: 1.1, lo: 0.9, hi: 1.5 });
    expect(correctRange({ level: 0.3, lo: 0.25, hi: 0.4 }, { bias: -0.2, scale: 1 }, 0.2)).toEqual({ level: 0.2, lo: 0.2, hi: 0.2 });
    const p = { level: 1, lo: 0.9, hi: 1.2 };
    expect(correctRange(p, NO_CORRECTION, 0)).toBe(p);
  });
});

describe('intervalScore', () => {
  it('is the width when the peak is inside, plus 10x the miss outside an 80% range', () => {
    expect(intervalScore(1, 1.2, 1.1)).toBeCloseTo(0.2);
    expect(intervalScore(1, 1.2, 1.3)).toBeCloseTo(0.2 + 10 * 0.1);
  });
});
