// Small shared UI pieces.

import type { BandBasis, Confidence, SectionStatus, SectionSummary, StatusBasis, Trend } from '../shared/types.ts';
import { tomorrowUnsure, ukToday } from '../shared/status.ts';
import { h } from './dom.ts';
import { COMMUNITY_TOOLTIP, formatLevel, OUTLOOK_ARROW, STATUS_LABEL, STEP_LABEL, TREND_ARROW, TREND_LABEL, weekdayAfter } from './labels.ts';

const ESTIMATE_TOOLTIP = 'Estimated paddling band';

/** True when a band's thresholds are an estimate rather than set by people. */
export function isEstimatedBasis(basis: StatusBasis | BandBasis): boolean {
  return basis === 'estimate' || basis === 'guide' || basis === 'duration' || basis === 'typical-relative';
}

export function statusPill(status: SectionStatus, size: 'sm' | 'lg' = 'sm', estimated = false): HTMLSpanElement {
  const outline = estimated && status !== 'unknown';
  return h(
    'span',
    { class: `pill pill-${status} pill-${size}${outline ? ' pill-estimate' : ''}`, title: outline ? ESTIMATE_TOOLTIP : null },
    h('span', { class: 'pill-dot', 'aria-hidden': 'true' }),
    STATUS_LABEL[status],
    outline ? h('span', { class: 'visually-hidden' }, ' (estimated band)') : null,
  );
}

export function veryHighForGaugeTag(s: Pick<SectionSummary, 'very_high_for_gauge' | 'stale'>): HTMLElement | null {
  return s.very_high_for_gauge && !s.stale ? h('span', { class: 'very-high-for-gauge' }, 'Very high for this gauge') : null;
}

export function estimateMark(basis: StatusBasis, confidence: Confidence | null = null): HTMLElement | null {
  if (basis === 'community') {
    const tip = confidence ? `${COMMUNITY_TOOLTIP} (${confidence} confidence)` : COMMUNITY_TOOLTIP;
    return h('abbr', { class: 'est est-community', title: tip, 'aria-label': tip }, 'community');
  }
  // Estimated bands carry no mark.
  return null;
}

/**
 * "↗ Runnable tomorrow" when tomorrow's predicted status, or failing that the paddler
 * step, differs from now. One rule for the list, the river page and the map. A status reads
 * "May be" when tomorrow's likely range crosses a threshold.
 */
export function tomorrowTag(
  s: Pick<SectionSummary, 'outlook' | 'status' | 'status_tomorrow' | 'step' | 'step_tomorrow' | 'tomorrow_date'> & Partial<Pick<SectionSummary, 'status_tomorrow_range' | 'tomorrow'>>,
): HTMLElement | null {
  if (!s.outlook) return null;
  const changedStatus = s.status_tomorrow && s.status_tomorrow !== 'unknown' && s.status_tomorrow !== s.status;
  const changedStep = !changedStatus && s.step_tomorrow && s.step_tomorrow !== s.step;
  if (!changedStatus && !changedStep) return null;
  const label = changedStatus ? STATUS_LABEL[s.status_tomorrow!] : STEP_LABEL[s.step_tomorrow!];
  const tomorrow = new Date(Date.parse(ukToday()) + 86_400_000).toISOString().slice(0, 10);
  const day = s.tomorrow_date && s.tomorrow_date !== tomorrow ? weekdayAfter(s.tomorrow_date, 0) : 'tomorrow';
  const shortDay = day === 'tomorrow' ? 'tmrw' : day;
  if (changedStatus && tomorrowUnsure(s)) {
    const r = s.status_tomorrow_range!;
    // Every status from the low end of the range to the high end.
    const order: SectionStatus[] = ['low', 'runnable', 'high'];
    const could = order.slice(order.indexOf(r.lo), order.indexOf(r.hi) + 1).map((st) => STATUS_LABEL[st].toLowerCase());
    const between = s.tomorrow ? `: likely between ${formatLevel(s.tomorrow.lo)} and ${formatLevel(s.tomorrow.hi)}` : '';
    const lower = label.toLowerCase();
    return h(
      'span',
      { class: `tomorrow-tag outlook-${s.outlook}`, title: `Rough estimate of the peak level on ${day}${between}, so it could be ${could.slice(0, -1).join(', ')} or ${could[could.length - 1]}` },
      h('span', { class: 'tomorrow-long' }, `${OUTLOOK_ARROW[s.outlook]} May be ${lower} ${day}`),
      // No arrow, and "May run": the phone row has no more room than "Very high tmrw" takes.
      h('span', { class: 'tomorrow-short' }, `${s.status_tomorrow === 'runnable' ? 'May run' : `May be ${lower}`} ${shortDay}`),
    );
  }
  // "tmrw" stands in for "tomorrow" where the tag must fit beside the level box (phone list rows).
  return h(
    'span',
    { class: `tomorrow-tag outlook-${s.outlook}`, title: `Rough estimate of the peak level on ${day}` },
    // The tag is a flex box: its gap spaces the words.
    `${OUTLOOK_ARROW[s.outlook]} ${label}`,
    h('span', { class: 'tomorrow-long' }, day),
    h('span', { class: 'tomorrow-short' }, shortDay),
  );
}

/** Why a section's status is Unknown, when the level beside it doesn't already say (no gauge / no reading). */
export function unknownReason(s: Pick<SectionSummary, 'status' | 'stale' | 'level' | 'status_basis'>): HTMLElement | null {
  if (s.status !== 'unknown' || s.level == null) return null;
  if (s.stale) return h('span', { class: 'reason-tag' }, 'Old reading');
  if (s.status_basis === 'typical') return h('span', { class: 'reason-tag' }, 'No band yet');
  return null;
}

export function levelWithTrend(level: number | null, trend: Trend, stale = false): HTMLSpanElement {
  const arrow = TREND_ARROW[trend];
  return h(
    'span',
    { class: `lvl trend-${trend}${stale ? ' lvl-stale' : ''}` },
    h('span', { class: 'lvl-num' }, formatLevel(level)),
    arrow && level != null && !stale ? h('span', { class: 'lvl-arrow', role: 'img', title: TREND_LABEL[trend], 'aria-label': TREND_LABEL[trend] }, arrow) : null,
    stale ? h('span', { class: 'lvl-stale-tag', title: 'Last reading is more than 3 hours old' }, 'old') : null,
  );
}

export function errorBox(message: string, retry?: () => void): HTMLDivElement {
  return h(
    'div',
    { class: 'notice notice-error', role: 'alert' },
    h('p', null, message),
    retry ? h('button', { class: 'btn btn-quiet', type: 'button', onclick: retry }, 'Retry') : null,
  );
}

export function skeletonLines(n: number, cls = 'skel-row'): HTMLDivElement {
  return h('div', { class: 'skel-wrap', 'aria-hidden': 'true' }, Array.from({ length: n }, () => h('div', { class: `skel ${cls}` })));
}

