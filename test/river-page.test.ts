// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Gauge, SectionDetail, SectionGaugeLink } from '../src/shared/types.ts';

const PHONE = '(max-width: 599px)';
const ONE_SCREEN = '(min-width: 1280px) and (min-height: 720px)';
const CALM = '(prefers-reduced-motion: reduce)';

const m = vi.hoisted(() => {
  // Media queries the tests can flip, and observers they can count.
  class Media {
    matches = false;
    listeners = new Set<() => void>();
    addEventListener(_type: string, fn: () => void): void {
      this.listeners.add(fn);
    }
    removeEventListener(_type: string, fn: () => void): void {
      this.listeners.delete(fn);
    }
    set(matches: boolean): void {
      this.matches = matches;
      for (const fn of [...this.listeners]) fn();
    }
  }
  const media = new Map<string, Media>();
  const query = (q: string) => media.get(q) ?? (media.set(q, new Media()), media.get(q)!);
  window.matchMedia = query as never;

  const observers = new Set<object>();
  let made = 0;
  class Observer {
    constructor() {
      made++;
    }
    observe(): void {
      observers.add(this);
    }
    disconnect(): void {
      observers.delete(this);
    }
    unobserve(): void {}
  }
  for (const name of ['ResizeObserver', 'IntersectionObserver']) {
    Object.defineProperty(window, name, { configurable: true, writable: true, value: Observer });
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: Observer });
  }

  return {
    query,
    observers,
    made: () => made,
    section: vi.fn(),
    history: vi.fn(),
    rain: vi.fn(),
    weather: vi.fn(),
    offline: false,
    visible: true,
    graphs: [] as Array<{ destroy: ReturnType<typeof vi.fn>; setFill: ReturnType<typeof vi.fn>; opts: Record<string, unknown> }>,
    community: null as null | { siteKey: () => string | null; onChange: () => void },
  };
});

vi.mock('../src/client/api.ts', async (original) => ({
  ...(await original<typeof import('../src/client/api.ts')>()),
  sectionOffline: () => m.offline,
  api: {
    section: m.section,
    sections: Object.assign(vi.fn(), { invalidate: vi.fn() }),
    reports: vi.fn(async () => ({ reports: [], band: null, progress: { reports: 0, people: 0, days: 0, need: { reports: 5, people: 3, days: 2 } }, verified: false, enabled: true })),
    history: m.history,
    rain: m.rain,
    weather: m.weather,
  },
}));
vi.mock('../src/client/graph.ts', () => ({
  levelGraph: (_el: HTMLElement, _points: unknown, opts: Record<string, unknown>) => {
    const g = { destroy: vi.fn(), setFill: vi.fn(), opts };
    m.graphs.push(g);
    return g;
  },
}));
vi.mock('../src/client/community.ts', () => ({
  communityPanel: (o: NonNullable<typeof m.community>) => {
    m.community = o;
    const el = document.createElement('section');
    el.id = 'report';
    el.tabIndex = -1;
    return { el, destroy: () => undefined };
  },
}));

import type { AppCtx } from '../src/client/main.ts';
import { mountRiver } from '../src/client/pages/river.ts';

const now = Date.parse('2026-11-28T12:00:00Z');
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

interface Opts {
  level?: number;
  levelAt?: string;
  status?: SectionDetail['status'];
  min?: number;
  tomorrow?: boolean;
  at?: { lat: number; lon: number } | null;
}

