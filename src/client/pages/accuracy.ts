// Accuracy: how close the level forecast came to what the rivers did. Each morning's forecast for
// the next two days against the level at 10:00 on those days, or the day's peak (worker/accuracy.ts).
// ?against=peak switches the comparison; ?gauge=<station> opens one gauge.

import type { AccuracyLead, AccuracyStats, AccuracyTarget, ForecastAccuracy, GaugeAccuracy } from '../../shared/types.ts';
import { api } from '../api.ts';
import { errorBox, skeletonLines } from '../components.ts';
import { dayChart, dayLabel, svgEl } from '../daychart.ts';
import { clear, h } from '../dom.ts';
import { formatLevel, normalize } from '../labels.ts';
import type { AppCtx, Page } from '../main.ts';
import { replaceUrl, type Route } from '../router.ts';

type GaugeRow = ForecastAccuracy['gauges'][number];

const LEAD_LABEL: Record<AccuracyLead, string> = { t1: '1 day ahead', t2: '2 days ahead' };
const LEADS: AccuracyLead[] = ['t1', 't2'];
const TARGET_LABEL: Record<AccuracyTarget, string> = { ten: 'Level at 10am', peak: 'Day’s highest level' };
const ACTUAL_LABEL: Record<AccuracyTarget, string> = { ten: 'Actual at 10am', peak: 'Actual highest' };
const TARGET_NOTE: Record<AccuracyTarget, string> = {
  ten: 'The forecast is of each day’s highest level, which can come at any hour. So it tends to sit above the level at 10am, most of all on wet days.',
  peak: 'The highest level from 9am on the day to 9am the next: this is what the forecast is trying to predict. SEPA publishes it about two days later.',
};
/** Heat bands by the size of the miss (m): green for the closest, through yellow, to red for over 40 cm. */
const HEAT_TO = [0.05, 0.1, 0.2, 0.4];
/** 1 (green) to 5 (red); judged on whole centimetres, as misses are shown. */
export function heatBand(miss: number): number {
  const cm = Math.round(Math.abs(miss) * 100);
  const i = HEAT_TO.findIndex((to) => cm <= Math.round(to * 100));
  return (i < 0 ? HEAT_TO.length : i) + 1;
}
const heatClass = (miss: number) => `heat-${heatBand(miss)}`;

function heatKey(): HTMLElement {
  const names = [...HEAT_TO.map((to) => `${Math.round(to * 100)} cm`), 'more'];
  return h(
    'p',
    { class: 'heat-key' },
    h('span', null, 'Out by up to'),
    names.map((name, i) => h('span', null, h('i', { class: `heat-${i + 1}` }), name)),
  );
}

/** A lean smaller than this (m) is not worth mentioning. */
const EVEN_M = 0.02;
const ROWS_SHOWN = 12;

const pct = (v: number) => `${Math.round(v * 100)}%`;
/** "7 cm", "under 1 cm", "1.24 m". */
export function missText(m: number): string {
  const size = Math.abs(m);
  if (size < 0.005) return 'under 1 cm';
  return size < 0.995 ? `${Math.max(1, Math.round(size * 100))} cm` : `${size.toFixed(2)} m`;
}
/** "12 cm too high", "spot on": a forecast minus the actual level. */
export const missPhrase = (m: number) => (Math.abs(m) < 0.005 ? 'spot on' : `${missText(m)} too ${m > 0 ? 'high' : 'low'}`);
/** The difference between two levels as they are shown (to the centimetre), so the sum adds up on the page. */
export const shownMiss = (forecast: number, actual: number) => Number(forecast.toFixed(2)) - Number(actual.toFixed(2));
const leanText = (bias: number) => (Math.abs(bias) < EVEN_M ? 'Neither way' : `${missText(bias)} ${bias > 0 ? 'high' : 'low'}`);
const gaugeName = (g: Pick<GaugeRow, 'name' | 'river'>) => (g.river && !normalize(g.name).includes(normalize(g.river)) ? `${g.river} at ${g.name}` : g.name);

