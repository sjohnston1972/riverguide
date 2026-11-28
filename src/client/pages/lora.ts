// Falls of Lora: the tidal rapid at Connel, predicted from SEPA's Oban tide gauge.
// A date filter narrows the list: quick ranges (?when=weekends) or one day (?date=2026-10-18).

import type { LoraEbb, LoraOverview } from '../../shared/types.ts';
import { api } from '../api.ts';
import { errorBox, skeletonLines } from '../components.ts';
import { clear, h } from '../dom.ts';
import type { AppCtx, Page } from '../main.ts';
import { replaceUrl, type Route } from '../router.ts';
import { ebbDayKey, ebbRow, ebbTimeline, FALLS_INFO_URL, ukClockTime } from '../schedule.ts';

const ext = (href: string, text: string) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
const LORA_SLUG = 'falls-of-lora-tidal-rapid';
const DAY = 86_400_000;

type When = 'all' | 'week' | 'weekends' | 'month' | 'next-month';
const WHEN_LABEL: Record<When, string> = { all: 'Any time', week: 'Next 7 days', weekends: 'Weekends', month: 'This month', 'next-month': 'Next month' };

const ukKey = (t: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(t));
const longDay = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'Europe/London' });

/** Validate YYYY-MM-DD by round-tripping through UTC so impossible dates like 2026-99-99 or 2026-02-30 are rejected. */
export function validIsoDate(s: string | null): string | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12));
  if (!Number.isFinite(dt.getTime())) return null;
  return dt.toISOString().slice(0, 10) === s ? s : null;
}

export type LoraDayOutcome =
  | { kind: 'ebbs'; ebbs: LoraEbb[] }
  | { kind: 'finished'; finished: LoraEbb[] }
  | { kind: 'before'; from: string; to: string }
  | { kind: 'after'; from: string; to: string }
  | { kind: 'small' };

/** Classify a picked UK calendar date against the forecast window and today's finished ebbs. */
export function classifyLoraDay(data: LoraOverview, day: string, now = Date.now()): LoraDayOutcome {
  const from = data.from || ukKey(now);
  const to = data.to || (data.ebbs.length ? ebbDayKey(data.ebbs[data.ebbs.length - 1]) : from);
  if (day < from) return { kind: 'before', from, to };
  if (day > to) return { kind: 'after', from, to };
  const onDay = data.ebbs.filter((e) => ebbDayKey(e) === day);
  const upcoming = onDay.filter((e) => Date.parse(e.ebb_end) > now);
  if (upcoming.length) return { kind: 'ebbs', ebbs: upcoming };
  const finished = [
    ...(day === from ? (data.earlier_today ?? []) : []),
    ...onDay.filter((e) => Date.parse(e.ebb_end) <= now),
  ];
  if (finished.length) return { kind: 'finished', finished };
  return { kind: 'small' };
}

