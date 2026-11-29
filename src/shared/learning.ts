// Learning from checked outlooks: each morning the Worker saves every gauge's
// prediction (worker/learning.ts), and once SEPA publishes the daily peaks it
// compares them with what the river actually did. From those checked days each
// gauge can learn, for tomorrow and the day after separately:
//   - a bias: the model's typical miss (median error), added to its prediction.
//     Catches gauges the grid consistently over- or under-predicts, including
//     the gap between the rain forecast it is fed live and the rain that fell,
//     which the offline tests (fitted on actual rain) could not see.
//   - a range scale: stretches or shrinks the likely range so about 80% of
//     peaks land inside it, as the range claims.
// Each correction is used only if it would have helped, tested prequentially:
// every checked day is replayed as it was issued, learning only from the days
// whose peaks SEPA had published by that morning (a day's peak arrives about two
// days later), then scored on that day. A correction must beat the uncorrected
// model by MARGIN over at least MIN_EVAL such days, each with MIN_TRAIN days
// behind it to learn from. Ranges are scored as shown, clamped at the floor.
// A horizon whose live predictions, replayed the same way, do worse than "the
// peak stays at the level now" is demoted, until it clearly recovers: a demoted
// tomorrow shows a direction only; a demoted day after drops just that number.

export interface CheckedDay {
  /** UK date the prediction was made. */
  issued: string;
  /** UK date its peak was first known (filled in by the daily check), from which it can be learned from. */
  known: string;
  /** Level when the prediction was made. */
  now: number;
  /** Raw model prediction (before any learned correction) and its likely range. */
  pred: number;
  lo: number;
  hi: number;
  /** The daily peak SEPA recorded for that day. */
  actual: number;
}

export interface HorizonCorrection {
  /** Metres added to the prediction (0 = none). */
  bias: number;
  /** Multiplies the distance from the prediction to each end of the range (1 = none). */
  scale: number;
}

export interface LearnedOutlook {
  /** Checked days used for tomorrow (the most recent WINDOW). */
  days: number;
  tomorrow: HorizonCorrection;
  day_after: HorizonCorrection;
  /** Live skill for tomorrow (with corrections) against "stays at the level now"; null until MIN_SKILL_DAYS. */
  skill: number | null;
  /** Show a direction only: live predictions for tomorrow have been worse than no change. */
  demoted: boolean;
  /** The same for the day after; absent on ones learned before it was judged on its own. */
  day_after_skill?: number | null;
  /** Leave out the day-after number: its live predictions have been worse than no change. */
  day_after_demoted?: boolean;
  at: string;
  /** The predictor whose checked outlooks these were learned from (OUTLOOK_METHOD in forecast.ts); absent on ones learned before it was recorded. */
  method?: number;
}

/** Most recent checked days learned from (about a season). */
export const WINDOW = 90;
/** Days a correction is learned from before it is first scored. */
export const MIN_TRAIN = 20;
/** Scored days needed before a correction can be used. */
export const MIN_EVAL = 10;
/** Weight (in days) pulling a correction back to none: few days, small correction. */
const PRIOR = 10;
/** A correction must cut the error (or interval score) by this fraction to be used. */
const MARGIN = 0.03;
/** The range is a 10th-90th percentile range. */
const COVERAGE = 0.8;
const SCALE_MIN = 0.5;
const SCALE_MAX = 3;
/** Ranges narrower than this (m) each side are treated as this, so a zero-width side can't divide by zero. */
const MIN_WIDTH = 0.005;
export const MIN_SKILL_DAYS = MIN_TRAIN + MIN_EVAL;
/** Demoted below this live skill; a demoted horizon needs PROMOTE_AT to get its numbers back. */
const DEMOTE_BELOW = 0;
const PROMOTE_AT = 0.05;

export const NO_CORRECTION: HorizonCorrection = { bias: 0, scale: 1 };

const r3 = (v: number) => Math.round(v * 1000) / 1000;

function quantile(values: number[], q: number): number {
  const s = [...values].sort((a, b) => a - b);
  const pos = q * (s.length - 1);
  const i = Math.floor(pos);
  return i + 1 < s.length ? s[i] + (s[i + 1] - s[i]) * (pos - i) : s[i];
}

/** Median error, shrunk towards 0 when there are few days. */
function shrunkBias(errors: number[]): number {
  if (!errors.length) return 0;
  return (quantile(errors, 0.5) * errors.length) / (errors.length + PRIOR);
}

/** The scale that would put COVERAGE of these misses inside the range, shrunk towards 1. */
function shrunkScale(z: number[]): number {
  if (!z.length) return 1;
  const s = (quantile(z, COVERAGE) * z.length + PRIOR) / (z.length + PRIOR);
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, s));
}

/** How far outside (>1) or inside (<1) its range a peak landed, in units of that side's width. */
function rangePosition(d: CheckedDay, centre: number): number {
  return d.actual >= centre ? (d.actual - centre) / Math.max(MIN_WIDTH, d.hi - d.pred) : (centre - d.actual) / Math.max(MIN_WIDTH, d.pred - d.lo);
}

/** Interval score for a central range: its width plus a penalty for each miss (lower is better). */
export function intervalScore(lo: number, hi: number, actual: number, alpha = 1 - COVERAGE): number {
  return hi - lo + (2 / alpha) * Math.max(0, lo - actual) + (2 / alpha) * Math.max(0, actual - hi);
}

