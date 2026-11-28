import { describe, expect, it } from 'vitest';
import { type CalibrationPoint, deriveBand, levelAt, reportLevelRange, secondPersonLevel, splitLevel, type Verdict } from '../src/shared/community.ts';

let n = 0;
const p = (level: number, verdict: Verdict, opts: Partial<CalibrationPoint> = {}): CalibrationPoint => ({
  level,
  verdict,
  weight: 1,
  person: `p${n++ % 4}`,
  day: `2026-10-0${(n % 3) + 1}`,
  ...opts,
});
const est = { min: 0.8, max: 1.6 };

describe('splitLevel', () => {
  it('splits cleanly separated groups halfway', () => {
    expect(splitLevel([p(0.5, 'too_low'), p(0.6, 'too_low')], [p(0.8, 'good'), p(0.9, 'good')])).toBe(0.7);
  });
  it('tolerates an outlier, and weights shift the split', () => {
    const below = [p(0.5, 'too_low'), p(0.55, 'too_low'), p(0.95, 'too_low')];
    const above = [p(0.8, 'good'), p(0.9, 'good'), p(1.0, 'good'), p(1.1, 'good')];
    const t = splitLevel(below, above);
    expect(t).toBeGreaterThan(0.55);
    expect(t).toBeLessThanOrEqual(0.8);
  });
});

describe('deriveBand', () => {
  it('uses the conservative end of the window on both sides of each split', () => {
    const points = [
      p(0.6, 'too_low', { level_min: 0.4, level_max: 0.8 }),
      p(0.7, 'too_low', { level_min: 0.5, level_max: 0.9 }),
      p(0.9, 'scrapy', { level_min: 0.8, level_max: 1.1 }),
      p(1.2, 'good', { level_min: 1.0, level_max: 1.3 }),
      p(1.4, 'pushy', { level_min: 1.2, level_max: 1.5 }),
      p(1.6, 'too_high', { level_min: 1.5, level_max: 1.8 }),
      p(1.7, 'too_high', { level_min: 1.6, level_max: 1.9 }),
    ];
    expect(deriveBand(points, { min: null, max: null })).toMatchObject({ min_level: 0.8, max_level: 1.5 });
  });

  it('uses the full runnable window when widening an estimated band', () => {
    const points = [0.5, 0.6, 1, 1.8, 1.9].map((level) =>
      p(level, 'good', { level_min: level - 0.25, level_max: level + 0.25 }));
    expect(deriveBand(points, est)).toMatchObject({ min_level: 0.8, max_level: 1.6 });
  });
  it('needs 5 reports from 3 people on 2 days', () => {
    const few = [p(0.9, 'good'), p(1.0, 'good'), p(0.5, 'too_low'), p(0.6, 'too_low')];
    expect(deriveBand(few, est)).toBeNull();
    const onePerson = [0.9, 1.0, 1.1, 0.5, 0.6].map((l) => p(l, l < 0.7 ? 'too_low' : 'good', { person: 'same' }));
    expect(deriveBand(onePerson, est)).toBeNull();
    const oneDay = [0.9, 1.0, 1.1, 0.5, 0.6].map((l) => p(l, l < 0.7 ? 'too_low' : 'good', { day: '2026-10-01' }));
    expect(deriveBand(oneDay, est)).toBeNull();
  });

  it('sets the lower threshold between too-low and runnable reports and keeps the estimated upper one', () => {
    const pts = [p(0.5, 'too_low'), p(0.6, 'too_low'), p(0.7, 'scrapy'), p(0.9, 'good'), p(1.2, 'good')];
    const b = deriveBand(pts, est)!;
    expect(b.min_level).toBe(0.65);
    expect(b.max_level).toBe(1.6);
    expect(b).toMatchObject({ reports: 5, confidence: 'medium' });
  });

  it('only lowers the estimate when everyone found it runnable, and only as far as two people agree', () => {
    const pts = [p(0.6, 'good'), p(0.7, 'good'), p(0.9, 'good'), p(1.0, 'pushy'), p(1.1, 'good')];
    expect(deriveBand(pts, est)!.min_level).toBe(0.7); // 0.6 is one person's report
    const higher = [1.0, 1.1, 1.2, 1.3, 1.4].map((l) => p(l, 'good'));
    expect(deriveBand(higher, est)!.min_level).toBe(0.8); // no evidence it is too low below 1.0
  });

  it('sets the upper threshold from too-high reports', () => {
    const pts = [p(1.0, 'good'), p(1.2, 'pushy'), p(1.3, 'pushy'), p(1.5, 'too_high'), p(1.7, 'too_high')];
    expect(deriveBand(pts, est)!.max_level).toBe(1.4);
  });

  it("doesn't let one person's report move a one-sided threshold", () => {
    // A single "too low" at 2.0 m (wrong day, say) with no runnable reports to split against.
    const stray = [p(2.0, 'too_low', { person: 'x' }), p(1.7, 'too_high', { person: 'a' }), p(1.8, 'too_high', { person: 'b' }), p(1.9, 'too_high', { person: 'c' }), p(1.75, 'too_high', { person: 'a' })];
    const b = deriveBand(stray, est)!;
    expect(b.min_level).toBe(0.8); // estimate kept
    expect(b.max_level).toBe(1.6); // too-high reports above the estimate can't raise it
    // Two people saying "too low" at 0.9 m does raise it.
    const two = [p(0.9, 'too_low', { person: 'x' }), p(0.95, 'too_low', { person: 'y' }), p(1.7, 'too_high', { person: 'a' }), p(1.8, 'too_high', { person: 'b' }), p(1.9, 'too_high', { person: 'c' })];
    expect(deriveBand(two, est)!.min_level).toBe(0.91);
  });

  it('stores no band when there is no threshold at all', () => {
    const allGood = [0.9, 1.0, 1.1, 1.2, 1.3].map((l) => p(l, 'good'));
    expect(deriveBand(allGood, { min: null, max: null })).toBeNull();
  });

  it('gives up when reports contradict each other', () => {
    const pts = [p(1.0, 'too_low'), p(1.1, 'too_low'), p(1.2, 'too_low'), p(0.5, 'too_high'), p(0.6, 'too_high')];
    expect(deriveBand(pts, est)).toBeNull();
  });
});