function segmented<T extends string>(label: string, options: Array<[T, string]>, value: T, onPick: (v: T) => void): HTMLElement {
  const buttons = options.map(([key, text]) => {
    const b = h('button', { type: 'button', class: 'filter-chip', 'aria-pressed': String(key === value) }, text);
    b.addEventListener('click', () => {
      for (const other of buttons) other.setAttribute('aria-pressed', String(other === b));
      onPick(key);
    });
    return b;
  });
  return h('div', { class: 'acc-choice', role: 'group', 'aria-label': label }, h('span', { class: 'acc-choice-label', 'aria-hidden': 'true' }, label), buttons);
}

function summaryCard(lead: AccuracyLead, s: AccuracyStats | null): HTMLElement {
  if (!s) return h('section', { class: 'sched-card' }, h('h2', null, LEAD_LABEL[lead]), h('p', { class: 'muted' }, 'Nothing checked yet.'));
  const part = (cls: string, share: number) => (share > 0 ? h('span', { class: cls, style: `flex-grow:${share}` }) : null);
  const key = (cls: string, share: number, text: string) => h('li', null, h('i', { class: cls }), h('strong', null, pct(share)), ` ${text}`);
  return h(
    'section',
    { class: 'sched-card acc-card' },
    h('h2', null, LEAD_LABEL[lead]),
    h('p', { class: 'acc-big' }, h('strong', { class: `heat-cell ${heatClass(s.miss)}` }, missText(s.miss)), ' typical miss'),
    h('div', { class: 'acc-split', 'aria-hidden': 'true' }, part('acc-high', s.high), part('acc-close', s.close), part('acc-low', s.low)),
    h('ul', { class: 'acc-key' }, key('acc-high', s.high, '▲ too high'), key('acc-close', s.close, 'within 10 cm'), key('acc-low', s.low, '▼ too low')),
    h('p', { class: 'muted' }, `The river landed inside the likely range ${pct(s.inside)} of the time (the aim is 80%).`),
    h('p', { class: 'muted' }, `The forecast beat simply saying “no change” ${pct(s.beat_same)} of the time.`),
    h('p', { class: 'muted acc-n' }, `${s.n.toLocaleString('en-GB')} forecasts checked`),
  );
}

function trendChart(data: ForecastAccuracy, lead: AccuracyLead, target: AccuracyTarget) {
  const points = data.daily.flatMap((d) => (d.miss[lead][target] != null && d.same[lead][target] != null ? [{ day: d.day, miss: d.miss[lead][target], same: d.same[lead][target] }] : []));
  if (points.length < 2) return null;
  return dayChart({
    days: points.map((p) => p.day),
    min: 0,
    max: Math.max(0.05, ...points.flatMap((p) => [p.miss, p.same])),
    tick: (v) => `${Math.round(v * 100)} cm`,
    label: `Typical miss across all gauges for each day, ${LEAD_LABEL[lead]}.`,
    readout: (i) => `${dayLabel(points[i].day)}: typical miss ${missText(points[i].miss)}, against ${missText(points[i].same)} for “no change”`,
    draw: (svg, x, y, box) => {
      for (const day of data.method_changes) {
        const i = points.findIndex((p) => p.day >= day);
        if (i <= 0) continue;
        const at = x(i) - box.slot / 2;
        const left = at > (box.left + box.right) / 2;
        svg.append(
          svgEl('path', { class: 'acc-change', d: `M${at},${box.top}V${box.bottom}` }),
          svgEl('text', { class: 'daychart-tick', x: at + (left ? -6 : 6), y: box.top + 10, 'text-anchor': left ? 'end' : 'start' }, 'Forecast method updated'),
        );
      }
      svg.append(svgEl('path', { class: 'acc-same', d: `M${points.map((p, i) => `${x(i)},${y(p.same)}`).join('L')}` }));
      // The line takes the colour of the height it is at: one gradient up the chart, a hard step at each band.
      const top = Math.max(HEAT_TO[HEAT_TO.length - 1] + 0.01, ...points.map((p) => p.miss));
      const gradient = svgEl('linearGradient', { id: 'acc-heat', gradientUnits: 'userSpaceOnUse', x1: 0, x2: 0, y1: y(0), y2: y(top) });
      [0, ...HEAT_TO].forEach((from, i) => {
        const to = HEAT_TO[i] ?? top;
        for (const at of [from, to]) gradient.append(svgEl('stop', { class: `heat-${i + 1}`, offset: at / top }));
      });
      svg.append(gradient);
      svg.append(svgEl('path', { class: 'acc-line', d: `M${points.map((p, i) => `${x(i)},${y(p.miss)}`).join('L')}` }));
      const last = points.length - 1;
      svg.append(svgEl('circle', { class: `acc-end ${heatClass(points[last].miss)}`, cx: x(last), cy: y(points[last].miss), r: 4 }));
    },
  });
}

