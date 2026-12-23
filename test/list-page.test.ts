// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SectionSummary } from '../src/shared/types.ts';

const m = vi.hoisted(() => ({
  sections: vi.fn(),
  createSectionsMap: vi.fn(),
  offline: false,
  visible: true,
}));

vi.mock('../src/client/api.ts', async (original) => ({
  ...(await original<typeof import('../src/client/api.ts')>()),
  sectionsOffline: () => m.offline,
  api: { sections: m.sections },
}));
vi.mock('../src/client/mapview.ts', () => ({
  createSectionsMap: m.createSectionsMap,
}));

import type { AppCtx, Page } from '../src/client/main.ts';
import { mountList } from '../src/client/pages/list.ts';
import { L } from '../src/client/maplib.ts';

const now = Date.parse('2026-11-28T12:00:00Z');
const MIN = 60_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const summary = (over: Partial<SectionSummary> = {}): SectionSummary => ({
  slug: 'test', name: 'Test Gorge', river: 'Test', region: 'West Highlands', grade_text: '3', grade_min: 3, grade_max: 3, lat: null, lon: null, location_precision: null,
  status: 'runnable', status_basis: 'manual', status_confidence: 'high', station_no: 'G1', gauge_name: 'Test Bridge', level: 0.8, level_at: ago(12 * MIN), stale: false, trend: 'rising',
  step: null, release_today: false, outlook: 'rise', status_tomorrow: 'high', step_tomorrow: null, recent: null, min_level: 0.5, max_level: 1.5, tomorrow: { level: 1.7, lo: 1.5, hi: 1.9 },
  ...over,
});

const ctx: AppCtx = { config: () => null, openChat: () => undefined, setTitle: () => undefined, previousPath: () => null };
let host: HTMLElement;
let page: Page | null = null;

async function mount(sections: SectionSummary[]): Promise<void> {
  m.sections.mockResolvedValue(sections);
  page = mountList(host, { name: 'list', search: '' }, ctx);
  await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => {
  vi.useFakeTimers({ now });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (m.visible ? 'visible' : 'hidden') });
  m.offline = false;
  m.visible = true;
  m.sections.mockReset();
  m.createSectionsMap.mockReset();
  localStorage.clear();
  window.dispatchEvent(new StorageEvent('storage', { key: 'rg:favourites' }));
  host = document.createElement('div');
  document.body.append(host);
});

afterEach(() => {
  page?.destroy?.();
  page = null;
  host.remove();
  vi.useRealTimers();
});