function section(o: Opts = {}): SectionDetail {
  const level = o.level ?? 0.8;
  const levelAt = o.levelAt ?? ago(12 * MIN);
  const status = o.status ?? 'runnable';
  const tomorrow = o.tomorrow ? { level: 1.7, lo: 1.5, hi: 1.9 } : null;
  const gauge = {
    station_no: 'G1', name: 'Test Bridge', river: 'Test', catchment: null, lat: 56, lon: -4, level, level_at: levelAt, trend: 'rising',
    typical_low: 0.2, typical_high: 1.8, typical_status: 'typical', days_reached_pct: 40, stale: false,
    outlook: tomorrow ? { basis: 'model', direction: 'rise', tomorrow, day_after: null, rain_today_mm: 4, rain_tomorrow_mm: 9, at: levelAt } : null,
  } as Gauge;
  const link = {
    station_no: 'G1', relation: 'on-section', min_level: o.min ?? 0.5, max_level: 1.5, basis: 'manual', confidence: 'high', reason: '', calibration_url: null,
    gauge, status, status_tomorrow: tomorrow ? 'high' : null, step_tomorrow: null, levels: null, step: null,
  } as SectionGaugeLink;
  return {
    slug: 'test', name: 'Test Gorge', river: 'Test', region: 'Highlands', grade_text: '3', grade_min: 3, grade_max: 3,
    lat: o.at?.lat ?? null, lon: o.at?.lon ?? null, location_precision: null,
    status, status_basis: 'manual', status_confidence: 'high', station_no: 'G1', gauge_name: gauge.name, level, level_at: levelAt, stale: false, trend: 'rising',
    step: null, release_today: false, outlook: tomorrow ? 'rise' : null, status_tomorrow: tomorrow ? 'high' : null, step_tomorrow: null, recent: null,
    min_level: link.min_level, max_level: 1.5, tomorrow,
    length_text: null, time_text: null, character: null, put_in: null, take_out: null, source_updated: null,
    links: [link], nearby_gauges: [], source: 'guidebook', releases: [], release_note: null, dam_schedule: null, tide_ebbs: null,
  };
}

const ctx: AppCtx = { config: () => null, openChat: () => undefined, setTitle: () => undefined, previousPath: () => null };