function gaugeChart(g: GaugeAccuracy, lead: AccuracyLead, target: AccuracyTarget) {
  const days = g.days.flatMap((d) => (d[lead] && d[target] != null ? [{ day: d.day, forecast: d[lead], actual: d[target] }] : []));
  if (!days.length) return null;
  const all = days.flatMap((d) => [d.forecast.lo, d.forecast.hi, d.forecast.level, d.actual]);
  const chart = dayChart({
    days: days.map((d) => d.day),
    min: Math.min(...all),
    max: Math.max(...all),
    tick: (v, step) => `${v.toFixed(step < 0.1 ? 2 : 1)} m`,
    label: `Forecast and actual level each day, ${LEAD_LABEL[lead]}.`,
    readout: (i) => `${dayLabel(days[i].day)}: forecast ${formatLevel(days[i].forecast.level)}, actual ${formatLevel(days[i].actual)}: ${missPhrase(shownMiss(days[i].forecast.level, days[i].actual))}`,
    draw: (svg, x, y, box) => {
      const w = Math.min(14, Math.max(3, box.slot * 0.6));
      const r = Math.min(4.5, Math.max(2.5, box.slot * 0.28));
      days.forEach((d, i) => {
        const heat = heatClass(shownMiss(d.forecast.level, d.actual));
        svg.append(
          svgEl('rect', { class: 'acc-range', x: x(i) - w / 2, y: y(d.forecast.hi), width: w, height: Math.max(1, y(d.forecast.lo) - y(d.forecast.hi)), rx: 2 }),
          svgEl('path', { class: `acc-gap ${heat}`, d: `M${x(i)},${y(d.forecast.level)}V${y(d.actual)}` }),
          svgEl('circle', { class: `acc-forecast ${heat}`, cx: x(i), cy: y(d.forecast.level), r }),
          svgEl('circle', { class: 'acc-actual', cx: x(i), cy: y(d.actual), r }),
        );
      });
    },
  });
  const table = h(
    'details',
    { class: 'acc-figures' },
    h('summary', null, 'Show the figures'),
    h(
      'div',
      { class: 'acc-scroll' },
      h(
        'table',
        { class: 'acc-table' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Day'), h('th', { scope: 'col' }, 'Forecast'), h('th', { scope: 'col' }, ACTUAL_LABEL[target]), h('th', { scope: 'col' }, 'Forecast was'))),
        h('tbody', null, [...days].reverse().map((d) => h('tr', null, h('th', { scope: 'row' }, dayLabel(d.day)), h('td', null, formatLevel(d.forecast.level)), h('td', null, formatLevel(d.actual)), h('td', null, h('span', { class: `heat-cell ${heatClass(shownMiss(d.forecast.level, d.actual))}` }, missPhrase(shownMiss(d.forecast.level, d.actual))))))),
      ),
    ),
  );
  return { ...chart, table };
}

export function mountAccuracy(container: HTMLElement, route: Route, ctx: AppCtx): Page {
  ctx.setTitle('Forecast accuracy');
  const params = new URLSearchParams(route.search);
  let target: AccuracyTarget = params.get('against') === 'peak' ? 'peak' : 'ten';
  let lead: AccuracyLead = params.get('ahead') === '2' ? 't2' : 't1';
  let station = params.get('gauge');
  let data: ForecastAccuracy | null = null;
  let showAll = false;
  let query = '';
  let destroyed = false;
  let stopTrend = () => {};
  let stopGauge = () => {};

  const note = h('p', { class: 'acc-note muted' });
  const cards = h('div', { class: 'sched-grid acc-cards' }, skeletonLines(6));
  const trendBox = h('div', { class: 'acc-plot' });
  const gaugeBox = h('div', { class: 'acc-plot' });
  const gaugeTitle = h('h2', { id: 'acc-gauge' });
  const tableBox = h('div');
  const search = h('input', { type: 'search', class: 'search-input', placeholder: 'Find a river or gauge', 'aria-label': 'Find a river or gauge' });
  search.addEventListener('input', () => {
    query = normalize(search.value);
    renderTable();
  });
  const body = h(
    'div',
    { class: 'sched-body', hidden: true },
    segmented('How far ahead', LEADS.map((l): [AccuracyLead, string] => [l, LEAD_LABEL[l]]), lead, (v) => {
      lead = v;
      saveUrl();
      renderTrend();
      void renderGauge();
      renderTable();
    }),
    h('section', { class: 'sched-card' }, h('h2', null, 'All gauges, day by day'), h('p', { class: 'muted' }, 'The typical miss for each day. Wet spells are harder, so compare it with the dashed line: how far out “no change since the morning” would have been. Lower is better.'), trendBox),
    h('section', { class: 'sched-card acc-gauge' }, gaugeTitle, gaugeBox),
    h('section', { class: 'sched-card' }, h('h2', null, 'Every gauge'), h('p', { class: 'muted' }, 'Biggest typical miss first. Pick one to see it day by day.'), search, tableBox),
  );
  const problem = h('div');
  container.append(
    h(
      'div',
      { class: 'wrap sched-page acc-page' },
      h('h1', null, 'Forecast accuracy'),
      h('p', { class: 'sched-lede' }, 'Every morning River Guide saves its level forecast for the next two days, then checks it against what each river did. These are the results for the last 30 days.'),
      segmented('Check against', (['ten', 'peak'] as const).map((t): [AccuracyTarget, string] => [t, TARGET_LABEL[t]]), target, (v) => {
        target = v;
        saveUrl();
        render();
      }),
      note,
      heatKey(),
      problem,
      cards,
      body,
      h('p', { class: 'source muted' }, 'Forecasts are the ones shown on the site at about 7:20am. Actual levels are SEPA’s. Only gauges with a forecast in metres are included.'),
    ),
  );

  function saveUrl(): void {
    const q = new URLSearchParams();
    if (target === 'peak') q.set('against', 'peak');
    if (lead === 't2') q.set('ahead', '2');
    if (station) q.set('gauge', station);
    replaceUrl(`/accuracy${q.size ? `?${q}` : ''}`);
  }

  /** Gauges with figures for this view, biggest miss first. */
  const ranked = () => (data?.gauges ?? []).filter((g) => g[lead][target]).sort((a, b) => b[lead][target]!.miss - a[lead][target]!.miss);

  function renderTrend(): void {
    stopTrend();
    const c = trendChart(data!, lead, target);
    stopTrend = c?.destroy ?? (() => {});
    if (!c) {
      trendBox.replaceChildren(h('p', { class: 'muted' }, 'Not enough days checked yet.'));
      return;
    }
    trendBox.replaceChildren(
      h('p', { class: 'acc-legend' }, h('span', null, h('i', { class: 'k-miss' }), 'Forecast'), h('span', null, h('i', { class: 'k-same' }), '“No change”')),
      c.el,
    );
  }

  let gaugeRequest = 0;
  async function renderGauge(): Promise<void> {
    const mine = ++gaugeRequest;
    const row = data!.gauges.find((g) => g.station_no === station) ?? ranked()[0];
    stopGauge();
    stopGauge = () => {};
    if (!row) {
      gaugeTitle.textContent = 'Day by day';
      gaugeBox.replaceChildren(h('p', { class: 'muted' }, 'Nothing checked yet.'));
      return;
    }
    gaugeTitle.textContent = gaugeName(row);
    try {
      const g = await api.gaugeAccuracy(row.station_no);
      if (destroyed || mine !== gaugeRequest) return;
      const c = gaugeChart(g, lead, target);
      if (!c) {
        gaugeBox.replaceChildren(h('p', { class: 'muted' }, 'Nothing checked yet for this gauge.'));
        return;
      }
      stopGauge = c.destroy;
      gaugeBox.replaceChildren(
        h(
          'p',
          { class: 'acc-legend' },
          h('span', null, h('i', { class: 'k-forecast' }), 'Forecast'),
          h('span', null, h('i', { class: 'k-actual' }), ACTUAL_LABEL[target]),
          h('span', null, h('i', { class: 'k-range' }), 'Likely range'),
        ),
        heatKey(),
        c.el,
        c.table,
      );
    } catch (e) {
      if (destroyed || mine !== gaugeRequest) return;
      gaugeBox.replaceChildren(errorBox(`Couldn’t load this gauge. ${(e as Error).message}`, () => void renderGauge()));
    }
  }

  function renderTable(): void {
    const rows = ranked().filter((g) => !query || normalize(`${g.river ?? ''} ${g.name}`).includes(query));
    const shown = showAll || query ? rows : rows.slice(0, ROWS_SHOWN);
    const missCell = (g: GaugeRow, l: AccuracyLead) => h('td', null, g[l][target] ? h('span', { class: `heat-cell ${heatClass(g[l][target]!.miss)}` }, missText(g[l][target]!.miss)) : '–');
    const pick = (g: GaugeRow) => () => {
      station = g.station_no;
      saveUrl();
      void renderGauge();
      gaugeTitle.scrollIntoView({ block: 'center' });
      gaugeTitle.setAttribute('tabindex', '-1');
      gaugeTitle.focus({ preventScroll: true });
    };
    tableBox.replaceChildren(
      rows.length
        ? h(
            'div',
            { class: 'acc-scroll' },
            h(
              'table',
              { class: 'acc-table' },
              h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Gauge'), LEADS.map((l) => h('th', { scope: 'col' }, LEAD_LABEL[l])), h('th', { scope: 'col' }, 'Leans'))),
              h('tbody', null, shown.map((g) => h('tr', null, h('th', { scope: 'row' }, h('button', { type: 'button', class: 'link-btn', onclick: pick(g) }, gaugeName(g))), LEADS.map((l) => missCell(g, l)), h('td', null, leanText(g[lead][target]!.bias))))),
            ),
          )
        : h('p', { class: 'muted' }, 'No gauge matches that.'),
    );
    if (shown.length < rows.length) {
      tableBox.append(
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => {
          showAll = true;
          renderTable();
        } }, `Show all ${rows.length} gauges`),
      );
    }
  }

  function render(): void {
    note.textContent = TARGET_NOTE[target];
    if (!data) return;
    cards.replaceChildren(...LEADS.map((l) => summaryCard(l, data!.totals[l][target])));
    body.hidden = false;
    renderTrend();
    void renderGauge();
    renderTable();
  }

  const load = () => {
    clear(problem);
    api
      .forecastAccuracy()
      .then((d) => {
        if (destroyed) return;
        data = d;
        render();
      })
      .catch((e: Error) => {
        if (destroyed) return;
        clear(cards);
        problem.replaceChildren(errorBox(`Couldn’t load the accuracy figures. ${e.message}`, load));
      });
  };
  render();
  load();
  return {
    destroy: () => {
      destroyed = true;
      stopTrend();
      stopGauge();
    },
  };
}