describe('river list', () => {
  it('shows a day-old saved copy as Unknown and old, with the day its levels are from', async () => {
    m.offline = true;
    // As the server described it when the copy was saved.
    await mount([summary({ level_at: ago(26 * 60 * MIN) })]);
    expect(host.querySelector('.river-row .pill')?.textContent).toBe('Unknown');
    expect(host.querySelector('.river-row')?.classList.contains('st-unknown')).toBe(true);
    expect(host.querySelector('.tomorrow-tag')).toBeNull();
    expect(host.querySelector('.lvl-stale-tag')).not.toBeNull();
    const sub = host.querySelector<HTMLElement>('.headline-sub')!;
    expect(sub.hidden).toBe(false);
    expect(sub.textContent).toMatch(/^No connection; showing levels from 10:00 on Fri,? 27 Nov\.$/);
  });

  it('leaves current readings as the server gave them', async () => {
    await mount([summary()]);
    expect(host.querySelector('.river-row .pill')?.textContent).toBe('Runnable');
    expect(host.querySelector('.tomorrow-tag')).not.toBeNull();
    expect(host.querySelector<HTMLElement>('.headline-sub')!.hidden).toBe(true);
  });

  it("says when SEPA's gauges have stopped updating, and from when the levels are", async () => {
    const at = (min: number, slug: string) => summary({ slug, name: slug, level_at: ago(min * MIN) });
    await mount([at(95, 'a'), at(110, 'b'), at(100, 'c'), summary({ slug: 'none', name: 'No gauge', station_no: null, level: null, level_at: null })]);
    const sub = host.querySelector<HTMLElement>('.headline-sub')!;
    expect(sub.hidden).toBe(false);
    expect(sub.textContent).toMatch(/^SEPA's gauges aren't updating just now; showing levels from 10:25\.$/);
    // Back again at the next refresh.
    m.sections.mockResolvedValue([at(-5, 'a'), at(-5, 'b'), at(-5, 'c')]);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(sub.hidden).toBe(true);
  });

  it("doesn't blame SEPA when only a few gauges are behind", async () => {
    await mount([summary({ level_at: ago(300 * MIN) }), summary({ slug: 'b' }), summary({ slug: 'c' })]);
    expect(host.querySelector<HTMLElement>('.headline-sub')!.hidden).toBe(true);
  });

  it('dates the levels from the gauges that stopped when a few still get through', async () => {
    await mount([summary({ level_at: ago(5 * MIN) }), summary({ slug: 'b', level_at: ago(120 * MIN) }), summary({ slug: 'c', level_at: ago(120 * MIN) })]);
    expect(host.querySelector('.headline-sub')!.textContent).toMatch(/^SEPA's gauges aren't updating just now; showing levels from 10:00\.$/);
  });

  it('filters to Running tomorrow from its chip, keeps it in the URL and says so when nothing matches (#84)', async () => {
    const runnable = { status: 'low', status_tomorrow: 'runnable', tomorrow: { level: 0.8, lo: 0.6, hi: 1 } } as const;
    await mount([summary(), summary({ slug: 'sure', name: 'Sure', ...runnable }), summary({ slug: 'maybe', name: 'Maybe', ...runnable, status_tomorrow_range: { lo: 'low', hi: 'runnable' } })]);
    const chips = [...host.querySelectorAll<HTMLButtonElement>('.filter-panel .chip')];
    expect(chips.map((c) => c.textContent)).toEqual(['Running now', 'Running tomorrow', '↑On the rise']);
    chips[1].click();
    expect(chips[1].getAttribute('aria-pressed')).toBe('true');
    expect(location.search).toContain('tomorrow=1');
    expect([...host.querySelectorAll('.row-name')].map((n) => n.textContent)).toEqual(['Sure', 'Maybe']);
    expect(host.querySelector('.river-row .tomorrow-short')?.textContent).toBe('tmrw');
    expect(host.querySelectorAll('.river-row .tomorrow-short')[1]?.textContent).toBe('May run tmrw');

    m.sections.mockResolvedValue([summary()]);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(host.querySelector('.empty p')?.textContent).toBe('No rivers are expected to be running tomorrow.');
    chips[1].click();
    expect(host.querySelectorAll('.river-row')).toHaveLength(1);
  });

  it('reloads at once when looked at again with levels over five minutes old', async () => {
    await mount([summary()]);
    expect(m.sections).toHaveBeenCalledTimes(1);
    m.visible = false;
    await vi.advanceTimersByTimeAsync(4 * MIN);
    m.visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(m.sections).toHaveBeenCalledTimes(1);

    m.visible = false;
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(m.sections).toHaveBeenCalledTimes(1);
    m.sections.mockResolvedValue([summary({ level: 1.6, status: 'high' })]);
    m.visible = true;
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(m.sections).toHaveBeenCalledTimes(2);
    expect(m.sections).toHaveBeenLastCalledWith(true);
    expect(host.querySelector('.river-row .pill')?.textContent).toBe('High');
  });

  it('ages the levels it still shows when a refresh fails', async () => {
    await mount([summary({ level_at: ago(170 * MIN), max_level: null, very_high_for_gauge: true })]);
    expect(host.querySelector('.river-row .pill')?.textContent).toBe('Runnable');
    expect(host.querySelector('.river-row .pill + .very-high-for-gauge')?.textContent).toBe('Very high for this gauge');
    m.sections.mockRejectedValue(new Error('offline'));
    await vi.advanceTimersByTimeAsync(15 * MIN);
    expect(host.querySelector('.river-row .pill')?.textContent).toBe('Unknown');
    expect(host.querySelector('.very-high-for-gauge')).toBeNull();
  });

  it('keeps the focused link when a quiet refresh changes the sort order', async () => {
    await mount([summary(), summary({ slug: 'other', name: 'A River', status: 'low' })]);
    const link = host.querySelector<HTMLAnchorElement>('.river-row')!;
    link.focus();
    m.sections.mockResolvedValue([
      summary({ level: 1.6, status: 'high' }),
      summary({ slug: 'other', name: 'A River', status: 'runnable' }),
    ]);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(host.querySelectorAll('.river-row')[1]).toBe(link);
    expect(link.querySelector('.pill')?.textContent).toBe('High');
    expect(document.activeElement).toBe(link);
  });

  it('updates stars across tabs without replacing the focused star or its sparkline', async () => {
    const data = summary({ recent: { start: ago(72 * MIN), levels: [0.7] } });
    await mount([data]);
    const spark = host.querySelector('.spark');
    expect(spark).not.toBeNull();
    const star = host.querySelector<HTMLButtonElement>('.fav-row')!;
    star.focus();
    star.click();
    expect(star.getAttribute('aria-pressed')).toBe('true');
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(host.querySelector('.spark')).toBe(spark);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: 'rg:favourites' }));
    expect(star.getAttribute('aria-pressed')).toBe('false');
    expect(document.activeElement).toBe(star);
  });

  it('updates the open map popup and marker without refitting after a quiet refresh', async () => {
    const { createSectionsMap } = await vi.importActual<typeof import('../src/client/mapview.ts')>('../src/client/mapview.ts');
    const fit = vi.spyOn(L.Map.prototype, 'fitBounds');
    const add = vi.spyOn(L.Marker.prototype, 'addTo');
    const map = createSectionsMap(host);
    try {
      const section = summary({ lat: 56, lon: -4, max_level: null, very_high_for_gauge: true });
      map.setSections([section]);
      await vi.advanceTimersByTimeAsync(0);
      const marker = add.mock.contexts[0] as L.Marker;
      marker.openPopup();
      expect(host.querySelector('.popup-status .pill + .very-high-for-gauge')?.textContent).toBe('Very high for this gauge');
      const pin = marker.getElement();
      fit.mockClear();
      map.setSections([{ ...section, status: 'high', level: 1.6, max_level: 1.5, very_high_for_gauge: undefined }, summary({ slug: 'other', lat: 57, lon: -4 })], true);
      await vi.advanceTimersByTimeAsync(500);
      expect(fit).not.toHaveBeenCalled();
      expect(marker.getElement()).toBe(pin);
      expect(pin?.classList.contains('pin-high')).toBe(true);
      expect(marker.isPopupOpen()).toBe(true);
      expect(host.querySelector('.popup-status .pill')?.textContent).toBe('High');
      expect(host.querySelector('.popup-status .very-high-for-gauge')).toBeNull();
    } finally {
      map.destroy();
      add.mockRestore();
      fit.mockRestore();
    }
  });

  it('retries loading the map after a failure when switching Map -> List -> Map (#108)', async () => {
    const setSections = vi.fn();
    m.createSectionsMap
      .mockImplementationOnce(() => {
        throw new Error('chunk failed');
      })
      .mockImplementationOnce(() => ({ setSections, show: vi.fn(), destroy: vi.fn() }));
    await mount([summary()]);
    page!.update!({ name: 'map', search: '' });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.map-canvas .notice-error')).not.toBeNull();
    expect(m.createSectionsMap).toHaveBeenCalledTimes(1);

    // Switching back to list then map again retries instead of staying stuck on the error.
    page!.update!({ name: 'list', search: '' });
    page!.update!({ name: 'map', search: '' });
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(m.createSectionsMap).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.map-canvas .notice-error')).toBeNull();
    expect(setSections).toHaveBeenCalledTimes(1);
  });

  it('draws estimated bands as outlined pills on rows, map pins and popups, leaving people-set and unknown solid (#85)', async () => {
    await mount([
      summary({ slug: 'est', name: 'Est River', status: 'runnable', status_basis: 'estimate' }),
      summary({ slug: 'man', name: 'Man River', status: 'runnable', status_basis: 'manual' }),
      summary({ slug: 'est-stale', name: 'Stale Est', status: 'unknown', status_basis: 'estimate', level_at: ago(26 * 60 * MIN), stale: true }),
    ]);
    const pills = [...host.querySelectorAll<HTMLElement>('.river-row .pill')];
    const byName = (n: string) => [...host.querySelectorAll('.river-row')].find((r) => r.querySelector('.row-name')?.textContent === n)!.querySelector<HTMLElement>('.pill')!;
    expect(pills).toHaveLength(3);

    const estPill = byName('Est River');
    expect(estPill.classList.contains('pill-estimate')).toBe(true);
    expect(estPill.getAttribute('title')).toMatch(/estimate/i);
    expect(estPill.querySelector('.visually-hidden')?.textContent).toMatch(/estimate/i);

    const manPill = byName('Man River');
    expect(manPill.classList.contains('pill-estimate')).toBe(false);
    expect(manPill.hasAttribute('title')).toBe(false);
    expect(manPill.querySelector('.visually-hidden')).toBeNull();

    const stalePill = byName('Stale Est');
    expect(stalePill.classList.contains('pill-unknown')).toBe(true);
    expect(stalePill.classList.contains('pill-estimate')).toBe(false);
    expect(stalePill.hasAttribute('title')).toBe(false);

    // Map pins, popups and legend.
    const { createSectionsMap } = await vi.importActual<typeof import('../src/client/mapview.ts')>('../src/client/mapview.ts');
    const add = vi.spyOn(L.Marker.prototype, 'addTo');
    const mapHost = document.createElement('div');
    document.body.append(mapHost);
    const map = createSectionsMap(mapHost);
    try {
      const estApprox = summary({ slug: 'ea', name: 'Approx Est', lat: 56, lon: -4, status: 'low', status_basis: 'estimate', location_precision: 'approx' });
      const people = summary({ slug: 'pp', name: 'People', lat: 56.5, lon: -4, status: 'runnable', status_basis: 'paddler' });
      const unknownEst = summary({ slug: 'ue', name: 'Unknown Est', lat: 57, lon: -4, status: 'unknown', status_basis: 'estimate' });
      map.setSections([estApprox, people, unknownEst]);
      await vi.advanceTimersByTimeAsync(0);
      const markers = add.mock.contexts as L.Marker[];
      const pinFor = (slug: string) => markers.find((mk) => (mk.options.title ?? '').startsWith(slug))!;

      const estMarker = pinFor('Approx Est');
      expect(estMarker.getElement()?.classList.contains('pin-estimate')).toBe(true);
      expect(estMarker.getElement()?.classList.contains('pin-approx')).toBe(true);
      expect(estMarker.options.title).toContain('estimated band');
      estMarker.openPopup();
      expect(mapHost.querySelector('.popup-status .pill')?.classList.contains('pill-estimate')).toBe(true);

      const peopleMarker = pinFor('People');
      expect(peopleMarker.getElement()?.classList.contains('pin-estimate')).toBe(false);

      const unkMarker = pinFor('Unknown Est');
      expect(unkMarker.getElement()?.classList.contains('pin-estimate')).toBe(false);

      // Legend explains solid vs outlined.
      const legendText = mapHost.querySelector('.map-legend')?.textContent ?? '';
      expect(mapHost.querySelector('.map-legend .dot-estimate')).not.toBeNull();
      expect(legendText).toMatch(/outlined.*solid/i);

      // Quiet refresh changing basis from estimate to community removes the outline from pin and popup.
      map.setSections([{ ...estApprox, status_basis: 'community' }, people, unknownEst], true);
      await vi.advanceTimersByTimeAsync(0);
      expect(estMarker.getElement()?.classList.contains('pin-estimate')).toBe(false);
      expect(mapHost.querySelector('.popup-status .pill')?.classList.contains('pill-estimate')).toBe(false);
    } finally {
      map.destroy();
      mapHost.remove();
      add.mockRestore();
    }
  });
});

describe('switching between List and Map', () => {
  it('brings the list back where it was left, and the map where it was', async () => {
    m.createSectionsMap.mockResolvedValue({ update: () => undefined, destroy: () => undefined, invalidate: () => undefined });
    await mount([summary()]);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const at = (y: number) => Object.defineProperty(window, 'scrollY', { configurable: true, value: y });
    try {
      at(1200);
      page!.update!({ name: 'map', search: '' });
      expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
      at(80);
      page!.update!({ name: 'list', search: '' });
      expect(scrollTo).toHaveBeenLastCalledWith(0, 1200);
      page!.update!({ name: 'map', search: '' });
      expect(scrollTo).toHaveBeenLastCalledWith(0, 80);
      // A filter change within a view leaves the scroll alone.
      scrollTo.mockClear();
      page!.update!({ name: 'map', search: '?region=West+Highlands' });
      expect(scrollTo).not.toHaveBeenCalled();
    } finally {
      scrollTo.mockRestore();
      Reflect.deleteProperty(window, 'scrollY');
    }
  });
});