/** Let fetches, the lazily loaded graph and the next frame finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await vi.advanceTimersByTimeAsync(20);
    await vi.dynamicImportSettled();
  }
}

let host: HTMLElement;
let page: ReturnType<typeof mountRiver> | null = null;

async function mount(d: SectionDetail): Promise<void> {
  m.section.mockResolvedValue(d);
  page = mountRiver(host, 'test', ctx);
  await settle();
}

async function wake(): Promise<void> {
  m.visible = true;
  document.dispatchEvent(new Event('visibilitychange'));
  await settle();
}

const text = (sel: string) => host.querySelector(sel)?.textContent ?? null;

beforeEach(() => {
  vi.useFakeTimers({ now });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (m.visible ? 'visible' : 'hidden') });
  for (const q of [PHONE, ONE_SCREEN, CALM]) m.query(q).matches = false;
  m.offline = false;
  m.visible = true;
  m.graphs.length = 0;
  m.community = null;
  m.section.mockReset();
  m.history.mockReset().mockImplementation(async (station: string, period: string) => ({ station_no: station, period, points: [{ t: ago(60 * MIN), v: 0.7 }, { t: ago(12 * MIN), v: 0.8 }] }));
  m.rain.mockReset().mockRejectedValue(new Error('no rain'));
  m.weather.mockReset().mockImplementation(() => new Promise(() => undefined));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  page?.destroy?.();
  page = null;
  host.remove();
  vi.useRealTimers();
});

describe('river page: keeping up to date (#69)', () => {
  it.each([false, true])('shows the caution and the open band description (phone: %s)', async (phone) => {
    m.query(PHONE).matches = phone;
    const d = section({ level: 2 });
    d.max_level = d.links[0].max_level = null;
    d.very_high_for_gauge = true;
    await mount(d);
    expect(text('.hero-pills .pill')).toBe('Runnable');
    expect(text('.hero-pills .pill + .very-high-for-gauge')).toBe('Very high for this gauge');
    expect(host.textContent).toContain('No upper limit is known for this section.');
  });

  it('fetches the section again when the page is looked at again, and shows the new reading', async () => {
    await mount(section());
    expect(text('.hero-reading .lvl-num')).toBe('0.80 m');
    expect(text('.hero-time')).toBe('12 min ago');

    // The app is put away for two hours: nothing is fetched while it is hidden.
    m.visible = false;
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(m.section).toHaveBeenCalledTimes(1);

    m.section.mockResolvedValue(section({ level: 1.6, status: 'high', levelAt: ago(5 * MIN) }));
    await wake();
    expect(m.section).toHaveBeenCalledTimes(2);
    expect(m.section).toHaveBeenLastCalledWith('test', true);
    expect(text('.hero-reading .lvl-num')).toBe('1.60 m');
    expect(text('.hero-pills .pill')).toBe('High');
    expect(text('.hero-time')).toBe('5 min ago');
  });

  it('counts the minutes on an open page, and fetches again every five', async () => {
    await mount(section());
    await vi.advanceTimersByTimeAsync(3 * MIN);
    expect(text('.hero-time')).toBe('15 min ago');
    expect(m.section).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * MIN);
    expect(m.section).toHaveBeenCalledTimes(2);
  });

  it('does not fetch again for a glance away', async () => {
    await mount(section());
    m.visible = false;
    await vi.advanceTimersByTimeAsync(20_000);
    await wake();
    expect(m.section).toHaveBeenCalledTimes(1);
  });

  it('keeps the chosen period when new data redraws the card, and leaves the graph alone when nothing changed', async () => {
    const first = section();
    await mount(first);
    const week = [...host.querySelectorAll<HTMLButtonElement>('.now-graph .seg')].find((b) => b.textContent === '7 days')!;
    week.click();
    await settle();
    expect(m.graphs).toHaveLength(2);

    // The same data again: no flicker.
    m.section.mockResolvedValue(structuredClone(first));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    await settle();
    expect(m.graphs).toHaveLength(2);

    m.section.mockResolvedValue(section({ level: 0.9 }));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    await settle();
    expect(m.graphs).toHaveLength(3);
    expect(m.history).toHaveBeenLastCalledWith('G1', 'P7D', expect.anything());
    expect(host.querySelector('.now-graph .seg[aria-pressed="true"]')?.textContent).toBe('7 days');
  });
});

describe('river page: saved copies and old readings (#70)', () => {
  it('shows a day-old saved copy as Unknown with no outlook, and says there is no connection', async () => {
    m.offline = true;
    // As the server described it when the copy was saved: current, runnable, high tomorrow.
    await mount(section({ levelAt: ago(26 * 60 * MIN), tomorrow: true }));
    expect(text('.hero-pills .pill')).toBe('Unknown');
    expect(host.querySelector('.tomorrow-tag')).toBeNull();
    expect(host.querySelector('.outlook')).toBeNull();
    expect(text('.hero-time')).toBe('Stale: last reading 26 h ago');
    const note = host.querySelector<HTMLElement>('.river-offline')!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toMatch(/^No connection\. Levels from 10:00 on Fri,? 27 Nov\.$/);
    // No outlook is drawn on from an old reading.
    expect(m.graphs.at(-1)?.opts.outlook).toBeNull();
  });

  it('gives the time alone for a copy from today, and no notice with a connection', async () => {
    m.offline = true;
    await mount(section({ tomorrow: true }));
    expect(text('.river-offline')).toBe('No connection. Levels from 11:48.');
    expect(text('.hero-pills .pill')).toBe('Runnable');
    expect(host.querySelector('.tomorrow-tag')).not.toBeNull();

    m.offline = false;
    m.section.mockResolvedValue(section({ level: 0.9 }));
    await vi.advanceTimersByTimeAsync(5 * MIN);
    await settle();
    expect(host.querySelector<HTMLElement>('.river-offline')!.hidden).toBe(true);
  });

  it('turns Unknown on an open page once the reading passes three hours, when it cannot be refreshed', async () => {
    await mount(section({ levelAt: ago(170 * MIN) }));
    expect(text('.hero-pills .pill')).toBe('Runnable');
    m.section.mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(15 * MIN);
    await settle();
    expect(text('.hero-pills .pill')).toBe('Unknown');
    expect(text('.hero-time')).toMatch(/^Stale: last reading 3 h ago$/);
  });
});

describe('river page: redrawing without leaks (#105)', () => {
  it('destroys the old graph after a report, and updates the phone pills, trend and board', async () => {
    m.query(PHONE).matches = true;
    await mount(section());
    expect(text('.phone-pills .pill')).toBe('Runnable');
    expect(text('.gauge-board .gb-pill')).toBe('Now 0.80 m');
    const before = m.observers.size;

    // The report moved the band: the same level is now too low.
    m.section.mockResolvedValue(section({ status: 'low', min: 0.9, level: 0.82 }));
    m.community!.onChange();
    await settle();
    expect(m.graphs).toHaveLength(2);
    expect(m.graphs[0].destroy).toHaveBeenCalledTimes(1);
    expect(m.graphs[1].destroy).not.toHaveBeenCalled();
    expect(text('.phone-pills .pill')).toBe('Low');
    expect(host.querySelectorAll('.phone-pills .pill')).toHaveLength(1);
    expect(text('.gauge-board .gb-pill')).toBe('Now 0.82 m');
    expect(host.querySelectorAll('.gauge-board')).toHaveLength(1);
    // The old board's observer went with it.
    expect(m.observers.size).toBe(before);
  });

  it('resizes the graph in place at the one-screen breakpoint', async () => {
    await mount(section());
    const graph = m.graphs[0];
    m.query(ONE_SCREEN).set(true);
    m.query(ONE_SCREEN).set(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(graph.setFill.mock.calls).toEqual([[true], [false]]);
    expect(graph.destroy).not.toHaveBeenCalled();
    expect(m.history).toHaveBeenCalledTimes(1);
    expect(m.rain).toHaveBeenCalledTimes(1);
  });

  it('cleans up the old layout when the phone breakpoint is crossed', async () => {
    m.query(PHONE).matches = true;
    await mount(section());
    const phone = { one: m.query(ONE_SCREEN).listeners.size, observers: m.observers.size };
    page!.destroy!();
    page = null;
    expect(m.observers.size).toBe(0);

    m.query(PHONE).matches = false;
    await mount(section());
    m.query(PHONE).set(true);
    expect(m.graphs.at(-1)!.destroy).toHaveBeenCalledTimes(1);
    await settle();
    // Exactly what a page first drawn for a phone has: nothing left over from the wide layout.
    expect(m.query(ONE_SCREEN).listeners.size).toBe(phone.one);
    expect(m.observers.size).toBe(phone.observers);

    page!.destroy!();
    page = null;
    expect(m.observers.size).toBe(0);
    expect(m.query(ONE_SCREEN).listeners.size).toBe(0);
    expect(m.query(PHONE).listeners.size).toBe(0);
    expect(m.graphs.at(-1)!.destroy).toHaveBeenCalledTimes(1);
  });

  it('attaches nothing when the forecast arrives after the page has gone', async () => {
    m.query(PHONE).matches = true;
    let arrive: (w: unknown) => void = () => undefined;
    m.weather.mockImplementation(() => new Promise((resolve) => (arrive = resolve)));
    await mount(section({ at: { lat: 56.5, lon: -4.5 } }));
    expect(m.weather).toHaveBeenCalledTimes(1);
    page!.destroy!();
    page = null;
    const made = m.made();
    arrive({ lat: 56.5, lon: -4.5, rain_past_24h_mm: 1, rain_next_24h_mm: 2, rain_next_48h_mm: 3, hours: [] });
    await settle();
    expect(m.made()).toBe(made);
    expect(m.observers.size).toBe(0);
  });

  it('gives the graph the outlook even though the rain series failed', async () => {
    await mount(section({ tomorrow: true }));
    expect(m.graphs[0].opts.rain).toBeNull();
    expect(m.graphs[0].opts.outlook).toMatchObject({ tomorrow: { level: 1.7 } });
    expect(host.querySelector('.graph-area')?.getAttribute('aria-label')).toContain('Tomorrow about 1.70 m.');
  });
});

describe('river page: phone panels and the keyboard (#96)', () => {
  const panels = () => [...host.querySelectorAll<HTMLElement>('.swipe > .panel')];
  const tabs = () => [...host.querySelectorAll<HTMLElement>('.panel-tab')];
  /** Panels 360 px wide with the stylesheet's 16 px gap, in a page with a 16 px gutter. */
  const layOut = () => {
    panels().forEach((p, i) => Object.defineProperty(p, 'offsetLeft', { configurable: true, value: 16 + i * 376 }));
    const swipe = host.querySelector<HTMLElement>('.swipe')!;
    const scrollTo = vi.fn();
    swipe.scrollTo = scrollTo as never;
    return { swipe, scrollTo };
  };
  const inert = () => panels().map((p) => p.hasAttribute('inert'));
  const stops = () => tabs().map((t) => t.tabIndex);

  beforeEach(async () => {
    m.query(PHONE).matches = true;
    await mount(section());
  });

  it('keeps off-screen panels out of reach, with one tab stop for the tabs, which come first', () => {
    expect(inert()).toEqual([false, true, true, true, true]);
    expect(stops()).toEqual([0, -1, -1, -1, -1]);
    const nav = host.querySelector('.panel-tabs')!;
    const swipe = host.querySelector('.swipe')!;
    expect(nav.compareDocumentPosition(swipe) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('scrolls to where the panel really is, gap included', () => {
    const { scrollTo } = layOut();
    tabs()[4].click();
    // Not 4 x 360 = 1440, which stops 64 px short.
    expect(scrollTo).toHaveBeenCalledWith({ left: 1504, behavior: 'smooth' });
    expect(inert()).toEqual([true, true, true, true, false]);
    expect(stops()).toEqual([-1, -1, -1, -1, 0]);
    expect(tabs().map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'false', 'false', 'false', 'true']);
  });

  it('does not glide when reduced motion is asked for', () => {
    const { scrollTo } = layOut();
    m.query(CALM).matches = true;
    tabs()[2].click();
    expect(scrollTo).toHaveBeenCalledWith({ left: 752, behavior: 'auto' });
  });

  it('moves along the tabs with the arrow keys, keeping the focus on a tab', () => {
    layOut();
    tabs()[0].focus();
    tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(tabs()[1]);
    expect(stops()).toEqual([-1, 0, -1, -1, -1]);
    tabs()[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    tabs()[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(tabs()[4]);
  });

  it('follows a swipe, but not the panels passed on the way to a pressed tab', async () => {
    const { swipe } = layOut();
    let left = 0;
    Object.defineProperty(swipe, 'scrollLeft', { configurable: true, get: () => left });
    const scrolled = async (to: number) => {
      left = to;
      swipe.dispatchEvent(new Event('scroll'));
      await vi.advanceTimersByTimeAsync(20);
    };
    // A swipe to the last panel, measured with the gap (1504 / 360 would round to the same panel
    // here, but 3 x 376 + 190 is past halfway to the fifth and 1318 / 360 rounds back to the fourth).
    await scrolled(1318);
    expect(inert()).toEqual([true, true, true, true, false]);

    tabs()[0].click();
    await scrolled(752);
    expect(inert()).toEqual([false, true, true, true, true]);
    await scrolled(0);
    swipe.dispatchEvent(new Event('touchstart'));
    await scrolled(376);
    expect(inert()).toEqual([true, false, true, true, true]);
    expect(stops()).toEqual([-1, 0, -1, -1, -1]);
  });
});

describe('river page: accessibility and copy fixes (#108)', () => {
  it('labels the now-card section rather than the status-hero div, and gives the trend arrow role="img"', async () => {
    await mount(section());
    expect(host.querySelector('.status-hero')?.hasAttribute('aria-label')).toBe(false);
    expect(host.querySelector('.now-card')?.getAttribute('aria-label')).toBe('Current status');
    const arrow = host.querySelector('.lvl-arrow');
    expect(arrow?.getAttribute('role')).toBe('img');
    expect(arrow?.getAttribute('aria-label')).toBe('rising');
  });

  it('places the SEPA outage note outside the graph role="img" container', async () => {
    m.history.mockResolvedValue({
      station_no: 'G1',
      period: 'P2D',
      points: [{ t: ago(60 * MIN), v: 0.7 }, { t: ago(12 * MIN), v: 0.8 }],
      unavailable: true,
    });
    await mount(section());
    const note = host.querySelector<HTMLElement>('.graph-note')!;
    const area = host.querySelector<HTMLElement>('.graph-area')!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain("SEPA isn't providing readings");
    expect(area.getAttribute('role')).toBe('img');
    expect(area.contains(note)).toBe(false);
  });

  it('distinguishes put-in and take-out directions links', async () => {
    const d = section();
    d.put_in = { lat: 56.5, lon: -4.5, label: 'Upper bridge' };
    d.take_out = { lat: 56.4, lon: -4.6, label: 'Lower car park' };
    await mount(d);
    const links = [...host.querySelectorAll<HTMLAnchorElement>('.place-dir')];
    expect(links.map((a) => a.getAttribute('aria-label'))).toEqual(['Directions to put-in', 'Directions to take-out']);
  });

  it('uses visually-hidden text inside weather day list items instead of aria-label on li', async () => {
    m.weather.mockResolvedValue({
      lat: 56.5,
      lon: -4.5,
      rain_past_24h_mm: 2,
      rain_next_24h_mm: 5,
      rain_next_48h_mm: 8,
      now: { temp_c: 8, wind_kmh: 12, code: 61, is_day: true },
      days: [
        { date: '2026-11-28', code: 61, max_c: 9, min_c: 4, rain_mm: 5 },
        { date: '2026-11-29', code: 3, max_c: 8, min_c: 3, rain_mm: 1 },
        { date: '2026-11-30', code: 0, max_c: 7, min_c: 1, rain_mm: 0 },
      ],
      hours: [],
    });
    await mount(section({ at: { lat: 56.5, lon: -4.5 } }));
    const items = [...host.querySelectorAll<HTMLLIElement>('.wx-day')];
    expect(items).toHaveLength(3);
    for (const li of items) {
      expect(li.hasAttribute('aria-label')).toBe(false);
      expect(li.querySelector('.visually-hidden')?.textContent).toContain('mm of rain.');
    }
  });

  it('omits leading " at " on phone trend line when trend is unknown or reading is stale', async () => {
    m.query(PHONE).matches = true;
    const d = section({ levelAt: ago(26 * 60 * MIN) });
    await mount(d);
    expect(text('.phone-trend')).toMatch(/^Test Bridge · stale: last reading /);

    page!.destroy!();
    page = null;
    host.replaceChildren();
    const u = section();
    u.links[0].gauge.trend = 'unknown';
    u.trend = 'unknown';
    await mount(u);
    expect(text('.phone-trend')).toMatch(/^Test Bridge · 12 min ago$/);
  });

  it('shows "Working ebb today." rather than "Scheduled release today." for a tidal section', async () => {
    const d = section();
    d.slug = 'falls-of-lora-tidal-rapid';
    d.release_today = true;
    d.tide_ebbs = [];
    await mount(d);
    expect(text('.release-today')).toBe('Working ebb today.');
  });
});

describe('river page: estimated band pills (#85)', () => {
  it('outlines headline pills for estimated bands on desktop and phone, and follows each gauge link basis on tabs', async () => {
    const d = section({ status: 'runnable' });
    d.status_basis = 'estimate';
    d.links[0].basis = 'duration';
    const manualGauge = { ...d.links[0].gauge, station_no: 'G2', name: 'Second Bridge' };
    d.links.push({
      ...d.links[0],
      station_no: 'G2',
      basis: 'manual',
      gauge: manualGauge,
      status: 'low',
    });
    const staleEstGauge = { ...d.links[0].gauge, station_no: 'G3', name: 'Third Bridge', stale: true };
    d.links.push({
      ...d.links[0],
      station_no: 'G3',
      basis: 'guide',
      gauge: staleEstGauge,
      status: 'unknown',
    });

    await mount(d);
    const heroPill = host.querySelector<HTMLElement>('.hero-pills .pill')!;
    expect(heroPill.classList.contains('pill-estimate')).toBe(true);
    expect(heroPill.getAttribute('title')).toMatch(/estimate/i);
    expect(heroPill.querySelector('.visually-hidden')?.textContent).toMatch(/estimate/i);

    const tabPills = [...host.querySelectorAll<HTMLElement>('.gauge-tab .pill')];
    expect(tabPills).toHaveLength(3);
    expect(tabPills[0].classList.contains('pill-estimate')).toBe(true); // duration estimate, runnable
    expect(tabPills[1].classList.contains('pill-estimate')).toBe(false); // manual, low
    expect(tabPills[2].classList.contains('pill-estimate')).toBe(false); // guide estimate, but unknown

    page!.destroy!();
    page = null;
    host.replaceChildren();
    m.query(PHONE).matches = true;
    await mount(d);
    expect(host.querySelector('.phone-pills .pill')?.classList.contains('pill-estimate')).toBe(true);
  });
});