describe('levelAt', () => {
  const pts = [
    { t: '2026-10-06T10:00:00Z', v: 0.8 },
    { t: '2026-10-06T11:00:00Z', v: 0.9 },
  ];
  it('picks the nearest reading within the window', () => {
    expect(levelAt(pts, Date.parse('2026-10-06T10:40:00Z'))).toBe(0.9);
    expect(levelAt(pts, Date.parse('2026-10-06T11:45:00Z'))).toBeNull();
  });
});

it('uses UK slot hours in summer and excludes readings later than submission', () => {
  const time = (hhmm: string) => `2026-07-06T${hhmm}:00Z`;
  const points = [['08:45', 9], ['09:00', 1], ['10:00', 2], ['10:15', 3], ['10:30', 8], ['11:00', 9]]
    .map(([hour, v]) => ({ t: time(String(hour)), v: Number(v) }));
  expect(reportLevelRange(points, Date.parse(time('10:00')), Date.parse(time('10:15')))).toEqual({ min: 1, max: 3 });
  expect(reportLevelRange(points, Date.parse(time('10:25')), Date.parse(time('10:26')))).toEqual({ min: 2, max: 3 });
  expect(reportLevelRange(points, Date.parse(time('10:00')), Date.parse(time('12:00')))).toEqual({ min: 1, max: 8 });
});

describe('secondPersonLevel', () => {
  it('walks in from the extreme to the second distinct person', () => {
    const pts = [p(0.5, 'good', { person: 'a' }), p(0.55, 'good', { person: 'a' }), p(0.7, 'good', { person: 'b' }), p(0.9, 'good', { person: 'c' })];
    expect(secondPersonLevel(pts, 'lowest')).toBe(0.7);
    expect(secondPersonLevel(pts, 'highest')).toBe(0.7);
    expect(secondPersonLevel(pts.slice(0, 2), 'lowest')).toBeNull();
  });
});
it('chooses an optimal split near the estimate when tied splits are separated', () => {
  const below = [p(0.5, 'too_low'), p(0.9, 'too_low')];
  const above = [p(0.6, 'good'), p(1, 'good')];
  expect(splitLevel(below, above, 0.85)).toBe(0.95);
});

it('keeps an estimate that separates reports, including a single opposite-side report', () => {
  const runnable = [1, 1.1, 1.2, 1.5].map((level) => p(level, 'good'));
  const points = [...runnable, p(0.3, 'too_low')];
  expect(deriveBand(points, { min: 0.9, max: 1.6 })?.min_level).toBe(0.9);
  expect(deriveBand([...points, p(0.4, 'too_low')], { min: 0.9, max: 1.6 })?.min_level).toBe(0.9);
});

it('caps the combined weight of repeated reports by one person', () => {
  const outlier = p(2, 'too_low', { person: 'repeat', weight: 4 });
  const below = [p(0.5, 'too_low', { person: 'low' }), outlier, { ...outlier }];
  const above = [p(1, 'good', { person: 'a', weight: 3 }), p(1.5, 'good', { person: 'b', weight: 3 })];
  expect(splitLevel(below, above)).toBe(0.75);
});
