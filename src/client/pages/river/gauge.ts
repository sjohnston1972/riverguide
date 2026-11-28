// River page gauge detail helpers: the level outlook line and how-often wording.

import type { SectionGaugeLink } from '../../../shared/types.ts';
import { ukToday } from '../../../shared/status.ts';
import { h } from '../../dom.ts';
import { formatLevel, OUTLOOK_ARROW, OUTLOOK_WORDS, STATUS_LABEL, STEP_LABEL, weekdayAfter } from '../../labels.ts';
import { PHONE } from './layout.ts';

/** Where this gauge is heading: a predicted level and range (model) or just a direction (trend). */
export function outlookLine(l: SectionGaugeLink): HTMLElement | null {
  const o = l.gauge.outlook;
  if (!o) return null;
  const issueDay = ukToday(new Date(o.at));
  const current = issueDay === ukToday();
  const rain = o.rain_today_mm + o.rain_tomorrow_mm;
  const rainText = rain < 1 ? 'little rain due today or tomorrow' : `${rain < 10 ? rain.toFixed(1) : Math.round(rain)} mm of rain due today and tomorrow`;
  const head = h('strong', null, `${OUTLOOK_WORDS[o.direction]}.`);
  if (o.basis === 'model' && o.tomorrow) {
    const peakDay = current ? 'Tomorrow' : weekdayAfter(o.tomorrow_date ?? o.at, o.tomorrow_date ? 0 : 1);
    const secondDay = current ? 'the day after' : weekdayAfter(o.day_after_date ?? o.at, o.day_after_date ? 0 : 2);
    const toLabel = l.step_tomorrow ? `${STEP_LABEL[l.step_tomorrow]} on the paddler scale` : l.status_tomorrow && l.status_tomorrow !== 'unknown' ? STATUS_LABEL[l.status_tomorrow].toLowerCase() : null;
    const same = l.step_tomorrow ? l.step_tomorrow === l.step : l.status_tomorrow === l.status;
    const to = toLabel ? (same ? `still ${toLabel}` : `which would make it ${toLabel}`) : null;
    return h(
      'p',
      { class: `outlook outlook-${o.direction}` },
      h('span', { class: 'outlook-arrow', 'aria-hidden': 'true' }, OUTLOOK_ARROW[o.direction]),
      h(
        'span',
        null,
        head,
        // Phones keep the sentence short; wider layouts give the likely range.
        ` ${peakDay}'s peak about ${formatLevel(o.tomorrow.level)}${PHONE.matches ? '' : ` (likely ${formatLevel(o.tomorrow.lo)} to ${formatLevel(o.tomorrow.hi)})`}${to ? `, ${to}` : ''}`,
        o.day_after ? `, ${secondDay} about ${formatLevel(o.day_after.level)}` : '',
        current ? `. ${rainText[0].toUpperCase()}${rainText.slice(1)}. ` : '. ',
        h('span', { class: 'outlook-note' }, 'Rough estimate from how this gauge has responded to similar rain before.'),
      ),
    );
  }
  if (!current) return null;
  return h(
    'p',
    { class: `outlook outlook-${o.direction}` },
    h('span', { class: 'outlook-arrow', 'aria-hidden': 'true' }, OUTLOOK_ARROW[o.direction]),
    h('span', null, head, ` From the current trend, with ${rainText}. `, h('span', { class: 'outlook-note' }, 'No level prediction for this gauge.')),
  );
}

export function daysText(pct: number): string {
  if (pct >= 99) return 'over 99%';
  if (pct <= 0.5) return 'under 1%';
  return `${pct < 10 ? pct.toFixed(1).replace(/\.0$/, '') : Math.round(pct)}%`;
}