export interface Prequential {
  correction: HorizonCorrection;
  /** Each recent day's prediction as it would have been shown: with the bias only if it had proved itself by then. */
  centres: number[];
  /** The recent days `centres` belong to (the most recent WINDOW). */
  recent: CheckedDay[];
}

/**
 * Learn one horizon's correction from checked days, oldest first. `floor`: the gauge's lowest
 * modelled level; shown ranges never go below it or the level at the time (as in computeOutlook).
 */
export function learnHorizon(all: CheckedDay[], floor = Number.NEGATIVE_INFINITY): Prequential {
  const days = all.slice(-WINDOW - MIN_TRAIN);
  const errors = days.map((d) => d.actual - d.pred);
  // What each day could learn from when it was issued: earlier days in the window whose peaks were out.
  const learnable = days.map((d, i) => {
    const from: number[] = [];
    for (let j = Math.max(0, i - WINDOW); j < i; j++) if (days[j].known <= d.issued) from.push(j);
    return from;
  });
  const scored = learnable.map((from) => from.length >= MIN_TRAIN);
  const biasBefore = learnable.map((from) => shrunkBias(from.map((j) => errors[j])));
  /** Whether the bias beat the raw model over these days (those with enough behind them). */
  const biasHelps = (over: number[]) => {
    let raw = 0;
    let biased = 0;
    let n = 0;
    for (const j of over) {
      if (!scored[j]) continue;
      raw += Math.abs(errors[j]);
      biased += Math.abs(errors[j] - biasBefore[j]);
      n++;
    }
    return n >= MIN_EVAL && biased < raw * (1 - MARGIN);
  };
  const every = days.map((_, i) => i);
  const useBias = biasHelps(every);
  // As shown on the day: the bias only if, by that morning, it had already proved itself.
  const shownCentres = days.map((d, i) => d.pred + (biasHelps(learnable[i]) ? biasBefore[i] : 0));
  // For judging the scale, the centre the bias decision made now would have given.
  const centres = days.map((d, i) => d.pred + (useBias ? biasBefore[i] : 0));

  const z = days.map((d, i) => rangePosition(d, centres[i]));
  /** Interval score of day i's range as shown: centred, scaled, clamped like correctRange. */
  const shownScore = (i: number, scale: number) => {
    const d = days[i];
    const r = correctRange({ level: d.pred, lo: d.lo, hi: d.hi }, { bias: centres[i] - d.pred, scale }, Math.min(d.now, floor));
    return intervalScore(r.lo, r.hi, d.actual);
  };
  let rawScore = 0;
  let scaledScore = 0;
  for (let i = 0; i < days.length; i++) {
    if (!scored[i]) continue;
    rawScore += shownScore(i, 1);
    scaledScore += shownScore(i, shrunkScale(learnable[i].map((j) => z[j])));
  }
  const useScale = scored.filter(Boolean).length >= MIN_EVAL && scaledScore < rawScore * (1 - MARGIN);

  const recent = Math.max(0, days.length - WINDOW);
  return {
    correction: {
      bias: useBias ? r3(shrunkBias(errors.slice(recent))) : 0,
      scale: useScale ? Math.round(shrunkScale(z.slice(recent)) * 100) / 100 : 1,
    },
    centres: shownCentres.slice(recent),
    recent: days.slice(recent),
  };
}

/** Live skill against "the peak stays at the level now", from predictions as they would have been shown; null until MIN_SKILL_DAYS. */
function liveSkill(p: Prequential): number | null {
  if (p.recent.length < MIN_SKILL_DAYS) return null;
  const model = p.recent.reduce((s, d, i) => s + Math.abs(d.actual - p.centres[i]), 0);
  const persistence = p.recent.reduce((s, d) => s + Math.abs(d.actual - d.now), 0);
  return persistence > 0 ? Math.round((1 - model / persistence) * 1000) / 1000 : null;
}

/** Demoted below DEMOTE_BELOW; once demoted, until PROMOTE_AT. No verdict yet: as it was. */
const judge = (skill: number | null, was: boolean) => (skill == null ? was : skill < (was ? PROMOTE_AT : DEMOTE_BELOW));

/**
 * Corrections for one gauge from its checked days (oldest first; the day after has its own list,
 * as it is checked a day later). `was`: the gauge's current state, for hysteresis. `floor`: see learnHorizon.
 */
export function learnOutlook(
  tomorrow: CheckedDay[],
  dayAfter: CheckedDay[],
  was: { demoted: boolean; day_after_demoted?: boolean },
  now = new Date(),
  floor = Number.NEGATIVE_INFINITY,
): LearnedOutlook {
  const t = learnHorizon(tomorrow, floor);
  const a = learnHorizon(dayAfter, floor);
  const skill = liveSkill(t);
  const dayAfterSkill = liveSkill(a);
  return {
    days: t.recent.length,
    tomorrow: t.correction,
    day_after: a.correction,
    skill,
    demoted: judge(skill, was.demoted),
    day_after_skill: dayAfterSkill,
    day_after_demoted: judge(dayAfterSkill, was.day_after_demoted ?? false),
    at: now.toISOString(),
  };
}

export interface Range {
  level: number;
  lo: number;
  hi: number;
}

/** Apply a learned correction to a predicted range, never below `floor`. */
export function correctRange(p: Range, c: HorizonCorrection, floor: number): Range {
  if (c.bias === 0 && c.scale === 1) return p;
  const level = p.level + c.bias;
  const f = (v: number) => r3(Math.max(floor, v));
  return { level: f(level), lo: f(level - c.scale * (p.level - p.lo)), hi: f(level + c.scale * (p.hi - p.level)) };
}