function addMonths(key: string, n: number): string {
  const [y, m] = key.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

/** Whether an ebb (by its UK date, YYYY-MM-DD) falls in a quick range. */
function inRange(when: When, day: string, today: string): boolean {
  switch (when) {
    case 'all':
      return true;
    case 'week':
      return day < ukKey(Date.parse(`${today}T12:00:00Z`) + 7 * DAY);
    case 'weekends': {
      const dow = new Date(`${day}T12:00:00Z`).getUTCDay();
      return dow === 0 || dow === 6;
    }
    case 'month':
      return day.slice(0, 7) === today.slice(0, 7);
    case 'next-month':
      return day.slice(0, 7) === addMonths(today, 1);
  }
}

export function mountLora(container: HTMLElement, route: Route, ctx: AppCtx): Page {
  ctx.setTitle('Falls of Lora');
  let when: When = 'all';
  let date: string | null = null;
  let showDark = false;
  let data: LoraOverview | null = null;
  readQuery(route.search);

  function readQuery(search: string): void {
    const q = new URLSearchParams(search);
    const w = q.get('when') as When | null;
    date = validIsoDate(q.get('date'));
    when = !date && w && w in WHEN_LABEL ? w : 'all';
  }

  const filterBar = h('div', { class: 'filter-bar', role: 'group', 'aria-label': 'Filter by date' });
  const dateInput = h('input', { type: 'date', class: 'date-input', 'aria-label': 'Pick a date' });
  dateInput.addEventListener('change', () => setFilter('all', validIsoDate(dateInput.value)));

  const body = h('div', { class: 'sched-body' }, skeletonLines(6));
  container.append(
    h(
      'div',
      { class: 'wrap sched-page' },
      h('h1', null, 'Falls of Lora'),
      h(
        'p',
        { class: 'sched-lede' },
        'The tidal rapid under Connel Bridge runs on the ebb, as Loch Etive empties into the sea. It works on big tides: an Oban tidal range over 3.2 m, and big over 3.5 m. ',
        h('a', { href: `/river/${LORA_SLUG}` }, 'Section details'),
        '.',
      ),
      filterBar,
      body,
      h(
        'p',
        { class: 'source muted' },
        'Oban high and low water are predicted by River Guide from SEPA’s Oban tide gauge (usually within 10 minutes, and within 30 minutes nine times in ten), with ranges scaled to match published tide tables. Ebb timings at Connel follow ',
        ext(FALLS_INFO_URL, 'fallsoflora.info'),
        ': the ebb starts about 2 h 10 min after high water at Oban, the main wave forms about two hours later, and the flow reverses about 2 h 50 min after low water. Low pressure or strong south-westerly winds can raise the tide by up to half a metre and spoil the wave. Not for navigation.',
      ),
    ),
  );

  let destroyed = false;
  const load = () => {
    api
      .lora()
      .then((d) => {
        if (destroyed) return;
        data = d;
        render();
      })
      .catch((e: Error) => {
        if (destroyed) return;
        clear(body);
        body.append(errorBox(`Couldn’t load the tide predictions. ${e.message}`, load));
      });
  };

  function setFilter(w: When, d: string | null): void {
    when = w;
    date = d;
    replaceUrl(date ? `/falls-of-lora?date=${date}` : when !== 'all' ? `/falls-of-lora?when=${when}` : '/falls-of-lora');
    render();
  }

  function renderFilter(today: string, last: string): void {
    const chips = (Object.keys(WHEN_LABEL) as When[]).map((w) => {
      const b = h('button', { type: 'button', class: 'filter-chip', 'aria-pressed': String(!date && when === w) }, WHEN_LABEL[w]);
      b.addEventListener('click', () => setFilter(w, null));
      return b;
    });
    dateInput.min = today;
    dateInput.max = last;
    dateInput.value = date ?? '';
    const picker = h('label', { class: `date-field${date ? ' is-set' : ''}` }, h('span', { class: 'date-field-label' }, 'On'), dateInput);
    filterBar.replaceChildren(...chips, picker);
  }

  function render(): void {
    if (!data) return;
    clear(body);
    const now = Date.now();
    const today = data.from || ukKey(now);
    const last = data.to || (data.ebbs.length ? ebbDayKey(data.ebbs[data.ebbs.length - 1]) : today);
    renderFilter(today, last);

    if (date) {
      body.append(dayView(data, date, now));
      return;
    }

    const upcoming = data.ebbs.filter((e) => Date.parse(e.ebb_end) > now);
    const daylight = upcoming.filter((e) => e.daylight);
    const next = when === 'all' ? (daylight[0] ?? null) : null;
    if (when === 'all') {
      if (next) body.append(nextCard(next, 'Next daylight ebb'));
      else body.append(h('p', { class: 'notice' }, 'No working daylight ebbs in the next two months.'));
    }

    const pool = (showDark ? upcoming : daylight).filter((e) => e !== next && inRange(when, ebbDayKey(e), today));
    const darkInRange = upcoming.filter((e) => !e.daylight && inRange(when, ebbDayKey(e), today)).length;
    const toggle = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(showDark) }, showDark ? 'Hide after-dark ebbs' : `Show after-dark ebbs (${darkInRange})`);
    toggle.addEventListener('click', () => {
      showDark = !showDark;
      render();
    });
    const title = when === 'all' ? 'Next two months' : when === 'month' ? `This month (${monthFmt.format(new Date())})` : when === 'next-month' ? `Next month (${monthFmt.format(new Date(Date.parse(`${addMonths(today, 1)}-15T12:00:00Z`)))})` : WHEN_LABEL[when];
    body.append(
      h(
        'section',
        { class: 'sched-card' },
        h('div', { class: 'sched-card-head' }, h('h2', null, title), darkInRange ? toggle : null),
        pool.length ? h('ul', { class: 'sched-list' }, groupByMonth(pool)) : h('p', { class: 'muted' }, 'No working ebbs in this range.'),
        when === 'next-month' && last < `${addMonths(today, 1)}-28`
          ? h('p', { class: 'muted sched-note' }, `Predictions run two months ahead, to ${longDay.format(new Date(`${last}T12:00:00Z`))}.`)
          : null,
      ),
    );
  }

  /** One day: each working ebb with its full timeline, or why none are left and the nearest ones. */
  function dayView(overview: LoraOverview, day: string, now: number): HTMLElement {
    const label = longDay.format(new Date(`${day}T12:00:00Z`));
    const outcome = classifyLoraDay(overview, day, now);
    if (outcome.kind === 'ebbs') {
      return h(
        'div',
        { class: 'sched-body' },
        outcome.ebbs.map((e) => nextCard(e, `${label}${e.daylight ? '' : ', after dark'}`)),
      );
    }
    const upcoming = overview.ebbs.filter((e) => Date.parse(e.ebb_end) > now);
    const before = [...upcoming].reverse().find((e) => e.daylight && ebbDayKey(e) < day);
    const after = upcoming.find((e) => e.daylight && ebbDayKey(e) > day);
    let msg: string;
    if (outcome.kind === 'before') {
      msg = `That date is outside the forecast. Predictions run from today to ${longDay.format(new Date(`${outcome.to}T12:00:00Z`))}.`;
    } else if (outcome.kind === 'after') {
      msg = `That date is outside the forecast. Predictions run two months ahead, to ${longDay.format(new Date(`${outcome.to}T12:00:00Z`))}.`;
    } else if (outcome.kind === 'finished') {
      const ended = ukClockTime(outcome.finished[outcome.finished.length - 1].ebb_end);
      msg =
        outcome.finished.length > 1
          ? `Today’s working ebbs have already finished (the last ended at ${ended}).`
          : `Today’s working ebb has already finished (ended at ${ended}).`;
    } else {
      msg = 'The tide isn’t big enough for the Falls to work on this day.';
    }
    const nearest = [before, after].filter((e): e is LoraEbb => !!e);
    return h(
      'section',
      { class: 'sched-card' },
      h('div', { class: 'sched-card-head' }, h('h2', null, label)),
      h('p', null, msg),
      nearest.length ? h('p', { class: 'sched-label' }, before ? 'Nearest daylight ebbs' : 'Next daylight ebb') : null,
      nearest.length ? h('ul', { class: 'sched-list' }, nearest.map((e) => ebbRow(e, now))) : null,
    );
  }

  function nextCard(e: LoraEbb, label: string): HTMLElement {
    return h(
      'section',
      { class: 'sched-card sched-hero', 'aria-label': label },
      h('p', { class: 'sched-label' }, label),
      h('ul', { class: 'sched-list sched-next' }, ebbRow(e)),
      ebbTimeline(e),
    );
  }

  load();
  return {
    update(next) {
      if (next.name !== 'lora') return false;
      readQuery(next.search);
      render();
      return true;
    },
    destroy: () => {
      destroyed = true;
    },
  };
}

/** Rows with a month heading whenever the month changes. */
function groupByMonth(ebbs: LoraEbb[]): HTMLElement[] {
  const out: HTMLElement[] = [];
  let month = '';
  for (const e of ebbs) {
    const m = ebbDayKey(e).slice(0, 7);
    if (m !== month) {
      month = m;
      out.push(h('li', { class: 'sched-month', 'aria-hidden': 'true' }, monthFmt.format(new Date(e.main_wave))));
    }
    out.push(ebbRow(e));
  }
  return out;
}
